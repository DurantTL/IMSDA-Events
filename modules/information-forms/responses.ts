import "server-only";

import { InformationFormStatus, InformationFormVersionStatus, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { fieldDisplayLabel, isFieldVisible, isInformationField, validateTestResponses } from "@/modules/forms/definition";
import { isDisplayOnlyDefinition, parseInformationFormDefinition, parseStoredInformationFormDefinition, informationFormFields, type InformationFormDefinition } from "@/modules/information-forms/definition";
import { scopeWhere, type InformationFormTarget } from "@/modules/information-forms/domain";
import { recordInformationFormSignatures } from "@/modules/information-forms/signatures";
import { InformationFormError } from "@/modules/information-forms/errors";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import { sendInformationFormSubmittedAlert } from "@/modules/information-forms/submission-alert";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { debriefFormAccess, hasAnsweredDebrief } from "@/modules/event-debriefs/access";
import { withLiveDirectory } from "@/modules/information-forms/live-directory";
import { toCsv } from "@/modules/reporting/csv";
import { answersMatchSearch, hasResponseFilters, NO_RESPONSE_FILTERS, RESPONSE_READ_LIMIT, responseDateBounds, summarizeResponses, type ResponseFilters } from "@/modules/information-forms/response-filters";

/** One member row with its text trimmed and a typed-in age as a number; anything unexpected is left for the validator to refuse. */
export function normalizeMemberRow(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  return Object.fromEntries(Object.entries(row as Record<string, unknown>).map(([key, value]) => {
    if (typeof value !== "string") return [key, value];
    const text = value.trim();
    return [key, key === "age" && /^\d{1,3}$/.test(text) ? Number(text) : text];
  }));
}

/** One answer, labelled from the version it was answered on. */
export type LabelledAnswer = { key: string; label: string; type: string; value: unknown };

/** Past this many responses an export is refused rather than silently cut short. */
export const MAX_EXPORT_ROWS = RESPONSE_READ_LIMIT;

/**
 * The answers of one response, labelled by the definition of the version they were answered on (#1148). A field a later
 * version dropped is still listed, under the label it had then; only keys that version never had are left out.
 */
export function labelAnswers(definition: InformationFormDefinition, answers: Record<string, unknown>): LabelledAnswer[] {
  return informationFormFields(definition).flatMap((field) => {
    if (isInformationField(field)) return [];
    const value = answers[field.key];
    if (value === undefined || value === null || value === "") return [];
    return [{ key: field.key, label: fieldDisplayLabel(field), type: field.type, value }];
  });
}

function answersOf(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A member row as one readable line: name, age, level, working on. */
export function memberRowText(row: unknown): string {
  if (!row || typeof row !== "object" || Array.isArray(row)) return String(row);
  const record = row as Record<string, unknown>;
  return ["name", "age", "level", "working_on"].map((key) => record[key]).filter((part) => part !== undefined && part !== null && part !== "").map(String).join(", ");
}

function formatCell(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => (item && typeof item === "object" ? memberRowText(item) : String(item))).join("; ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value && typeof value === "object") return JSON.stringify(value);
  return value === undefined || value === null ? "" : String(value);
}

type ResponseRow = {
  id: string;
  versionId: string;
  answers: Prisma.JsonValue;
  attendeeAccountId: string | null;
  submittedAt: Date;
  version: { versionNumber: number; definition: Prisma.JsonValue };
  review: ReviewRow | null;
};

type ReviewRow = {
  handledAt: Date | null;
  handledBy: { displayName: string } | null;
  note: string;
  noteUpdatedAt: Date | null;
  noteUpdatedBy: { displayName: string } | null;
};

/** The staff follow-up on one response (#2242): handled (who, when) and the note (who last edited, when). */
export type ResponseReview = {
  handled: boolean;
  handledAt: Date | null;
  handledByName: string | null;
  note: string;
  noteUpdatedAt: Date | null;
  noteUpdatedByName: string | null;
};

export function presentReview(review: ReviewRow | null): ResponseReview {
  return {
    handled: review?.handledAt != null,
    handledAt: review?.handledAt ?? null,
    handledByName: review?.handledBy?.displayName ?? null,
    note: review?.note ?? "",
    noteUpdatedAt: review?.noteUpdatedAt ?? null,
    noteUpdatedByName: review?.noteUpdatedBy?.displayName ?? null,
  };
}

function present(row: ResponseRow) {
  return {
    id: row.id,
    versionId: row.versionId,
    versionNumber: row.version.versionNumber,
    submittedAt: row.submittedAt,
    signedIn: row.attendeeAccountId !== null,
    review: presentReview(row.review),
    answers: labelAnswers(parseStoredInformationFormDefinition(row.version.definition), answersOf(row.answers)),
  };
}

/** What staff see of a signature's evidence: who signed, when, and the statement's fingerprint. The network address is kept but never shown here. */
export type ResponseSignature = { fieldLabel: string; signerName: string; signedAt: Date; statementFingerprint: string; networkAddressRecorded: boolean };

async function responseSignatures(responseId: string): Promise<ResponseSignature[]> {
  const rows = await getPrisma().informationFormSignatureEvidence.findMany({
    where: { responseId },
    orderBy: [{ signedAt: "asc" }, { id: "asc" }],
    select: { fieldLabel: true, signerName: true, signedAt: true, contentHash: true, ipAddress: true },
  });
  return rows.map((row) => ({ fieldLabel: row.fieldLabel, signerName: row.signerName, signedAt: row.signedAt, statementFingerprint: row.contentHash.slice(0, 12), networkAddressRecorded: row.ipAddress !== null }));
}

export async function assertFormInTarget(target: InformationFormTarget, formId: string) {
  const form = await getPrisma().informationForm.findFirst({ where: { id: formId, ...scopeWhere(target) }, select: { id: true, name: true, slug: true } });
  if (!form) throw new InformationFormError("FORM_NOT_FOUND", "That information form was not found.");
  return form;
}

const responseSelect = {
  id: true, versionId: true, answers: true, attendeeAccountId: true, submittedAt: true,
  version: { select: { versionNumber: true, definition: true } },
  review: { select: { handledAt: true, note: true, noteUpdatedAt: true, handledBy: { select: { displayName: true } }, noteUpdatedBy: { select: { displayName: true } } } },
} satisfies Prisma.InformationFormResponseSelect;

const newestFirst = [{ submittedAt: "desc" }, { id: "desc" }] satisfies Prisma.InformationFormResponseOrderByWithRelationInput[];

/** The rows a search and date range select, and whether a search stopped at the read limit (so older matches were not looked at). */
export type ResponseSelection = { where: Prisma.InformationFormResponseWhereInput; searchCapped: boolean };

/**
 * The rows a search and date range select, for this form only (#2219). With no filters it is just the form's responses.
 * A search reads at most `MAX_EXPORT_ROWS` of the newest responses in the range and keeps those whose shown answers (the
 * ones `labelAnswers` lists) contain every word typed, so paging, the total, the summary and an export all see the same set.
 * `searchCapped` is true when more responses than that were in range, so a match among the older ones may be missing.
 * Compute it once per request and pass it on rather than searching again.
 */
export async function resolveResponseSelection(formId: string, filters: ResponseFilters): Promise<ResponseSelection> {
  const bounds = responseDateBounds(filters);
  const base: Prisma.InformationFormResponseWhereInput = {
    formId,
    ...(bounds.gte || bounds.lt ? { submittedAt: bounds } : {}),
    // Handled is the tick (#2242); a response nobody has opened has no review row, so it is not handled.
    ...(filters.handled === "done" ? { review: { is: { handledAt: { not: null } } } } : {}),
    ...(filters.handled === "open" ? { OR: [{ review: { is: null } }, { review: { is: { handledAt: null } } }] } : {}),
  };
  if (!filters.q) return { where: base, searchCapped: false };
  const prisma = getPrisma();
  const [read, versions] = await Promise.all([
    prisma.informationFormResponse.findMany({ where: base, orderBy: newestFirst, take: MAX_EXPORT_ROWS + 1, select: { id: true, versionId: true, answers: true } }),
    prisma.informationFormVersion.findMany({ where: { formId }, select: { id: true, definition: true } }),
  ]);
  const definitions = new Map(versions.map((version) => [version.id, parseStoredInformationFormDefinition(version.definition)]));
  const searchCapped = read.length > MAX_EXPORT_ROWS;
  const matches = read.slice(0, MAX_EXPORT_ROWS).filter((row) => {
    const definition = definitions.get(row.versionId);
    if (!definition) return false;
    const shown = Object.fromEntries(labelAnswers(definition, answersOf(row.answers)).map((answer) => [answer.key, answer.value]));
    return answersMatchSearch(shown, filters.q);
  });
  return { where: { ...base, id: { in: matches.map((row) => row.id) } }, searchCapped };
}

/** The message of an export that cannot be complete: too many responses, or a search that did not reach them all. */
function exportTooLarge(total: number, searchCapped: boolean) {
  if (searchCapped) return new InformationFormError("EXPORT_TOO_LARGE", `The search looked at only the newest ${MAX_EXPORT_ROWS.toLocaleString("en-US")} responses in this date range, so this export could miss older matches. Narrow the dates and try again.`);
  return new InformationFormError("EXPORT_TOO_LARGE", `This selection has ${total.toLocaleString("en-US")} responses, more than the ${MAX_EXPORT_ROWS.toLocaleString("en-US")} one export can hold. Narrow the dates, or ask a developer for a bulk export.`);
}

/** Newest first, a page at a time; `nextCursor` is the id to pass for the next page. `total` counts the responses the filters select. */
export async function listInformationFormResponses(target: InformationFormTarget, formId: string, options: { limit: number; cursor?: string; filters?: ResponseFilters; selection?: ResponseSelection }) {
  await assertFormInTarget(target, formId);
  const filters = options.filters ?? NO_RESPONSE_FILTERS;
  const { where, searchCapped } = options.selection ?? await resolveResponseSelection(formId, filters);
  const rows = await getPrisma().informationFormResponse.findMany({
    where,
    orderBy: newestFirst,
    take: options.limit + 1,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
    select: responseSelect,
  });
  const page = rows.slice(0, options.limit);
  const total = await getPrisma().informationFormResponse.count({ where });
  return {
    responses: page.map(present),
    nextCursor: rows.length > options.limit ? page[page.length - 1]!.id : null,
    total,
    searchCapped,
    // What the form has in all, so a page can say "3 of 40" while filtered.
    allTotal: hasResponseFilters(filters) ? await getPrisma().informationFormResponse.count({ where: { formId } }) : total,
  };
}

/**
 * One response of this form. With `neighbours`, also the ids of the response just before it (newer) and just after it
 * (older) in the order the filters give, so staff can step through the same list they came from (#2219).
 */
export async function getInformationFormResponse(target: InformationFormTarget, formId: string, responseId: string, options: { filters?: ResponseFilters; neighbours?: boolean; selection?: ResponseSelection } = {}): Promise<ReturnType<typeof present> & { signatures: ResponseSignature[]; previousId?: string | null; nextId?: string | null }> {
  await assertFormInTarget(target, formId);
  const row = await getPrisma().informationFormResponse.findFirst({ where: { id: responseId, formId }, select: responseSelect });
  if (!row) throw new InformationFormError("RESPONSE_NOT_FOUND", "That response was not found.");
  const signatures = await responseSignatures(responseId);
  if (!options.neighbours) return { ...present(row), signatures };
  const { where } = options.selection ?? await resolveResponseSelection(formId, options.filters ?? NO_RESPONSE_FILTERS);
  const prisma = getPrisma();
  const [newer, older] = await Promise.all([
    prisma.informationFormResponse.findFirst({
      where: { AND: [where, { OR: [{ submittedAt: { gt: row.submittedAt } }, { submittedAt: row.submittedAt, id: { gt: row.id } }] }] },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }], select: { id: true },
    }),
    prisma.informationFormResponse.findFirst({
      where: { AND: [where, { OR: [{ submittedAt: { lt: row.submittedAt } }, { submittedAt: row.submittedAt, id: { lt: row.id } }] }] },
      orderBy: newestFirst, select: { id: true },
    }),
  ]);
  return { ...present(row), signatures, previousId: newer?.id ?? null, nextId: older?.id ?? null };
}

/**
 * The summary of the responses the filters select (#2219): per question, how many answered, the count per choice and the
 * latest text answers. It reads at most `MAX_EXPORT_ROWS` of the newest responses and says so when it stopped there
 * (`capped`), so a number is never presented as complete when it is not.
 */
export async function summarizeInformationFormResponses(target: InformationFormTarget, formId: string, filters: ResponseFilters = NO_RESPONSE_FILTERS, selection?: ResponseSelection) {
  await assertFormInTarget(target, formId);
  const prisma = getPrisma();
  const { where } = selection ?? await resolveResponseSelection(formId, filters);
  const total = await prisma.informationFormResponse.count({ where });
  const [rows, versions] = await Promise.all([
    prisma.informationFormResponse.findMany({ where, orderBy: newestFirst, take: MAX_EXPORT_ROWS, select: { versionId: true, answers: true, submittedAt: true } }),
    prisma.informationFormVersion.findMany({ where: { formId, status: { not: InformationFormVersionStatus.DRAFT } }, orderBy: { versionNumber: "desc" }, select: { id: true, definition: true } }),
  ]);
  const definitions = new Map<string, InformationFormDefinition>();
  // Newest version first, so its choices (and order) win for a question that changed.
  const optionsByKey = new Map<string, string[]>();
  for (const version of versions) {
    const definition = parseStoredInformationFormDefinition(version.definition);
    definitions.set(version.id, definition);
    for (const field of informationFormFields(definition)) {
      if (isInformationField(field) || optionsByKey.has(field.key) || field.options.length === 0) continue;
      optionsByKey.set(field.key, field.options);
    }
  }
  const questions = summarizeResponses(rows.map((row) => {
    const definition = definitions.get(row.versionId);
    return { submittedAt: row.submittedAt, answers: definition ? labelAnswers(definition, answersOf(row.answers)) : [] };
  }), optionsByKey);
  return { total, read: rows.length, capped: total > rows.length, limit: MAX_EXPORT_ROWS, questions };
}

/**
 * Every response as CSV. Columns cover every version of the form: a field a later version dropped keeps its column,
 * headed by the label of the newest version that still had it. Cells go through the formula-safe escaper.
 */
export async function buildInformationFormResponsesCsv(target: InformationFormTarget, formId: string, actorUserId: string, filters: ResponseFilters = NO_RESPONSE_FILTERS) {
  const form = await assertFormInTarget(target, formId);
  const prisma = getPrisma();
  const { where, searchCapped } = await resolveResponseSelection(formId, filters);
  const total = await prisma.informationFormResponse.count({ where });
  if (searchCapped || total > MAX_EXPORT_ROWS) throw exportTooLarge(total, searchCapped);
  const versions = await prisma.informationFormVersion.findMany({
    where: { formId, status: { not: InformationFormVersionStatus.DRAFT } },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true, definition: true },
  });
  // Newest version first, so its label wins; column order follows the newest definition, then older-only fields.
  const columns = new Map<string, string>();
  for (const version of versions) {
    for (const field of informationFormFields(parseStoredInformationFormDefinition(version.definition))) {
      if (isInformationField(field)) continue;
      if (!columns.has(field.key)) columns.set(field.key, fieldDisplayLabel(field));
    }
  }
  const rows = await prisma.informationFormResponse.findMany({
    where, orderBy: [{ submittedAt: "asc" }, { id: "asc" }], take: MAX_EXPORT_ROWS,
    select: { answers: true, attendeeAccountId: true, submittedAt: true, version: { select: { versionNumber: true } } },
  });
  const keys = [...columns.keys()];
  const csv = toCsv([
    ["Submitted at", "Form version", "Signed in", ...keys.map((key) => columns.get(key)!)],
    ...rows.map((row) => {
      const answers = answersOf(row.answers);
      return [row.submittedAt.toISOString(), row.version.versionNumber, row.attendeeAccountId ? "Yes" : "No", ...keys.map((key) => formatCell(answers[key]))];
    }),
  ]);
  // Counts and ids only; no answer ever reaches the audit log.
  await writeAuditLog({
    ...(target.scope === "EVENT" ? { eventId: target.eventId } : {}),
    actorUserId, action: "INFORMATION_FORM_RESPONSES_EXPORTED", entityType: "InformationForm", entityId: formId,
    summary: `Exported ${rows.length} response${rows.length === 1 ? "" : "s"} of ${form.name}.`,
    metadata: { formId, scope: target.scope, rowCount: rows.length, ...(hasResponseFilters(filters) ? { filtered: true } : {}), productionWrite: false },
  });
  return { csv, filename: `${form.slug}-responses.csv`, rowCount: rows.length };
}

/** The key of a form's member list field in a definition, if it has one. */
export function memberListFieldKeys(definition: InformationFormDefinition): string[] {
  return informationFormFields(definition).filter((field) => field.type === "MEMBER_LIST").map((field) => field.key);
}

/**
 * Every member of every response as CSV, one row per member (#1222): club, name, age, level, working on, so the list can be
 * imported into Adventurer rosters later (#840). The club is the response's `club_name` answer. A response with no members
 * adds no row. Cells go through the same formula-safe escaper as the response export.
 */
export async function buildInformationFormMembersCsv(target: InformationFormTarget, formId: string, actorUserId: string, filters: ResponseFilters = NO_RESPONSE_FILTERS) {
  const form = await assertFormInTarget(target, formId);
  const prisma = getPrisma();
  const { where, searchCapped } = await resolveResponseSelection(formId, filters);
  const total = await prisma.informationFormResponse.count({ where });
  if (searchCapped || total > MAX_EXPORT_ROWS) throw exportTooLarge(total, searchCapped);
  const versions = await prisma.informationFormVersion.findMany({
    where: { formId, status: { not: InformationFormVersionStatus.DRAFT } },
    select: { definition: true },
  });
  const memberKeys = new Set(versions.flatMap((version) => memberListFieldKeys(parseStoredInformationFormDefinition(version.definition))));
  if (memberKeys.size === 0) throw new InformationFormError("INVALID_REQUEST", "This form has no member list to export.");
  const responses = await prisma.informationFormResponse.findMany({
    where, orderBy: [{ submittedAt: "asc" }, { id: "asc" }], take: MAX_EXPORT_ROWS,
    select: { answers: true },
  });
  const rows: Array<Array<string | number>> = [];
  for (const response of responses) {
    const answers = answersOf(response.answers);
    // The club is the response's `club_name` answer (the Adventurer annual registration's question); a form without one falls back to the form's name.
    const club = formatCell(answers.club_name) || form.name;
    for (const key of memberKeys) {
      const members = answers[key];
      if (!Array.isArray(members)) continue;
      for (const member of members) {
        const record = member && typeof member === "object" && !Array.isArray(member) ? member as Record<string, unknown> : {};
        rows.push([club, formatCell(record.name), formatCell(record.age), formatCell(record.level), formatCell(record.working_on)]);
      }
    }
  }
  const csv = toCsv([["Club", "Name", "Age", "Level", "Working on"], ...rows]);
  // Counts and ids only; no answer ever reaches the audit log.
  await writeAuditLog({
    ...(target.scope === "EVENT" ? { eventId: target.eventId } : {}),
    actorUserId, action: "INFORMATION_FORM_RESPONSES_EXPORTED", entityType: "InformationForm", entityId: formId,
    summary: `Exported ${rows.length} member row${rows.length === 1 ? "" : "s"} from ${responses.length} response${responses.length === 1 ? "" : "s"} of ${form.name}.`,
    metadata: { formId, scope: target.scope, rowCount: rows.length, format: "members", ...(hasResponseFilters(filters) ? { filtered: true } : {}), productionWrite: false },
  });
  return { csv, filename: `${form.slug}-members.csv`, rowCount: rows.length };
}

/**
 * Whether one stored answer says something: non-blank text, a chosen option (a yes/no choice is stored as its text), a
 * number, a ticked box, or a filled group such as an address. An unticked box says nothing, so it cannot carry an empty send.
 */
function hasAnswerText(value: unknown): boolean {
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some(hasAnswerText);
  if (typeof value === "number") return true;
  if (typeof value === "boolean") return value;
  if (value && typeof value === "object") return Object.values(value).some(hasAnswerText);
  return false;
}

/**
 * Stores one submitted response against the form's current published version (#1148). The same `idempotencyKey` for the
 * same form stores once and returns the stored response, so a retried submit never doubles. Used by the public fill
 * page (part C); the caller has already decided who is allowed to answer, and passes the signed-in account if any.
 */

export async function storeInformationFormResponse(input: {
  formId: string;
  idempotencyKey: string;
  answers: Record<string, unknown>;
  attendeeAccountId?: string | null;
  /** The published version the person was shown. A form with a signature refuses answers given on an older version. */
  versionId?: string;
  now?: Date;
  /** What the server knows about the request, for signature evidence only: the trusted client IP and the user agent. */
  requestContext?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  const prisma = getPrisma();
  const now = input.now ?? new Date();
  const form = await prisma.informationForm.findUnique({
    where: { id: input.formId },
    include: { versions: { where: { status: InformationFormVersionStatus.PUBLISHED }, take: 1 } },
  });
  if (!form) throw new InformationFormError("FORM_NOT_FOUND", "That information form was not found.");
  const existing = await prisma.informationFormResponse.findUnique({ where: { formId_idempotencyKey: { formId: form.id, idempotencyKey: input.idempotencyKey } }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  const version = form.versions[0];
  const isOpen = form.status === InformationFormStatus.OPEN && version && (!form.opensAt || form.opensAt <= now) && (!form.closesAt || form.closesAt > now);
  if (!isOpen || !version) throw new InformationFormError("FORM_NOT_OPEN", "This form is not taking answers right now.");
  if (form.fillAccess === "SIGNED_IN" && !input.attendeeAccountId) throw new InformationFormError("SIGN_IN_REQUIRED", "Sign in to answer this form.");
  // The debrief and the director evaluation (#1679) take an answer only from the people they were sent to, one each. Decided
  // here, on the server, whatever page or request got this far.
  const debrief = form.purpose ? await debriefFormAccess(form.id, input.attendeeAccountId, now) : { kind: "NOT_DEBRIEF" as const };
  if (debrief.kind === "DENIED") {
    if (debrief.reason === "SIGN_IN_REQUIRED") throw new InformationFormError("SIGN_IN_REQUIRED", "Sign in to answer this form.");
    throw new InformationFormError("NOT_ALLOWED", "This form is not available to your account.");
  }
  if (debrief.kind === "ALLOWED" && input.attendeeAccountId && await hasAnsweredDebrief(form.id, input.attendeeAccountId)) {
    throw new InformationFormError("ALREADY_ANSWERED", "You have already answered this form. Thank you.");
  }
  // Club, church and school pickers take their choices from the live directory, the same list the fill page showed.
  const definition = await withLiveDirectory(parseInformationFormDefinition(version.definition));
  // A signature records the statement of the version it is saved against, so a form republished while someone was filling it in
  // must not sign a statement they never saw (registration forms refuse this too).
  if (input.versionId && input.versionId !== version.id && informationFormFields(definition).some((field) => field.type === "SIGNATURE")) {
    throw new InformationFormError("FORM_VERSION_CHANGED", "This form was updated while you were filling it in. Reload the page, read it again and send your answers.");
  }
  // A display-only form (#2185) shows information and has nothing to answer, so no answer is stored whatever page sent it.
  if (isDisplayOnlyDefinition(definition)) throw new InformationFormError("NOT_ALLOWED", "This form only shows information. It does not take answers.");
  // Only keys the version asks (and shows) are kept, so a stray key can never be stored.
  const answers: Record<string, unknown> = {};
  for (const field of informationFormFields(definition)) {
    if (isInformationField(field)) continue;
    if (isFieldVisible(field, input.answers) && input.answers[field.key] !== undefined) answers[field.key] = input.answers[field.key];
  }
  // A member list's rows are tidied (trimmed text, a typed age) so the stored answer and its export read the same everywhere.
  for (const field of informationFormFields(definition)) {
    if (isInformationField(field)) continue;
    const rows = answers[field.key];
    if (field.type === "MEMBER_LIST" && Array.isArray(rows)) answers[field.key] = rows.map(normalizeMemberRow);
  }
  const check = validateTestResponses(definition, answers, {}, undefined, { ignoreAvailability: true });
  if (!check.isValid) throw new InformationFormError("ANSWERS_INVALID", check.issues[0]!.message, check.issues.map((issue) => ({ key: issue.key, message: issue.message })));
  // An empty send would use up the one answer the debrief takes from each person, so it is refused with a plain reason (#1679).
  if (form.purpose && !Object.values(answers).some(hasAnswerText)) {
    throw new InformationFormError("ANSWERS_INVALID", "Answer at least one question before sending.");
  }
  // Read before the response is written; a failed read counts as on (the settings module's own rule).
  const alertEnabled = await isNotificationEnabled("INFORMATION_FORM_SUBMITTED");
  try {
    const data = {
      formId: form.id, versionId: version.id, answers: answers as Prisma.InputJsonValue,
      attendeeAccountId: input.attendeeAccountId ?? null,
      idempotencyKey: input.idempotencyKey,
    };
    const select = { id: true, submittedAt: true } as const;
    const accountId = input.attendeeAccountId;
    // Typed-name signatures are written with the response or not at all.
    const createWithSignatures = async (tx: Prisma.TransactionClient) => {
      const response = await tx.informationFormResponse.create({ data, select });
      await recordInformationFormSignatures(tx, {
        formId: form.id, responseId: response.id, versionId: version.id, definition, answers,
        signedAt: response.submittedAt, ipAddress: input.requestContext?.ipAddress ?? null, userAgent: input.requestContext?.userAgent ?? null,
      });
      return response;
    };
    const created = form.purpose && accountId
      // One answer per person holds under concurrent sends: the check and the write share a lock on this form and person (#1679).
      ? await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${form.id}), hashtext(${accountId}))`;
        // A retried send of the same answer returns the stored one rather than "already answered".
        const retried = await tx.informationFormResponse.findUnique({ where: { formId_idempotencyKey: { formId: form.id, idempotencyKey: input.idempotencyKey } }, select });
        if (retried) return { ...retried, retried: true as const };
        if (await hasAnsweredDebrief(form.id, accountId, tx)) throw new InformationFormError("ALREADY_ANSWERED", "You have already answered this form. Thank you.");
        return createWithSignatures(tx);
      })
      : await prisma.$transaction((tx) => createWithSignatures(tx));
    if ("retried" in created) return { id: created.id, created: false };
    // After the response is stored, and never throwing: the saved response stands whatever happens to the alert (#1222).
    await sendInformationFormSubmittedAlert({ responseId: created.id, formId: form.id, submittedAt: created.submittedAt }, alertEnabled);
    return { id: created.id, created: true };
  } catch (error) {
    // A concurrent retry stored it first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await prisma.informationFormResponse.findUnique({ where: { formId_idempotencyKey: { formId: form.id, idempotencyKey: input.idempotencyKey } }, select: { id: true } });
      if (winner) return { id: winner.id, created: false };
    }
    throw error;
  }
}
