import "server-only";

import { logWarn } from "@/lib/logger";

import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isClubFeatureEnabled, type ClubFeatureActor } from "@/modules/club-features/repository";
import {
  CLUB_CERTIFICATES_FEATURE_KEY,
  ISSUED_CERTIFICATES_LIST_MAX,
  canManageClubCertificates,
  certificateActiveKey,
  certificateRefId,
  classCandidates,
  generateCertificateCode,
  normalizeCertificateCode,
  honorCandidates,
  selectCertificates,
  sortCandidates,
  parseCertificateItems,
  type CertificateCandidate,
  type CertificateCheckRecord,
  type IssuedCertificateRow,
} from "@/modules/club-certificates/domain";
import { clubYearFor, type ClubClassLevel } from "@/modules/club-rosters/domain";
import { listClubHonorsPage } from "@/modules/honors/member-honor-repository";
import { lockPersonHonor } from "@/modules/honors/person-honor-lock";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Whether this viewer and club may use certificates: the one check the pages and the access tests share. */
export async function clubCertificatesAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubCertificates(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_CERTIFICATES_FEATURE_KEY);
}

/**
 * Every current completion for people on this club's active roster this club year: honors from the current-status
 * reader (a voided entry never counts) and the club's own class completions.
 */
async function loadCandidates(organizationId: string, now: Date): Promise<CertificateCandidate[]> {
  const clubYear = clubYearFor(now);
  const prisma = getPrisma();
  const honorRows = await listClubHonorsPage(organizationId, clubYear);
  const members = await prisma.clubRosterMember.findMany({
    where: { organizationId, clubYear, status: "ACTIVE", personId: { not: null } },
    select: { id: true, personId: true, person: { select: { firstName: true, lastName: true } } },
    orderBy: { id: "asc" },
  });
  const memberByPerson = new Map<string, { id: string; firstName: string; lastName: string }>();
  const personIdByMember = new Map<string, string>();
  for (const member of members) {
    if (member.personId && member.person && !memberByPerson.has(member.personId)) {
      memberByPerson.set(member.personId, { id: member.id, firstName: member.person.firstName, lastName: member.person.lastName });
      personIdByMember.set(member.id, member.personId);
    }
  }
  const completions = memberByPerson.size === 0 ? [] : await prisma.memberClassCompletion.findMany({
    where: { organizationId, personId: { in: [...memberByPerson.keys()] } },
    select: { personId: true, classLevel: true, completedOn: true },
  });
  const classRows = completions.flatMap((completion) => {
    const member = memberByPerson.get(completion.personId);
    return member ? [{ memberId: member.id, personId: completion.personId, firstName: member.firstName, lastName: member.lastName, classLevel: completion.classLevel as ClubClassLevel, completedOn: completion.completedOn }] : [];
  });
  return sortCandidates([...honorCandidates(honorRows, organizationId, personIdByMember), ...classCandidates(classRows)]);
}

export type ClubCertificateList = { clubYear: string; clubName: string; candidates: CertificateCandidate[]; issued: { total: number; rows: IssuedCertificateRow[] } };

/** The completions to list, or null when this viewer or club may not use certificates. */
export async function loadClubCertificates(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  now = new Date(),
): Promise<ClubCertificateList | null> {
  if (!(await clubCertificatesAvailable(organizationId, capabilities))) return null;
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { name: true } });
  return { clubYear: clubYearFor(now), clubName: club?.name ?? "", candidates: await loadCandidates(organizationId, now), issued: await listIssuedCertificates(organizationId) };
}

/** The kinds a club prints itself: the conference's whole-club awards are not in the club's own list and are not the club's to void (#2052). */
const CLUB_PRINTED_KINDS = ["HONOR", "CLASS"] as const;

/** This club's printed certificates, newest first, the latest few with the full count. */
async function listIssuedCertificates(organizationId: string): Promise<{ total: number; rows: IssuedCertificateRow[] }> {
  const prisma = getPrisma();
  const [total, rows] = await Promise.all([
    prisma.clubCertificate.count({ where: { organizationId, kind: { in: [...CLUB_PRINTED_KINDS] } } }),
    prisma.clubCertificate.findMany({
      where: { organizationId, kind: { in: [...CLUB_PRINTED_KINDS] } },
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      take: ISSUED_CERTIFICATES_LIST_MAX,
      select: { id: true, code: true, title: true, kind: true, completedOn: true, issuedAt: true, voidedAt: true, person: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  return {
    total,
    // The query already leaves awards out; this narrows the type for the row.
    rows: rows.flatMap((row) => row.kind === "CLUB_AWARD" ? [] : [{
      id: row.id,
      code: row.code,
      firstName: row.person?.firstName ?? null,
      lastName: row.person?.lastName ?? null,
      title: row.title,
      kind: row.kind,
      completedOn: row.completedOn,
      issuedAt: row.issuedAt.toISOString(),
      voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
    }]),
  };
}

/** A certificate to print: its verification number once recorded, or null while it is only a preview. */
export type CertificateSheet = CertificateCandidate & { code: string | null };
export type ClubCertificateSheets = { clubName: string; clubKind: string | null; sheets: CertificateSheet[] };

export const CODE_ATTEMPTS = 6;

/** A certificate number could not be made after several tries; the person is told to try again. */
export class CertificateRecordError extends Error {
  constructor() {
    super("A certificate number could not be made. Try recording again.");
    this.name = "CertificateRecordError";
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function issuerColumns(actor: ClubFeatureActor) {
  return "accountId" in actor ? { issuedByAccountId: actor.accountId } : { issuedByUserId: actor.userId };
}

function actorMetadata(actor: ClubFeatureActor) {
  return "accountId" in actor
    ? { actorAttendeeAccountId: actor.accountId }
    : { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) };
}

/** The picked completions, re-checked on the server against this club's current completions; anything else is dropped without a word. */
async function chosenCandidates(organizationId: string, items: string | string[] | undefined, now: Date): Promise<CertificateCandidate[]> {
  const keys = parseCertificateItems(items);
  return keys.length === 0 ? [] : selectCertificates(keys, await loadCandidates(organizationId, now));
}

async function clubForSheets(organizationId: string) {
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { name: true, clubKind: true } });
  return { clubName: club?.name ?? "", clubKind: club?.clubKind ?? null };
}

/**
 * Records an honor certificate under the person-and-honor lock that recording,
 * voiding and removing an honor entry take, re-checking that a current
 * (non-voided) Completed entry with this completion date still exists, so a printed certificate can't
 * land for a completion removed at the same moment (#2163). Null when it is gone.
 * A unique-key clash rolls this transaction back; the caller re-reads the winner.
 */
async function createHonorCertificate(prisma: ReturnType<typeof getPrisma>, data: Prisma.ClubCertificateUncheckedCreateInput & { personId: string; refId: string }) {
  return prisma.$transaction(async (tx) => {
    await lockPersonHonor(tx, data.personId, data.refId);
    const entry = await tx.memberHonorEntry.findFirst({ where: { personId: data.personId, honorId: data.refId, status: "COMPLETED", completionDate: data.completedOn, void: null }, select: { id: true } });
    if (!entry) return null;
    return tx.clubCertificate.create({ data, select: { id: true, code: true } });
  });
}

/**
 * The record of each sheet: the valid one for this completion when there is one (a reprint keeps its number), otherwise
 * a new one with a fresh verification number. A voided certificate is never reused. Two records at once end in one row:
 * the loser of the unique key re-reads the winner's, and a number that collides is drawn again.
 */
async function issueSheets(organizationId: string, clubName: string, candidates: CertificateCandidate[], actor: ClubFeatureActor): Promise<CertificateSheet[]> {
  const prisma = getPrisma();
  const keyOf = (candidate: CertificateCandidate) => certificateActiveKey({ organizationId, personId: candidate.personId, kind: candidate.kind, refId: certificateRefId(candidate), completedOn: candidate.completedOn });
  const existing = candidates.length === 0 ? [] : await prisma.clubCertificate.findMany({ where: { activeKey: { in: candidates.map(keyOf) } }, select: { activeKey: true, code: true } });
  const codeByKey = new Map(existing.flatMap((row) => (row.activeKey ? [[row.activeKey, row.code] as const] : [])));
  const createdIds: string[] = [];
  const sheets: CertificateSheet[] = [];
  // Rows made before a failure are still audited, so every recorded certificate has its entry.
  let recordFailed = false;
  try {
    for (const candidate of candidates) {
      const activeKey = keyOf(candidate);
      let code = codeByKey.get(activeKey);
      let gone = false;
      for (let attempt = 0; !code && attempt < CODE_ATTEMPTS; attempt += 1) {
        try {
          const data = {
            code: generateCertificateCode(randomInt),
            organizationId,
            personId: candidate.personId,
            kind: candidate.kind,
            refId: certificateRefId(candidate),
            title: candidate.title,
            completedOn: candidate.completedOn,
            clubName,
            activeKey,
            ...issuerColumns(actor),
          };
          const created = candidate.kind === "HONOR" ? await createHonorCertificate(prisma, data) : await prisma.clubCertificate.create({ data, select: { id: true, code: true } });
          // The completion was removed or voided while this was printing: nothing is recorded and no sheet is made for it.
          if (!created) {
            gone = true;
            break;
          }
          createdIds.push(created.id);
          code = created.code;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          // Either another record made this certificate first (use theirs) or the number collided (draw another).
          const winner = await prisma.clubCertificate.findUnique({ where: { activeKey }, select: { code: true } });
          if (winner) code = winner.code;
        }
      }
      if (gone) continue;
      if (!code) throw new CertificateRecordError();
      sheets.push({ ...candidate, code });
    }
  } catch (error) {
    recordFailed = true;
    throw error;
  } finally {
    if (createdIds.length > 0) {
      // Rows created before a failure still get their audit entry; a failed audit never hides the original error.
      try {
        await writeAuditLog({
          ...("userId" in actor ? { actorUserId: actor.userId } : {}),
          action: "CLUB_CERTIFICATES_ISSUED",
          entityType: "ClubCertificate",
          entityId: createdIds[0],
          summary: `Printed ${createdIds.length} ${createdIds.length === 1 ? "certificate" : "certificates"} for the club.`,
          metadata: { organizationId, certificateIds: createdIds, count: createdIds.length, ...actorMetadata(actor) },
        });
      } catch (auditError) {
        if (!recordFailed) throw auditError;
        logWarn("The audit entry for recorded certificates could not be written.", { error: auditError instanceof Error ? auditError.message : "unknown" });
      }
    }
  }
  return sheets;
}

/**
 * The certificates to show before anything is recorded (read only). Each requested item is re-checked on the server
 * against this club's current completions; anything else (another club's member, a voided or replaced entry, a made-up
 * key) is dropped without a word. A completion that is already recorded shows the number it has; the rest show none
 * (#2052). Null when this viewer or club may not use certificates.
 */
export async function loadCertificatePreview(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  items: string | string[] | undefined,
  now = new Date(),
): Promise<ClubCertificateSheets | null> {
  if (!(await clubCertificatesAvailable(organizationId, capabilities))) return null;
  const { clubName, clubKind } = await clubForSheets(organizationId);
  const chosen = await chosenCandidates(organizationId, items, now);
  const keyOf = (candidate: CertificateCandidate) => certificateActiveKey({ organizationId, personId: candidate.personId, kind: candidate.kind, refId: certificateRefId(candidate), completedOn: candidate.completedOn });
  const existing = chosen.length === 0 ? [] : await getPrisma().clubCertificate.findMany({ where: { activeKey: { in: chosen.map(keyOf) } }, select: { activeKey: true, code: true } });
  const codeByKey = new Map(existing.flatMap((row) => (row.activeKey ? [[row.activeKey, row.code] as const] : [])));
  return { clubName, clubKind, sheets: chosen.map((candidate) => ({ ...candidate, code: codeByKey.get(keyOf(candidate)) ?? null })) };
}

/**
 * Records the picked certificates, only when asked (the "Record and print" button). The same re-check as the preview;
 * each kept one is recorded with its verification number, or keeps the number it already has, so asking twice records
 * once (#2052). Null when this viewer or club may not use certificates.
 */
export async function recordCertificateSheets(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  items: string | string[] | undefined,
  actor: ClubFeatureActor,
  now = new Date(),
): Promise<ClubCertificateSheets | null> {
  if (!(await clubCertificatesAvailable(organizationId, capabilities))) return null;
  const { clubName, clubKind } = await clubForSheets(organizationId);
  const chosen = await chosenCandidates(organizationId, items, now);
  const sheets = await issueSheets(organizationId, clubName, chosen, actor);
  return { clubName, clubKind, sheets };
}

/**
 * Voids one of this club's valid certificates: the row stays as history, its key is freed, and the check page then says
 * it was withdrawn. False (nothing changed, nothing said about whose it is) when this viewer or club may not use
 * certificates, or the certificate is not this club's or is already voided.
 */
export async function voidClubCertificate(
  organizationId: string,
  certificateId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubFeatureActor,
  now = new Date(),
): Promise<boolean> {
  if (!(await clubCertificatesAvailable(organizationId, capabilities))) return false;
  const result = await getPrisma().clubCertificate.updateMany({
    where: { id: certificateId, organizationId, kind: { in: [...CLUB_PRINTED_KINDS] }, voidedAt: null },
    data: { voidedAt: now, activeKey: null, ...("accountId" in actor ? { voidedByAccountId: actor.accountId } : { voidedByUserId: actor.userId }) },
  });
  if (result.count === 0) return false;
  await writeAuditLog({
    ...("userId" in actor ? { actorUserId: actor.userId } : {}),
    action: "CLUB_CERTIFICATE_VOIDED",
    entityType: "ClubCertificate",
    entityId: certificateId,
    summary: "Voided a printed certificate for the club.",
    metadata: { organizationId, certificateId, ...actorMetadata(actor) },
  });
  return true;
}

/**
 * The public check (#2052): one certificate by the number written on it, with only the fields the check page may show.
 * Null for a malformed or unknown number alike. Works whether or not the club still has the feature switched on, since
 * the certificate was really issued.
 */
export async function findCertificateForCheck(rawCode: string): Promise<CertificateCheckRecord | null> {
  const code = normalizeCertificateCode(rawCode);
  if (!code) return null;
  const row = await getPrisma().clubCertificate.findUnique({ where: { code }, select: { kind: true, title: true, completedOn: true, clubName: true, voidedAt: true } });
  return row;
}
