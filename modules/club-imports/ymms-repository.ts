import "server-only";

import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { refreshBackgroundCheckMatchesSafely } from "@/modules/background-checks/refresh-after-write";
import { YmmsImportError, readYmmsFile } from "@/modules/club-imports/ymms-files";
import {
  guessYmmsMapping,
  isBlockedHeader,
  planYmmsImport,
  readYmmsRows,
  ymmsMappingProblem,
  ymmsNameKey,
  type YmmsMapping,
  type YmmsStatus,
  type YmmsStep,
} from "@/modules/club-imports/ymms-domain";
import { anyClassLabel, calendarDateOf, clubRosterAttendeeTypeLabels, clubYearChoices, clubYearFor } from "@/modules/club-rosters/domain";
import { addRosterMemberInTransaction, listRoster, listRosterDuplicates, RosterOperationError, updateRosterMember } from "@/modules/club-rosters/repository";

/**
 * The YMMS move (#842) against one Adventurer club's roster. Every write goes through the normal roster functions.
 * The uploaded file is read in memory and never stored; the audit entry holds counts only.
 */

/** The years a list may be brought into: this one, or the next. */
export function ymmsClubYears(now = new Date()) {
  const [, current, next] = clubYearChoices(now);
  return [current!, next!];
}

/** The club, read now: it must be an active conference Adventurer club. */
export async function requireYmmsClub(organizationId: string) {
  const club = await getPrisma().organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, type: true, isActive: true, clubKind: true, guestEventId: true },
  });
  if (!club || club.type !== "CLUB" || club.guestEventId !== null) throw new YmmsImportError("That club could not be found.", 404, "CLUB_NOT_FOUND");
  if (!club.isActive) throw new YmmsImportError("This club is inactive. Reactivate it first.", 409, "CLUB_INACTIVE");
  if (club.clubKind !== "ADVENTURER") throw new YmmsImportError("The YMMS move is only for Adventurer clubs.", 409, "NOT_ADVENTURER");
  return club;
}

/** The file's column names, without the ones that can never be brought over, and a first guess at the matching. */
export function readYmmsColumns(bytes: Uint8Array) {
  const { headers } = readYmmsFile(bytes);
  return {
    columns: headers.flatMap((header, index) => (isBlockedHeader(header) ? [] : [{ index, header: header || `Column ${index + 1}` }])),
    ignoredColumns: headers.filter(isBlockedHeader).length,
    mapping: guessYmmsMapping(headers),
  };
}

type Input = { organizationId: string; clubYear: string; bytes: Uint8Array; mapping: YmmsMapping };

async function buildPlan(input: Input, now: Date) {
  await requireYmmsClub(input.organizationId);
  if (!ymmsClubYears(now).includes(input.clubYear)) throw new YmmsImportError("Choose this club year or the next one.");
  const sheet = readYmmsFile(input.bytes);
  const problem = ymmsMappingProblem(input.mapping, sheet.headers);
  if (problem) throw new YmmsImportError(problem);
  const rows = readYmmsRows(sheet.matrix, input.mapping, { spreadsheet: sheet.spreadsheet, today: calendarDateOf(now) });
  const members = await listRoster(input.organizationId, input.clubYear, now);
  const existing = members.map((member) => ({
    id: member.id, firstName: member.firstName, lastName: member.lastName, attendeeType: member.attendeeType,
    gender: member.gender, classLevel: member.classLevel, birthDateNeeded: member.birthDateNeeded,
  }));
  const names = new Set(existing.map((member) => ymmsNameKey(member.firstName, member.lastName)));
  const sameBirthDate = new Map<number, string[]>();
  for (const row of rows) {
    if (row.problems.length > 0 || !row.birthDate || !names.has(ymmsNameKey(row.firstName, row.lastName))) continue;
    const matches = await listRosterDuplicates(input.organizationId, input.clubYear, row.firstName, row.lastName, row.birthDate);
    sameBirthDate.set(row.line, matches.map((match) => match.id));
  }
  return planYmmsImport(rows, existing, sameBirthDate, { canUpdate: input.clubYear === clubYearFor(now) });
}

/** Changes when the file, the matching or the roster would make any row do something else. */
function fingerprintOf(clubYear: string, plan: readonly YmmsStep[]) {
  return createHash("sha256")
    .update(JSON.stringify([clubYear, plan.map((step) => [step.line, step.status, step.memberId, step.row.firstName, step.row.lastName, step.row.birthDate, step.row.gender, step.row.attendeeType, step.row.role, step.row.classLevel, step.fill])]))
    .digest("hex");
}

export type YmmsPreviewRow = { line: number; name: string; type: string; classLabel: string; status: YmmsStatus; reason: string };

function previewRow(step: YmmsStep): YmmsPreviewRow {
  return {
    line: step.line,
    name: step.name,
    type: step.row.attendeeType ? clubRosterAttendeeTypeLabels[step.row.attendeeType] : "",
    classLabel: anyClassLabel(step.row.classLevel),
    status: step.status,
    reason: step.reason,
  };
}

export async function previewYmmsImport(input: Input, now = new Date()) {
  const plan = await buildPlan(input, now);
  return { rows: plan.map(previewRow), fingerprint: fingerprintOf(input.clubYear, plan) };
}

export type YmmsResultRow = { line: number; name: string; outcome: "ADDED" | "UPDATED" | "FAILED" | "LEFT_OUT" | "NOT_IMPORTED"; message: string };

export async function applyYmmsImport(
  input: Input & { fingerprint: string; excluded: readonly number[] },
  actorUserId: string,
  now = new Date(),
) {
  const plan = await buildPlan(input, now);
  if (fingerprintOf(input.clubYear, plan) !== input.fingerprint) {
    throw new YmmsImportError("The roster or the file changed since this preview. Check the list again.", 409, "PREVIEW_STALE");
  }
  const excluded = new Set(input.excluded);
  const actor = { userId: actorUserId };
  const results: YmmsResultRow[] = [];
  const personIds: string[] = [];
  for (const step of plan) {
    const { line, name, row } = step;
    if (excluded.has(line)) {
      results.push({ line, name, outcome: "LEFT_OUT", message: "Left out by you." });
      continue;
    }
    if (step.status !== "NEW" && step.status !== "UPDATE") {
      results.push({ line, name, outcome: "NOT_IMPORTED", message: step.reason });
      continue;
    }
    try {
      if (step.status === "NEW") {
        const added = await getPrisma().$transaction(async (tx) => {
          // Two applies at once take turns, so the duplicate check below sees the other one's row.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ymms-import:${input.organizationId}:${input.clubYear}`}))`;
          return addRosterMemberInTransaction(tx, input.organizationId, input.clubYear, {
            firstName: row.firstName,
            lastName: row.lastName,
            birthDate: row.birthDate!,
            attendeeType: row.attendeeType!,
            role: row.role,
            classLevel: row.classLevel,
            gender: row.gender,
          }, actor, { source: "IMPORT", now });
        });
        personIds.push(added.personId);
        results.push({ line, name, outcome: "ADDED", message: "Added." });
      } else {
        const updated = await updateRosterMember(input.organizationId, step.memberId!, step.fill, actor, now);
        if (updated.personId) personIds.push(updated.personId);
        results.push({ line, name, outcome: "UPDATED", message: "Updated." });
      }
    } catch (error) {
      if (!(error instanceof RosterOperationError)) logError("YMMS import row failed", error);
      results.push({ line, name, outcome: "FAILED", message: error instanceof RosterOperationError ? error.message : "This row could not be saved." });
    }
  }
  await refreshBackgroundCheckMatchesSafely(personIds);
  const count = (outcome: YmmsResultRow["outcome"]) => results.filter((result) => result.outcome === outcome).length;
  const counts = { added: count("ADDED"), updated: count("UPDATED"), failed: count("FAILED"), leftOut: count("LEFT_OUT"), notImported: count("NOT_IMPORTED") };
  await writeAuditLog({
    actorUserId,
    action: "CLUB_ROSTER_YMMS_IMPORTED",
    entityType: "Organization",
    entityId: input.organizationId,
    summary: "Imported members from a YMMS export into a club roster.",
    // Counts only: never a name, a column name or a value from the file.
    metadata: { organizationId: input.organizationId, clubYear: input.clubYear, rows: plan.length, ...counts },
  });
  return { results, ...counts };
}
