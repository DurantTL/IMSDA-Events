import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { getPrisma } from "@/lib/prisma";
import { DataKeyUnavailableError, isDataEncryptionAvailable, SecretBoxError } from "@/lib/secret-box";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor } from "@/modules/club-rosters/domain";
import {
  CLUB_FORM_MAX_ANSWERS_BYTES,
  deriveSubjectName,
  sanitizeClubFormAnswers,
  splitAnswers,
  validateClubFormAnswers,
  viewerAuditFields,
  restrictedFieldKeys,
  schoolDetailFieldKeysFor,
  viewerCanSeeSchoolDetails,
  clubFormClubLabel,
  unionRoleCannotFill,
  UNION_CANNOT_FILL_MESSAGE,
  viewerCanRevealBirthDates,
  viewerCanRevealSensitive,
  viewerCanSeeClub,
  viewerCanWriteForClub,
  viewerSeesDrafts,
  isTltFormTemplateKey,
  TLT_FORM_TEMPLATE_KEYS,
  parseClubFormTemplate,
  fillDefinition,
  allFields,
  type ClubFormActor,
  type ClubFormsViewer,
} from "@/modules/club-forms/domain";
import { acceptedFileFields, clubFormTakesFiles } from "@/modules/club-forms/file-rules";
import { commitClubFormFiles, discardStagedClubFormFiles, listClubFormFiles, purgeOrphanedClubFormFiles, stageClubFormFiles, viewerCanSeeClubFormFiles, type ClubFormFileInput } from "@/modules/club-forms/files";
import { emergencyPlainKeys } from "@/modules/club-forms/plain-emergency";
import { ClubFormError } from "@/modules/club-forms/errors";
import { DATA_KEY_LOCKED_MESSAGE, openSensitiveAnswers, requireSensitiveSealing, sealSensitiveAnswers } from "@/modules/club-forms/sealed-answers";
import { assertClubFormTemplateCurrent, lockClubFormTemplateForWrite } from "@/modules/club-forms/template-lock";
import { getEnabledClubFormTemplate, withLiveDirectory } from "@/modules/club-forms/templates";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import { sendClubFormSubmittedAlert } from "@/modules/club-forms/submission-alert";
import { usableRosterMapping } from "@/modules/club-forms/roster-mapping";
import { getClubFormTemplateAtVersion } from "@/modules/club-forms/versions";
import { formatPersonName } from "@/lib/person-name";
import { readStoredOuting, withOutingQuestions } from "@/modules/club-forms/outing-domain";

/**
 * Club form submissions (#610). Every function takes a resolved viewer and
 * checks it again, so a caller that forgot a role check still cannot read or
 * write another club's files. Sensitive answers are sealed before they reach
 * Prisma and are opened only in `getSubmissionForViewer`: revealed only after
 * the audit row for the view has been written, and, for a viewer who cannot
 * see them, opened only to list which emergency keys are still sealed (no
 * values leave the function).
 */

function attribution(actor: ClubFormActor) {
  return actor.kind === "ATTENDEE"
    ? { enteredVia: "ATTENDEE" as const, enteredByAccountId: actor.accountId, enteredByUserId: null }
    : { enteredVia: "STAFF_ACTING" as const, enteredByAccountId: null, enteredByUserId: actor.userId };
}

function requireLeaderFor(viewer: ClubFormsViewer, organizationId: string) {
  if (!viewerCanWriteForClub(viewer, organizationId) || viewer.kind !== "CLUB_LEADER") {
    // The same answer for another club and for a role without access.
    throw new ClubFormError("FORBIDDEN", "Your club role doesn't include club forms.");
  }
  return viewer;
}

export function assertAnswersSize(raw: unknown) {
  if (Buffer.byteLength(JSON.stringify(raw ?? {}), "utf8") > CLUB_FORM_MAX_ANSWERS_BYTES) {
    throw new ClubFormError("VALIDATION_FAILED", "The answers are too large.");
  }
}

/** Active roster members a form can be filled in for (names only). */
export async function listRosterChoices(organizationId: string, clubYear = clubYearFor(new Date())) {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: "ACTIVE", personId: { not: null } },
    select: { id: true, person: { select: { firstName: true, lastName: true } } },
  });
  return members
    .flatMap((member) => member.person ? [{ id: member.id, name: formatPersonName(member.person) }] : [])
    .sort((left, right) => left.name.localeCompare(right.name, "en-US"));
}

/** Roster member of this club, for a form or link: another club's member is "not found". */
export async function resolveRosterMemberName(client: Pick<Prisma.TransactionClient, "clubRosterMember">, organizationId: string, rosterMemberId: string) {
  const member = await client.clubRosterMember.findFirst({
    where: { id: rosterMemberId, organizationId, status: "ACTIVE" },
    select: { id: true, person: { select: { firstName: true, lastName: true } } },
  });
  if (!member) throw new ClubFormError("MEMBER_NOT_FOUND", "That person isn't on your club's roster.");
  return member.person ? formatPersonName(member.person).slice(0, 120) : "";
}

/**
 * The stored answers (plain and sealed) of a draft whose keys are not in the
 * definition being filled in, because the field was hidden or removed since.
 */
function carriedForwardAnswers(
  existing: { id: string; answers: unknown; sealedSensitiveAnswers: string | null },
  fillable: RegistrationFormDefinition,
  submissionId: string,
  keep: ReadonlySet<string> = new Set(),
): { plain: Record<string, unknown>; sealed: Record<string, unknown> } {
  // `keep` (#1668): keys this saver may not see or change are never "offered", so their stored values carry forward.
  const offered = new Set(allFields(fillable).map((field) => field.key).filter((key) => !keep.has(key)));
  const notOffered = (entries: Record<string, unknown>) => Object.fromEntries(Object.entries(entries).filter(([key]) => !offered.has(key)));
  let opened: Record<string, unknown> = {};
  if (existing.sealedSensitiveAnswers) {
    try {
      opened = openSensitiveAnswers(submissionId, existing.sealedSensitiveAnswers);
    } catch (error) {
      if (error instanceof DataKeyUnavailableError) throw new ClubFormError("DATA_KEY_UNAVAILABLE", DATA_KEY_LOCKED_MESSAGE);
      if (error instanceof SecretBoxError) {
        throw new ClubFormError("SENSITIVE_UNREADABLE", "The sensitive answers already saved on this draft can't be read on this server, so it can't be saved right now.");
      }
      throw error;
    }
  }
  // Whatever came out of the sealed value goes back in it, whatever the current sensitive key list says.
  return { plain: notOffered((existing.answers ?? {}) as Record<string, unknown>), sealed: notOffered(opened) };
}

export type SaveClubFormInput = {
  organizationId: string;
  templateKey: string;
  submissionId?: string;
  rosterMemberId?: string | null;
  subjectName?: string;
  answers: Record<string, unknown>;
  submit: boolean;
  /** Saved files to take off a draft (#2361). */
  removeFileIds?: string[];
};

/**
 * A director or deputy fills a form in for a member (or for no one, as for a
 * staff applicant), saving a draft or submitting. A submitted form is never
 * edited; a mistake is a new form.
 */
export async function saveClubFormSubmission(viewer: ClubFormsViewer, input: SaveClubFormInput, now = new Date(), files: readonly ClubFormFileInput[] = []) {
  const leader = requireLeaderFor(viewer, input.organizationId);
  assertAnswersSize(input.answers);
  const prisma = getPrisma();
  const club = await prisma.organization.findUnique({
    where: { id: input.organizationId },
    select: { type: true, isActive: true, clubKind: true },
  });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");

  const template = await getEnabledClubFormTemplate(input.templateKey, club.clubKind, prisma);
  assertClubFormTemplateCurrent(template);
  // Fields hidden from new versions (#712) are not offered, so they cannot be written either.
  const definition = await withLiveDirectory(fillDefinition(template), prisma);
  const memberName = input.rosterMemberId
    ? await resolveRosterMemberName(prisma, input.organizationId, input.rosterMemberId)
    : "";

  // School type and church membership (#1668): a saver who cannot see them (a Clubs Administrator acting as director)
  // neither changes nor erases them. Their incoming values are ignored and the stored ones are carried forward below.
  // Someone acting as director through the Union Admin role (#2365) can't see health answers, so can't fill in a form that has them.
  if (unionRoleCannotFill(leader, template.sensitiveFieldKeys)) {
    throw new ClubFormError("FORBIDDEN", UNION_CANNOT_FILL_MESSAGE);
  }
  const unseenKeys: ReadonlySet<string> = viewerCanSeeSchoolDetails(viewer, input.organizationId) ? new Set() : new Set(schoolDetailFieldKeysFor(template.key));
  const answers = sanitizeClubFormAnswers(definition, input.answers);
  for (const key of unseenKeys) delete answers[key];
  let issues = validateClubFormAnswers(definition, answers, { draft: !input.submit });
  if (issues.length > 0 && input.submissionId) {
    // Editing a draft (#855): an old answer that fails today's checks is flagged on the form but does not block
    // the save when it was not changed. The stored values are read only to compare, and never put in a message.
    const stored = await prisma.clubFormSubmission.findFirst({
      where: { id: input.submissionId, organizationId: input.organizationId, templateId: template.id, status: "DRAFT" },
      select: { answers: true, sealedSensitiveAnswers: true },
    });
    if (stored) {
      let sealedAnswers: Record<string, unknown> = {};
      if (stored.sealedSensitiveAnswers) {
        try {
          sealedAnswers = openSensitiveAnswers(input.submissionId, stored.sealedSensitiveAnswers);
        } catch {
          sealedAnswers = {};
        }
      }
      issues = validateClubFormAnswers(definition, answers, {
        draft: !input.submit,
        previousAnswers: { ...((stored.answers ?? {}) as Record<string, unknown>), ...sealedAnswers },
      });
    }
  }
  if (issues.length > 0) throw new ClubFormError("VALIDATION_FAILED", issues[0].message, issues);
  const subjectName = memberName || input.subjectName?.trim().slice(0, 120) || deriveSubjectName(answers);
  const who = attribution(leader.actor);
  // Read before the transaction opens (#1016): a read inside one would need a second pool connection.
  const alertEnabled = input.submit ? await isNotificationEnabled("CLUB_FORM_SUBMITTED") : false;

  const removeIds = input.removeFileIds ?? [];
  if (files.length > 0 || removeIds.length > 0) {
    if (!clubFormTakesFiles(template) || !(await viewerCanSeeClubFormFiles(viewer, input.organizationId))) {
      throw new ClubFormError("FORBIDDEN", "Files on this form can be added or removed only by the club's director or deputy.");
    }
  }
  // Checked and written before the transaction; deleted again if the form is not saved.
  const staged = await stageClubFormFiles({ organizationId: input.organizationId, files, accepted: acceptedFileFields(template, definition), removeIds });

  const saved = await prisma.$transaction(async (tx) => {
    // Which answers are sensitive is decided under a share lock on the template row, so a concurrent re-seal cannot leave this save in plaintext.
    const keys = await lockClubFormTemplateForWrite(tx, template);
    let id = input.submissionId ?? randomUUID();
    const existing = input.submissionId
      ? await tx.clubFormSubmission.findFirst({
        where: { id: input.submissionId, organizationId: input.organizationId, templateId: template.id },
        select: { id: true, status: true, clubYear: true, answers: true, sealedSensitiveAnswers: true, _count: { select: { uploads: true } } },
      })
      : null;
    if (input.submissionId) {
      if (!existing) throw new ClubFormError("SUBMISSION_NOT_FOUND", "That form could not be found.");
      if (existing.status !== "DRAFT") throw new ClubFormError("ALREADY_SUBMITTED", "A submitted form can't be changed. Start a new one instead.");
    }
    // A draft started on an earlier version may hold answers to a field since hidden or removed. The form no
    // longer shows them, so this save carries them forward untouched (sealed ones are re-opened here, server-side
    // only, and sealed again) rather than silently erasing them.
    const carried = existing ? carriedForwardAnswers(existing, definition, id, unseenKeys) : { plain: {}, sealed: {} };
    const split = splitAnswers({ sensitiveFieldKeys: keys.sensitiveFieldKeys }, { ...carried.plain, ...answers });
    const plain = split.plain;
    const sensitive = { ...split.sensitive, ...carried.sealed };
    const hasSensitive = Object.keys(sensitive).length > 0;
    if (hasSensitive) requireSensitiveSealing("Encryption isn't set up on this server, so this form can't be saved yet.");
    const sealed = hasSensitive ? sealSensitiveAnswers(id, sensitive) : null;
    const data = {
      rosterMemberId: input.rosterMemberId ?? null,
      subjectName,
      answers: plain as Prisma.InputJsonValue,
      sealedSensitiveAnswers: sealed,
      hasSensitiveAnswers: hasSensitive,
      templateVersion: template.version,
      status: input.submit ? ("SUBMITTED" as const) : ("DRAFT" as const),
      submittedAt: input.submit ? now : null,
    };
    if (existing) {
      // Guarded on still being a draft: a second save racing a submit cannot rewrite a submitted form.
      const updated = await tx.clubFormSubmission.updateMany({
        where: { id: existing.id, status: "DRAFT" },
        data,
      });
      if (updated.count === 0) throw new ClubFormError("ALREADY_SUBMITTED", "A submitted form can't be changed. Start a new one instead.");
      id = existing.id;
    } else {
      await tx.clubFormSubmission.create({
        data: {
          id,
          templateId: template.id,
          organizationId: input.organizationId,
          clubYear: clubYearFor(now),
          ...data,
          ...who,
        },
      });
    }
    await commitClubFormFiles(tx, { submissionId: id, organizationId: input.organizationId, clubYear: existing?.clubYear ?? clubYearFor(now), staged, removeIds, hasFiles: (existing?._count?.uploads ?? 0) > 0, viewer: leader, now });
    await writeAuditLog({
      ...viewerAuditFields(leader),
      action: input.submit ? "CLUB_FORM_SUBMISSION_SUBMITTED" : "CLUB_FORM_SUBMISSION_SAVED",
      entityType: "ClubFormSubmission",
      entityId: id,
      summary: input.submit ? "A club form was submitted." : "A club form draft was saved.",
      metadata: {
        ...viewerAuditFields(leader).metadata,
        organizationId: input.organizationId,
        templateKey: template.key,
        hasSensitiveAnswers: hasSensitive,
      },
    }, tx);
    return { id, status: data.status };
  }).catch(async (error: unknown) => {
    await discardStagedClubFormFiles(staged);
    throw error;
  });
  if (removeIds.length > 0) await purgeOrphanedClubFormFiles();
  // After the commit, and never throwing: the saved form stands whatever happens to the alert (#1017).
  if (input.submit) {
    await sendClubFormSubmittedAlert({
      submissionId: saved.id,
      templateId: template.id,
      organizationId: input.organizationId,
      actor: leader.actor,
      submittedAt: now,
    }, alertEnabled);
  }
  return saved;
}

export type ClubFormListFilter = {
  organizationId?: string;
  templateKey?: string;
  rosterMemberId?: string;
  /** Narrow in the query, so a long list can't hide a match behind the row cap (#1166). */
  status?: "DRAFT" | "SUBMITTED";
  clubYear?: string;
  /** The TLT forms inbox (#1686): a name search on the member or subject. Matches only the label, never an answer. */
  subjectSearch?: string;
  /** The TLT forms inbox (#1686): submissions tied by id to this person, through the roster member the form was filled for or added to. */
  personId?: string;
};

function visibleWhere(viewer: ClubFormsViewer, filter: ClubFormListFilter): Prisma.ClubFormSubmissionWhereInput {
  if (filter.organizationId && !viewerCanSeeClub(viewer, filter.organizationId)) {
    throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");
  }
  const organizationId = viewer.kind === "CLUB_LEADER" ? viewer.organizationId : filter.organizationId;
  const tltDirector = viewer.kind === "TLT_DIRECTOR";
  return {
    ...(organizationId
      ? { organizationId }
      // A submission with no club (#1229) is conference staff's alone: an Area Coordinator's unfiltered list leaves it out.
      // The TLT director (#1686) also reads a "Not listed" TLT Application, which is one of her three forms.
      : viewer.kind === "STAFF" || tltDirector ? {} : { organizationId: { not: null } }),
    ...(filter.rosterMemberId ? { rosterMemberId: filter.rosterMemberId } : {}),
    // A form that has been switched off blocks new fills and links only: past submissions stay readable.
    // The TLT director never gets past her three forms, whatever the address asks for (#1686).
    ...(tltDirector
      ? { template: { key: !filter.templateKey ? { in: [...TLT_FORM_TEMPLATE_KEYS] } : isTltFormTemplateKey(filter.templateKey) ? filter.templateKey : { in: [] as string[] } } }
      : filter.templateKey ? { template: { key: filter.templateKey } } : {}),
    ...(filter.subjectSearch ? { subjectName: { contains: filter.subjectSearch.slice(0, 80), mode: "insensitive" as const } } : {}),
    ...(filter.personId ? { OR: [{ rosterMember: { personId: filter.personId } }, { rosterActionMember: { personId: filter.personId } }] } : {}),
    ...(filter.clubYear ? { clubYear: filter.clubYear } : {}),
    // A viewer who can't see drafts only ever gets submitted forms, and asking them for drafts matches nothing.
    ...(viewerSeesDrafts(viewer)
      ? (filter.status ? { status: filter.status } : {})
      : filter.status === "DRAFT" ? { status: "SUBMITTED" as const, id: { in: [] as string[] } } : { status: "SUBMITTED" as const }),
  };
}

const listSelect = {
  id: true,
  clubYear: true,
  rosterMemberId: true,
  subjectName: true,
  status: true,
  submittedAt: true,
  updatedAt: true,
  enteredVia: true,
  hasSensitiveAnswers: true,
  templateId: true,
  rosterAction: true,
  rosterActionMemberId: true,
  rosterActionMember: { select: { status: true } },
  template: { select: { key: true, name: true } },
  unlistedClubName: true,
  organization: { select: { id: true, name: true } },
} satisfies Prisma.ClubFormSubmissionSelect;

type ListedRow = Prisma.ClubFormSubmissionGetPayload<{ select: typeof listSelect }>;

function toListRow(row: ListedRow) {
  return {
    id: row.id,
    templateKey: row.template.key,
    templateName: row.template.name,
    organizationId: row.organization?.id ?? null,
    organizationName: clubFormClubLabel(row.organization?.name, row.unlistedClubName),
    clubYear: row.clubYear,
    rosterMemberId: row.rosterMemberId,
    subjectName: row.subjectName,
    status: row.status,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    enteredVia: row.enteredVia,
    hasSensitiveAnswers: row.hasSensitiveAnswers,
  };
}

/**
 * For a club's director or deputy only: which listed forms can be added to the roster right now (the template's
 * setting is on and passes every check, the form is submitted and has not been added). Holds no answer.
 */
async function rosterAddableIds(viewer: ClubFormsViewer, rows: ListedRow[]) {
  const addable = new Set<string>();
  if (viewer.kind !== "CLUB_LEADER") return addable;
  const candidates = rows.filter((row) => row.status === "SUBMITTED" && !(row.rosterAction && row.rosterActionMemberId && row.rosterActionMember?.status !== "REMOVED"));
  const templateIds = [...new Set(candidates.map((row) => row.templateId))];
  if (templateIds.length === 0) return addable;
  const templates = await getPrisma().clubFormTemplate.findMany({
    where: { id: { in: templateIds } },
    select: {
      id: true, key: true, name: true, description: true, version: true, definition: true, sectionNotes: true,
      sensitiveFieldKeys: true, birthDateFieldKeys: true, staffOnlyFieldKeys: true, hiddenFieldKeys: true, printLayout: true, rosterMapping: true, enabled: true, customizedAt: true,
    },
  });
  const usable = new Set(templates.filter((template) => {
    const current = parseClubFormTemplate(template);
    return usableRosterMapping(current.rosterMapping, current) !== null;
  }).map((template) => template.id));
  for (const row of candidates) if (usable.has(row.templateId)) addable.add(row.id);
  return addable;
}

/** Submissions a viewer may list. Never reads answers, sealed or plain. */
export async function listSubmissionsForViewer(viewer: ClubFormsViewer, filter: ClubFormListFilter = {}) {
  const rows = await getPrisma().clubFormSubmission.findMany({
    where: visibleWhere(viewer, filter),
    orderBy: [{ organization: { name: "asc" } }, { template: { sortOrder: "asc" } }, { updatedAt: "desc" }],
    take: 500,
    select: listSelect,
  });
  const addable = await rosterAddableIds(viewer, rows);
  return rows.map((row) => ({ ...toListRow(row), canAddToRoster: addable.has(row.id) }));
}

/** The staff list's sortable columns (#1458). The address names one of these; this map, never the raw param, picks the `orderBy`. */
export const CLUB_FORM_SORT_COLUMNS = ["club", "form", "subject", "submitted", "entered"] as const;
export type ClubFormSortColumn = typeof CLUB_FORM_SORT_COLUMNS[number];
const nullsLast = (dir: "asc" | "desc") => ({ sort: dir, nulls: "last" as const });
const clubFormOrderBy: Record<ClubFormSortColumn, (dir: "asc" | "desc") => Prisma.ClubFormSubmissionOrderByWithRelationInput[]> = {
  club: (dir) => [{ organization: { name: dir } }, { unlistedClubName: nullsLast(dir) }],
  form: (dir) => [{ template: { name: dir } }],
  subject: (dir) => [{ subjectName: dir }],
  submitted: (dir) => [{ submittedAt: nullsLast(dir) }],
  // The cells show only "Private link" or "Club director" (every other channel reads as the club), so the sort groups by that label: see `enteredGroups`.
  entered: () => [],
};

/** The two label groups of the "How entered" column, in the order the sort shows them. */
function enteredGroups(dir: "asc" | "desc"): [Prisma.ClubFormSubmissionWhereInput, Prisma.ClubFormSubmissionWhereInput] {
  const club: Prisma.ClubFormSubmissionWhereInput = { enteredVia: { not: "LINK" } };
  const link: Prisma.ClubFormSubmissionWhereInput = { enteredVia: "LINK" };
  return dir === "asc" ? [club, link] : [link, club];
}

/**
 * One sorted page of the same list `listSubmissionsForViewer` returns (same `visibleWhere`, so the same scoping), with
 * the true count: the sort and the page are in the query, so neither can hide a match behind a row cap (#1458).
 */
export async function pageSubmissionsForViewer(
  viewer: ClubFormsViewer,
  filter: ClubFormListFilter,
  options: { sort: { key: ClubFormSortColumn | null; dir: "asc" | "desc" }; page: number; pageSize: number },
) {
  const where = visibleWhere(viewer, filter);
  const prisma = getPrisma();
  const total = await prisma.clubFormSubmission.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / options.pageSize));
  const page = Math.min(Math.max(1, Math.floor(options.page) || 1), pageCount);
  const { key, dir } = options.sort;
  const tail: Prisma.ClubFormSubmissionOrderByWithRelationInput[] = [{ organization: { name: "asc" as const } }, { template: { sortOrder: "asc" as const } }, { updatedAt: "desc" as const }, { id: "asc" as const }];
  const skip = (page - 1) * options.pageSize;
  let rows: ListedRow[];
  if (key === "entered") {
    // Two groups in the order of the label the table shows: "Club director" (A to Z first), then "Private link".
    const groups = enteredGroups(dir);
    const firstWhere: Prisma.ClubFormSubmissionWhereInput = { AND: [where, groups[0]] };
    const secondWhere: Prisma.ClubFormSubmissionWhereInput = { AND: [where, groups[1]] };
    const firstCount = await prisma.clubFormSubmission.count({ where: firstWhere });
    const first = skip < firstCount ? await prisma.clubFormSubmission.findMany({ where: firstWhere, orderBy: tail, skip, take: options.pageSize, select: listSelect }) : [];
    const needed = options.pageSize - first.length;
    const second = needed > 0 ? await prisma.clubFormSubmission.findMany({ where: secondWhere, orderBy: tail, skip: Math.max(0, skip - firstCount), take: needed, select: listSelect }) : [];
    rows = [...first, ...second];
  } else {
    const chosen = key && Object.hasOwn(clubFormOrderBy, key) ? clubFormOrderBy[key](dir) : [];
    rows = await prisma.clubFormSubmission.findMany({
      where,
      orderBy: chosen.length > 0 ? [...chosen, { id: "asc" }] : tail,
      skip,
      take: options.pageSize,
      select: listSelect,
    });
  }
  return { rows: rows.map(toListRow), total, page, pageCount, pageSize: options.pageSize };
}

/** `canAddToRoster` is set only by `listSubmissionsForViewer`, and only true for a club director or deputy. */
export type ClubFormSubmissionListRow = ReturnType<typeof toListRow> & { canAddToRoster?: boolean };

export type SubmissionViewPurpose = "VIEW" | "EDIT" | "PRINT" | "ROSTER_ADD";

/**
 * One submission for a viewer. When it holds sensitive answers, the audit row
 * (who, what, when, and whether the answers were revealed, never the answers)
 * is written first; if that write fails nothing is returned. A viewer who may
 * not reveal sensitive answers gets `restrictedKeys` and no values for them.
 */
export async function getSubmissionForViewer(
  viewer: ClubFormsViewer,
  submissionId: string,
  purpose: SubmissionViewPurpose = "VIEW",
  /** The club named in the page's URL. A form of any other club is "not found", before anything is audited. */
  expectedOrganizationId?: string,
) {
  const prisma = getPrisma();
  const row = await prisma.clubFormSubmission.findFirst({
    where: { id: submissionId, ...visibleWhere(viewer, { organizationId: expectedOrganizationId }) },
    select: {
      id: true,
      organizationId: true,
      clubYear: true,
      rosterMemberId: true,
      subjectName: true,
      status: true,
      submittedAt: true,
      enteredVia: true,
      answers: true,
      sealedSensitiveAnswers: true,
      hasSensitiveAnswers: true,
      templateVersion: true,
      rosterAction: true,
      rosterActionMemberId: true,
      rosterActionMember: { select: { clubYear: true, status: true } },
      link: { select: { createdAs: true, createdByAccount: { select: { displayName: true } }, createdByUser: { select: { displayName: true } }, outing: { select: { details: true, questions: true } } } },
      unlistedClubName: true,
      _count: { select: { uploads: true } },
      organization: { select: { name: true } },
      template: {
        select: {
          id: true, key: true, name: true, description: true, version: true, definition: true, sectionNotes: true,
          sensitiveFieldKeys: true, birthDateFieldKeys: true, staffOnlyFieldKeys: true, hiddenFieldKeys: true, printLayout: true, rosterMapping: true, fillMode: true, enabled: true, customizedAt: true,
        },
      },
    },
  });
  if (!row) throw new ClubFormError("SUBMISSION_NOT_FOUND", "That form could not be found.");
  // The TLT director reads and prints; she never edits a draft or adds a form to a roster (#1686).
  if (viewer.kind === "TLT_DIRECTOR" && purpose !== "VIEW" && purpose !== "PRINT") {
    throw new ClubFormError("FORBIDDEN", "The TLT director can read TLT forms but not change them.");
  }
  const current = parseClubFormTemplate(row.template);
  // A submission is shown against the version it was filled in against (#712). A draft being edited moves to
  // the latest published version, which is what its next save is validated against.
  const editingDraft = purpose === "EDIT" && row.status === "DRAFT";
  const template = editingDraft ? current : await getClubFormTemplateAtVersion(current, row.templateVersion, prisma);
  const restricted = new Set(restrictedFieldKeys(viewer, row.organizationId, template));
  const reveal = viewerCanRevealSensitive(viewer, row.organizationId, template.key);
  const revealBirthDates = viewerCanRevealBirthDates(viewer, row.organizationId);
  // Between a deploy and the human-run `npm run club-forms:unseal-emergency`, an older submission still holds the
  // emergency answers inside its sealed value. A viewer who cannot open it sees Restricted, not a blank (ADR 0005 Addendum G).
  if (!reveal && row.hasSensitiveAnswers) {
    const missing = emergencyPlainKeys(template.key).filter((key) => (row.answers as Record<string, unknown>)[key] === undefined);
    // Only the keys the sealed value really holds are restricted (the values themselves never leave here). When it
    // cannot be opened, every missing one is, so nothing is ever shown as a harmless blank.
    let held: ReadonlySet<string> | null = null;
    if (missing.length > 0 && row.sealedSensitiveAnswers && isDataEncryptionAvailable()) {
      try {
        held = new Set(Object.keys(openSensitiveAnswers(row.id, row.sealedSensitiveAnswers)));
      } catch {
        held = null;
      }
    }
    for (const key of missing) {
      if (!held || held.has(key)) restricted.add(key);
    }
  }

  // A plain answer under a sensitive key (stored before that key became sensitive) counts too: never an unaudited view.
  const sensitiveKeys = new Set(template.sensitiveFieldKeys);
  const holdsSensitive = row.hasSensitiveAnswers
    || Object.keys(row.answers as Record<string, unknown>).some((key) => sensitiveKeys.has(key));
  if (viewer.kind === "TLT_DIRECTOR") {
    // Every view by the TLT director is recorded, with or without sensitive answers (#1686): ids and the form key only,
    // no name and no answer. Written first; if it fails nothing is returned.
    await writeAuditLog({
      action: "TLT_FORM_SUBMISSION_VIEWED",
      entityType: "ClubFormSubmission",
      entityId: row.id,
      summary: "The TLT director opened a TLT form.",
      metadata: {
        ...viewerAuditFields(viewer).metadata,
        submissionId: row.id,
        templateKey: template.key,
        organizationId: row.organizationId,
      },
    });
  } else if (holdsSensitive) {
    const who = viewerAuditFields(viewer);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_SUBMISSION_VIEWED",
      entityType: "ClubFormSubmission",
      entityId: row.id,
      summary: "Opened a club form that has sensitive answers.",
      metadata: {
        ...who.metadata,
        organizationId: row.organizationId,
        templateKey: template.key,
        purpose,
        sensitiveRevealed: reveal,
        birthDatesRevealed: revealBirthDates,
      },
    });
  }

  const answers: Record<string, unknown> = { ...(row.answers as Record<string, unknown>) };
  // Sensitive answers shown as locked while the personal-data key is unavailable (the rest of the form still shows).
  let lockedKeys: string[] = [];
  // Defense in depth: a restricted key never leaves here, even if it was stored in the plain column.
  for (const key of restricted) delete answers[key];
  if ((reveal || revealBirthDates) && row.sealedSensitiveAnswers) {
    try {
      const opened = openSensitiveAnswers(row.id, row.sealedSensitiveAnswers);
      // Only the keys this viewer may read leave this function.
      for (const [key, value] of Object.entries(opened)) {
        if (!restricted.has(key)) answers[key] = value;
      }
    } catch (error) {
      if (error instanceof DataKeyUnavailableError) {
        lockedKeys = [...new Set([...template.sensitiveFieldKeys, ...emergencyPlainKeys(template.key)])].filter((key) => !restricted.has(key));
      } else if (error instanceof SecretBoxError) {
        throw new ClubFormError("SENSITIVE_UNREADABLE", "The sensitive answers on this form can't be read on this server.");
      } else {
        throw error;
      }
    }
  }
  // Editing a draft: the form offers only the fields it still shows. Answers to a hidden or removed field stay on
  // the server (the save carries them forward); they are never returned to the client.
  if (editingDraft) {
    const offered = new Set(allFields(fillDefinition(template)).map((field) => field.key));
    for (const key of Object.keys(answers)) {
      if (!offered.has(key)) delete answers[key];
    }
  }
  // An outing permission slip (#1672) also shows the club's own questions, in their own section.
  const outing = row.link?.outing ? readStoredOuting(row.link.outing) : null;
  const shownDefinition = editingDraft ? fillDefinition(template) : template.definition;
  // Files (#2361): names leave here only for the club's director or deputy and system administrators. Everyone else
  // learns nothing about them, not even whether there are any ("Restricted").
  // A file left on a question since removed still shows, so the stored count counts too.
  const asksForFiles = allFields(template.definition).some((field) => field.type === "FILE");
  const holdsFiles = (row._count?.uploads ?? 0) > 0;
  const filesAllowed = (asksForFiles || holdsFiles) && (await viewerCanSeeClubFormFiles(viewer, row.organizationId));
  const files = filesAllowed && holdsFiles ? await listClubFormFiles(row.id) : [];
  if (files.length > 0) {
    const who = viewerAuditFields(viewer);
    await writeAuditLog({
      ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}),
      action: "CLUB_FORM_FILES_LISTED",
      entityType: "ClubFormSubmission",
      entityId: row.id,
      summary: "The list of a club form's files was viewed.",
      metadata: { ...who.metadata, organizationId: row.organizationId, fileCount: files.length },
    });
  }
  return {
    files,
    filesRestricted: asksForFiles && !filesAllowed,
    id: row.id,
    template: {
      key: template.key,
      name: template.name,
      description: template.description,
      printLayout: template.printLayout,
      definition: outing ? withOutingQuestions(shownDefinition, outing.questions, row.organization?.name ?? "") : shownDefinition,
      sectionNotes: template.sectionNotes,
      sensitiveFieldKeys: template.sensitiveFieldKeys,
      staffOnlyFieldKeys: template.staffOnlyFieldKeys,
      version: template.version,
      hiddenFieldKeys: template.hiddenFieldKeys,
      enabled: template.enabled,
      fillMode: template.fillMode,
    },
    organization: { id: row.organizationId, name: clubFormClubLabel(row.organization?.name, row.unlistedClubName) },
    clubYear: row.clubYear,
    rosterMemberId: row.rosterMemberId,
    subjectName: row.subjectName,
    status: row.status,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    enteredVia: row.enteredVia,
    /** Who sent the private link (#1221): their role and name; null for a form not filled through a link, or a link from before this was recorded. */
    linkSentBy: row.link?.createdAs
      ? { role: row.link.createdAs, name: row.link.createdByAccount?.displayName ?? row.link.createdByUser?.displayName ?? "" }
      : null,
    hasSensitiveAnswers: row.hasSensitiveAnswers,
    answers,
    /**
     * "Add to roster" (#721), for a club's director or deputy only: whether the form can be added (its template's
     * setting is on and passes every check, and the form is submitted and not yet added), or what was done with it.
     * Holds no answer.
     */
    rosterAdd: viewer.kind !== "CLUB_LEADER" ? null : (() => {
      // A member who was removed from the roster is gone: the form counts as not added, so it can be added again.
      const done = row.rosterAction && row.rosterActionMemberId && row.rosterActionMember?.status !== "REMOVED"
        ? { action: row.rosterAction, memberId: row.rosterActionMemberId, clubYear: row.rosterActionMember?.clubYear ?? row.clubYear }
        : null;
      return {
        available: !done && row.status === "SUBMITTED" && usableRosterMapping(current.rosterMapping, current) !== null,
        done,
      };
    })(),
    sensitiveRevealed: reveal,
    /** Fields shown as "Restricted": every sensitive field this viewer may not read, answered or not, so a blank does not tell. */
    restrictedKeys: [...restricted],
    /** Sensitive fields shown as "Locked" because the personal-data key is unavailable right now (otherwise empty). */
    lockedKeys,
  };
}

export type ClubFormSubmissionView = Awaited<ReturnType<typeof getSubmissionForViewer>>;
