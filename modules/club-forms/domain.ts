import { z } from "zod";
import { actAsActorRoleFields, type ActAsActorRole } from "@/modules/audit/act-as-actor-role";
import { clubFormTemplateSeeds, type ClubFormFillMode } from "@/modules/club-forms/definitions";
import { parseRosterMapping, rosterMappingProblems, type RosterMapping } from "@/modules/club-forms/roster-mapping";
import { formatAddressDisplay, isPlainAddressObject, sanitizeAddressInput } from "@/modules/forms/address";
import {
  isFieldVisible,
  isUnansweredField,
  normalizeTypedAnswers,
  registrationFormDefinitionSchema,
  todayDateValue,
  validateTestResponses,
  type RegistrationFormDefinition,
  type RegistrationFormField,
} from "@/modules/forms/definition";

/**
 * Pure rules for club forms (#610): the template record, splitting answers
 * into plain and sensitive halves, validation on the registration-form
 * validator, and who may do what. Nothing here reads the database, so the
 * rules can be tested without one.
 */

export const CLUB_FORM_LINK_DEFAULT_DAYS = 14;
export const CLUB_FORM_LINK_MIN_DAYS = 1;
export const CLUB_FORM_LINK_MAX_DAYS = 30;
/** What a viewer without access to sensitive answers sees in their place. */
export const RESTRICTED_LABEL = "Restricted";
/** The largest answers payload accepted, in bytes of JSON. */
export const CLUB_FORM_MAX_ANSWERS_BYTES = 200_000;

/** The stored value if it is a valid fill mode, else the code seed's default, else "FAMILY" (a template made in the app). */
export function effectiveClubFormFillMode(stored: string | null | undefined, key: string): ClubFormFillMode {
  if (stored === "FAMILY" || stored === "CLUB" || stored === "OPEN_APPLICATION") return stored;
  return clubFormTemplateSeeds.find((seed) => seed.key === key)?.fillMode ?? "FAMILY";
}

export const clubFormPrintLayouts = ["STANDARD", "PASSENGER_LIST"] as const;
export type ClubFormPrintLayout = typeof clubFormPrintLayouts[number];

export const sectionNotesSchema = z.record(z.string(), z.array(z.string().trim().min(1).max(2000)).max(20));

export type ClubFormTemplateRecord = {
  id: string;
  key: string;
  name: string;
  description: string;
  version: number;
  definition: RegistrationFormDefinition;
  sectionNotes: Record<string, string[]>;
  sensitiveFieldKeys: string[];
  /**
   * The birth-date class of sensitive field (ADR 0005 Addendum A): a subset of
   * `sensitiveFieldKeys`. Only the club's own director and deputies and system
   * administrators may read these; Event Admins and Area Coordinators see
   * "Restricted" even though Event Admins may read the other sensitive answers.
   */
  birthDateFieldKeys: string[];
  staffOnlyFieldKeys: string[];
  /**
   * Fields kept in the definition (so their flags and old answers stay put)
   * but not offered to new fills (#712).
   */
  hiddenFieldKeys: string[];
  printLayout: ClubFormPrintLayout;
  /**
   * The "Allow adding to the roster" setting (#721): the stored mapping, or the
   * code seed's (off) until one is stored. Null for a form with neither.
   */
  rosterMapping: RosterMapping | null;
  enabled: boolean;
  /** Who fills it in (#1229): the stored setting, or the code seed's default. */
  fillMode: ClubFormFillMode;
  /** Edited or created in the app (#712): `club-forms:sync` leaves it alone. */
  customized: boolean;
};

export type ClubFormTemplateSpec = Pick<
  ClubFormTemplateRecord,
  "definition" | "sectionNotes" | "sensitiveFieldKeys" | "birthDateFieldKeys" | "staffOnlyFieldKeys"
> & { hiddenFieldKeys?: string[]; rosterMapping?: RosterMapping | null };

/**
 * Sets every auto-date field the answers should carry to today's date in the
 * conference zone, replacing anything the client sent. Used by the private
 * link, where the date is the server's to give; `excludeKeys` (staff-only
 * fields) are left alone, and a field hidden by a "show only when" rule stays
 * empty.
 */
export function withAutoDates(
  definition: RegistrationFormDefinition,
  answers: Record<string, unknown>,
  excludeKeys: readonly string[] = [],
  now: Date = new Date(),
): Record<string, unknown> {
  const next = { ...answers };
  const today = todayDateValue(now);
  for (const field of allFields(definition)) {
    if (field.type !== "DATE" || field.autoDate !== "TODAY" || excludeKeys.includes(field.key)) continue;
    if (isFieldVisible(field, answers)) next[field.key] = today;
    else delete next[field.key];
  }
  return next;
}

export function allFields(definition: RegistrationFormDefinition): RegistrationFormField[] {
  return definition.sections.flatMap((section) => section.fields);
}

/**
 * Problems with a template's own configuration: sensitive, staff-only and
 * note keys that name nothing, or a field marked both. Empty for a valid one.
 */
export function templateSpecProblems(spec: ClubFormTemplateSpec): string[] {
  const problems: string[] = [];
  const keys = new Set(allFields(spec.definition).map((field) => field.key));
  const sectionIds = new Set(spec.definition.sections.map((section) => section.id));
  for (const key of spec.sensitiveFieldKeys) {
    if (!keys.has(key)) problems.push(`Sensitive field ${key} is not in the form.`);
  }
  for (const key of spec.birthDateFieldKeys) {
    if (!keys.has(key)) problems.push(`Birth-date field ${key} is not in the form.`);
    if (!spec.sensitiveFieldKeys.includes(key)) problems.push(`Birth-date field ${key} must also be a sensitive field.`);
  }
  for (const key of spec.staffOnlyFieldKeys) {
    if (!keys.has(key)) problems.push(`Staff-only field ${key} is not in the form.`);
    if (spec.sensitiveFieldKeys.includes(key)) problems.push(`Field ${key} cannot be both staff-only and sensitive.`);
  }
  for (const id of Object.keys(spec.sectionNotes)) {
    if (!sectionIds.has(id)) problems.push(`Notes name section ${id}, which is not in the form.`);
  }
  if (spec.rosterMapping) problems.push(...rosterMappingProblems(spec.rosterMapping, spec));
  return problems;
}

/** Reads a stored template row into a validated record; throws when its definition is not valid. */
export function parseClubFormTemplate(row: {
  id: string;
  key: string;
  name: string;
  description: string;
  version: number;
  definition: unknown;
  sectionNotes: unknown;
  sensitiveFieldKeys: string[];
  birthDateFieldKeys: string[];
  staffOnlyFieldKeys: string[];
  hiddenFieldKeys?: string[];
  printLayout: string;
  rosterMapping?: unknown;
  fillMode?: string | null;
  enabled: boolean;
  customizedAt?: Date | null;
}): ClubFormTemplateRecord {
  const seed = clubFormTemplateSeeds.find((candidate) => candidate.key === row.key);
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    version: row.version,
    definition: registrationFormDefinitionSchema.parse(row.definition),
    sectionNotes: sectionNotesSchema.parse(row.sectionNotes ?? {}),
    // Whichever of the stored row and the code's seed says a key is sensitive wins, so a deploy that
    // has not been synced yet can only ever restrict more, never less.
    sensitiveFieldKeys: unionKeys(row.sensitiveFieldKeys, seed?.sensitiveFieldKeys),
    birthDateFieldKeys: unionKeys(row.birthDateFieldKeys, seed?.birthDateFieldKeys),
    staffOnlyFieldKeys: row.staffOnlyFieldKeys,
    hiddenFieldKeys: row.hiddenFieldKeys ?? [],
    printLayout: row.printLayout === "PASSENGER_LIST" ? "PASSENGER_LIST" : "STANDARD",
    // A stored mapping wins; until one is stored the code's pre-filled (off) mapping applies. One that does not
    // parse reads as none, so a damaged value can only turn the feature off.
    rosterMapping: parseRosterMapping(row.rosterMapping) ?? seed?.rosterMapping ?? null,
    enabled: row.enabled,
    fillMode: effectiveClubFormFillMode(row.fillMode, row.key),
    customized: Boolean(row.customizedAt),
  };
}

function withoutFields(definition: RegistrationFormDefinition, hidden: ReadonlySet<string>): RegistrationFormDefinition {
  if (hidden.size === 0) return definition;
  return {
    ...definition,
    sections: definition.sections
      .map((section) => ({ ...section, fields: section.fields.filter((field) => !hidden.has(field.key)) }))
      .filter((section) => section.fields.length > 0),
  };
}

/**
 * The definition a new fill-in shows (#712): fields the builder has hidden
 * from new versions are removed, and any section left empty with them.
 */
export function fillDefinition(template: Pick<ClubFormTemplateRecord, "definition" | "hiddenFieldKeys">): RegistrationFormDefinition {
  return withoutFields(template.definition, new Set(template.hiddenFieldKeys));
}

/**
 * The definition a private-link filler sees: staff-only (office-use) and
 * hidden fields removed, and any section left empty removed with them.
 */
export function definitionForLink(template: Pick<ClubFormTemplateRecord, "definition" | "staffOnlyFieldKeys"> & { hiddenFieldKeys?: string[] }): RegistrationFormDefinition {
  return withoutFields(template.definition, new Set([...template.staffOnlyFieldKeys, ...(template.hiddenFieldKeys ?? [])]));
}

/** Trims text, drops empty answers, and keeps only the value shapes the field types use. */
function cleanValue(field: RegistrationFormField, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (field.type === "ADDRESS") {
    if (!isPlainAddressObject(value)) return value;
    const address = sanitizeAddressInput(value);
    return Object.keys(address).length === 0 ? undefined : address;
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (typeof item === "string" ? item.trim() : item)).filter((item) => item !== "");
    return items.length === 0 ? undefined : items;
  }
  return value;
}

/**
 * Keeps only answers to fields that exist, are visible under the form's
 * "show only when" rules, and are not in `excludeKeys`. Anything else a
 * client sends is dropped, so a hidden or staff-only field can never be
 * written by hand-crafting a request.
 */
export function sanitizeClubFormAnswers(
  definition: RegistrationFormDefinition,
  raw: Record<string, unknown>,
  excludeKeys: readonly string[] = [],
): Record<string, unknown> {
  const excluded = new Set(excludeKeys);
  const cleaned: Record<string, unknown> = {};
  for (const field of allFields(definition)) {
    // A file question (#2361) has no answer: its files are kept apart, and nothing sent under its key is stored.
    if (excluded.has(field.key) || isUnansweredField(field)) continue;
    const value = cleanValue(field, raw[field.key]);
    if (value !== undefined) cleaned[field.key] = value;
  }
  // Second pass: visibility depends on the other answers, so it is judged on the cleaned set.
  const visible: Record<string, unknown> = {};
  for (const field of allFields(definition)) {
    if (!(field.key in cleaned)) continue;
    if (isFieldVisible(field, cleaned)) visible[field.key] = cleaned[field.key];
  }
  return normalizeTypedAnswers(definition, visible);
}

export type ClubFormIssue = { key: string; message: string };

/**
 * Validates answers with the registration-form validator, so the builder's
 * field types, choices, dates and required rules apply unchanged. Messages
 * name a field's label and never echo an answer. A draft skips "required".
 */
export function validateClubFormAnswers(
  definition: RegistrationFormDefinition,
  answers: Record<string, unknown>,
  options: { draft?: boolean; excludeKeys?: readonly string[]; previousAnswers?: Record<string, unknown> } = {},
): ClubFormIssue[] {
  const fieldKeys = allFields(definition).map((field) => field.key);
  const result = validateTestResponses(definition, answers, {}, undefined, {
    ignoreAvailability: true,
    ignoredFieldKeys: options.excludeKeys ?? [],
    optionalFieldKeys: options.draft ? fieldKeys : [],
    previousResponses: options.previousAnswers,
  });
  return result.issues.map((issue) => ({ key: issue.key, message: issue.message }));
}

/** Splits cleaned answers into the plain half and the sensitive half. */
export function splitAnswers(
  template: Pick<ClubFormTemplateRecord, "sensitiveFieldKeys">,
  answers: Record<string, unknown>,
) {
  const sensitiveKeys = new Set(template.sensitiveFieldKeys);
  const plain: Record<string, unknown> = {};
  const sensitive: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    (sensitiveKeys.has(key) ? sensitive : plain)[key] = value;
  }
  return { plain, sensitive };
}

/** A short text form of one answer, for lists, print pages and CSV. */
export function formatClubFormAnswer(field: RegistrationFormField, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (field.type === "CHECKBOX") return value === true ? "Yes" : "No";
  if (field.type === "ADDRESS") return formatAddressDisplay(value);
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

/** A person-ish label for a submission's list row when nobody typed one. */
const SUBJECT_KEYS = ["full_name", "child_name", "certified_name", "passenger_1_name", "contact_name"] as const;

export function deriveSubjectName(answers: Record<string, unknown>): string {
  for (const key of SUBJECT_KEYS) {
    const value = answers[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 120);
  }
  return "";
}

export function clampLinkDays(days: number | undefined) {
  if (days === undefined || !Number.isFinite(days)) return CLUB_FORM_LINK_DEFAULT_DAYS;
  return Math.min(CLUB_FORM_LINK_MAX_DAYS, Math.max(CLUB_FORM_LINK_MIN_DAYS, Math.trunc(days)));
}

export type ClubFormEmailDelivery = "QUEUED" | "SENT" | "DELIVERED" | "NOT_DELIVERED" | "UNKNOWN";

/**
 * What a director sees for the link's email: still going out, on its way,
 * delivered, or not delivered (out of retries, a bounce, a complaint or a
 * suppressed address). Not delivered means the link was withdrawn; send a new one.
 */
export function clubFormEmailDelivery(message: {
  status: string;
  providerDeliveryStatus: string | null;
}): ClubFormEmailDelivery {
  if (["FAILED", "SUPPRESSED", "CANCELLED"].includes(message.status)) return "NOT_DELIVERED";
  if (["BOUNCED", "FAILED", "COMPLAINED", "SUPPRESSED"].includes(message.providerDeliveryStatus ?? "")) return "NOT_DELIVERED";
  if (message.providerDeliveryStatus === "DELIVERED") return "DELIVERED";
  if (message.status === "SENT" || message.providerDeliveryStatus) return "SENT";
  if (message.status === "PENDING" || message.status === "PROCESSING") return "QUEUED";
  return "UNKNOWN";
}

export type ClubFormLinkState ="OPEN" | "USED" | "REVOKED" | "EXPIRED";

export function clubFormLinkState(link: { status: "OPEN" | "USED" | "REVOKED"; expiresAt: Date }, now: Date): ClubFormLinkState {
  if (link.status === "OPEN" && link.expiresAt <= now) return "EXPIRED";
  return link.status;
}

// ---------------------------------------------------------------------------
// Who may do what

/** Who is acting, for attribution and audit. Never both an account and a staff user. */
export type ClubFormActor =
  | { kind: "ATTENDEE"; accountId: string }
  | { kind: "STAFF_ACTING"; userId: string; actAsId: string; viaClubsAdministrator?: true; viaYouthAdministrator?: true; viaUnionAdministrator?: true };

/**
 * A resolved viewer. Built server-side from the session (see `access.ts`) and
 * passed to every repository function, which checks it again.
 *
 * - CLUB_LEADER: a director or deputy of `organizationId` (or a system
 *   administrator acting as that club's director). Fills in, sends links, and
 *   sees the club's files, including sensitive answers and birth dates.
 * - AREA_COORDINATOR: read-only over the clubs of their ministries (#843: the pages and the link route check the
 *   scope with `resolveAreaCoordinatorViewerForClub`); every sensitive answer is
 *   "Restricted".
 * - TLT_DIRECTOR (#1686): the conference TLT director, signed in with her own account. Reads the three TLT forms
 *   (`TLT_FORM_TEMPLATE_KEYS`) from every club, sensitive answers included, and nothing else; every view is audited.
 *   Built only by `currentTltFormsViewer` (never a staff act-as). Birth dates stay Restricted.
 * - STAFF: conference staff, which is only system administrators, Clubs
 *   Administrators and Event Admins of a current event (Caleb, 2026-09-29 and
 *   2026-10-26). Read-only. Who reads the sensitive answers (health, conduct,
 *   physician, emergency contacts) is `staffClubFormsAccess`'s `sensitiveAnswers`; only a system administrator or
 *   Clubs Administrator reads full birth dates (ADR 0005 Addendum A). Someone working as a Clubs Administrator only
 *   through the Union Admin role (#2365, `viaUnionAdministrator`) reads neither.
 */
export type ClubFormsViewer =
  | { kind: "CLUB_LEADER"; organizationId: string; actor: ClubFormActor }
  | { kind: "AREA_COORDINATOR"; actor: ClubFormActor }
  | { kind: "TLT_DIRECTOR"; accountId: string }
  | { kind: "STAFF"; userId: string; systemAdmin: boolean; clubsAdministrator: boolean; sensitiveAnswers: boolean; viaUnionAdministrator?: true };

/** The only forms the TLT director (#1686) may read: the TLT Application, the recommendations and TLT of the Year. */
export const TLT_FORM_TEMPLATE_KEYS = ["club_tlt_application", "tlt_program_recommendation", "club_tlt_of_the_year"] as const;
export type TltFormTemplateKey = typeof TLT_FORM_TEMPLATE_KEYS[number];

export function isTltFormTemplateKey(key: string | undefined | null): key is TltFormTemplateKey {
  return typeof key === "string" && (TLT_FORM_TEMPLATE_KEYS as readonly string[]).includes(key);
}

/**
 * A submission with no club (a "Not listed" open application, #1229) is conference staff's alone: `organizationId`
 * is null there, and neither a club leader nor an Area Coordinator may see it.
 */
/** A staff act-as as a club's director that rests only on the Union Admin role (#2365). */
export function actsThroughUnionRole(viewer: ClubFormsViewer) {
  return viewer.kind === "CLUB_LEADER" && viewer.actor.kind === "STAFF_ACTING" && viewer.actor.viaUnionAdministrator === true;
}

export const UNION_CANNOT_FILL_MESSAGE =
  "This form has private answers that the Union Admin role can't open. The club's director or deputy fills it in.";

/** A form an acting director can't fill in or edit, because they could not see its private answers. */
export function unionRoleCannotFill(viewer: ClubFormsViewer, sensitiveFieldKeys: readonly string[]) {
  return sensitiveFieldKeys.length > 0 && actsThroughUnionRole(viewer);
}

export function viewerCanSeeClub(viewer: ClubFormsViewer, organizationId: string | null) {
  // The TLT director also reads a TLT Application from a club that is "Not listed" (#1686); `visibleWhere` limits her to the three TLT forms.
  if (organizationId === null) return viewer.kind === "STAFF" || viewer.kind === "TLT_DIRECTOR";
  return viewer.kind !== "CLUB_LEADER" || viewer.organizationId === organizationId;
}

export function viewerCanWriteForClub(viewer: ClubFormsViewer, organizationId: string) {
  return viewer.kind === "CLUB_LEADER" && viewer.organizationId === organizationId;
}

/**
 * Who may send a private link for a club (#1221). A club's own director or deputy, or an Area Coordinator.
 * An Area Coordinator may send for the clubs of their ministries; the ministry check is made when the viewer is
 * resolved for a club (`resolveAreaCoordinatorViewerForClub`). "Active" (not
 * removed, not past an act-as end) is decided when the viewer is resolved (`resolveAreaCoordinatorViewer`).
 */
export function viewerCanSendLinkForClub(viewer: ClubFormsViewer, organizationId: string) {
  if (viewer.kind === "CLUB_LEADER") return viewer.organizationId === organizationId;
  return viewer.kind === "AREA_COORDINATOR";
}

/** Recorded on a link when it is created (`ClubFormLink.createdAs`); null on links made before #1221. */
export type ClubFormLinkCreatedAs = "CLUB_LEADER" | "AREA_COORDINATOR";

/** Only the club's own leaders see drafts; everyone else sees submitted forms. */
export function viewerSeesDrafts(viewer: ClubFormsViewer) {
  return viewer.kind === "CLUB_LEADER";
}

/** The club name shown for a submission: the club's own, or "Not listed: <typed name>" for an open application from an unlisted club (#1229). */
export function clubFormClubLabel(organizationName: string | null | undefined, unlistedClubName: string | null | undefined) {
  if (organizationName) return organizationName;
  const typed = (unlistedClubName ?? "").trim();
  return typed ? `Not listed: ${typed}` : "Not listed";
}

/**
 * Health, conduct, physician and emergency-contact answers (not birth dates). The TLT director (#1686) reads them on
 * the three TLT forms only: `templateKey` must be given for her and be one of them, so a call without it is "no".
 */
export function viewerCanRevealSensitive(viewer: ClubFormsViewer, organizationId: string | null, templateKey?: string) {
  if (viewer.kind === "TLT_DIRECTOR") return isTltFormTemplateKey(templateKey);
  if (viewer.kind === "CLUB_LEADER") return organizationId !== null && viewer.organizationId === organizationId && !actsThroughUnionRole(viewer);
  // Which staff read these is decided by `staffClubFormsAccess` (#1225, #2365).
  return viewer.kind === "STAFF" && viewer.sensitiveAnswers;
}

/** Full birth dates (ADR 0005 Addendum A): the club's own leaders, system administrators and Clubs Administrators. */
export function viewerCanRevealBirthDates(viewer: ClubFormsViewer, organizationId: string | null) {
  if (viewer.kind === "CLUB_LEADER") return organizationId !== null && viewer.organizationId === organizationId && !actsThroughUnionRole(viewer);
  return viewer.kind === "STAFF" && (viewer.systemAdmin || (viewer.clubsAdministrator && !viewer.viaUnionAdministrator));
}

/** The code seed's school type and church membership question keys for a template (#1668); none for any other form. */
export function schoolDetailFieldKeysFor(templateKey: string | undefined): readonly string[] {
  return clubFormTemplateSeeds.find((seed) => seed.key === templateKey)?.schoolDetailFieldKeys ?? [];
}

/**
 * School type and church membership answers (#1668, #1778): the club's own director or deputy, system administrators,
 * and, view only, Clubs Administrators and Area Coordinators (every club until #843 decides area assignment), matching
 * the roster (#1758). Not an Event Admin, another club's leader, or a Clubs Administrator acting as the club's director
 * (that mode can edit, and this decision is view only).
 */
export function viewerCanSeeSchoolDetails(viewer: ClubFormsViewer, organizationId: string | null) {
  if (viewer.kind === "CLUB_LEADER") {
    const viaClubsAdministrator = viewer.actor.kind === "STAFF_ACTING" && viewer.actor.viaClubsAdministrator === true;
    return organizationId !== null && viewer.organizationId === organizationId && !viaClubsAdministrator;
  }
  // Never for a "Not listed" submission (no club, #1229), which is conference staff's alone.
  if (viewer.kind === "AREA_COORDINATOR") return organizationId !== null;
  // The TLT director has Event Admin level here: school type and church membership are not hers (#1686).
  if (viewer.kind === "TLT_DIRECTOR") return false;
  return viewer.systemAdmin || viewer.clubsAdministrator;
}

/**
 * The keys a viewer may not read, shown as "Restricted": every one, answered or not, so a blank tells nothing. The
 * sensitive and birth-date keys follow their own rules; the school detail keys (#1668) follow `viewerCanSeeSchoolDetails`.
 */
export function restrictedFieldKeys(
  viewer: ClubFormsViewer,
  organizationId: string | null,
  template: Pick<ClubFormTemplateRecord, "sensitiveFieldKeys" | "birthDateFieldKeys" | "key">,
) {
  const birth = new Set(template.birthDateFieldKeys);
  const sensitive = viewerCanRevealSensitive(viewer, organizationId, template.key);
  const birthDates = viewerCanRevealBirthDates(viewer, organizationId);
  const restricted = template.sensitiveFieldKeys.filter((key) => (birth.has(key) ? !birthDates : !sensitive));
  if (viewerCanSeeSchoolDetails(viewer, organizationId)) return restricted;
  return [...restricted, ...schoolDetailFieldKeysFor(template.key).filter((key) => !restricted.includes(key))];
}

/** Only club directors and deputies use club forms; registrars and reporters do not. */
export function isClubFormsRole(role: string) {
  return role === "DIRECTOR" || role === "DEPUTY";
}

/** Audit fields that say who viewed, never what they saw. */
export function viewerAuditFields(viewer: ClubFormsViewer): {
  actorUserId?: string;
  metadata: { viewerKind: ClubFormsViewer["kind"]; actorAttendeeAccountId?: string; actAsId?: string; actorRole?: ActAsActorRole };
} {
  if (viewer.kind === "STAFF") return { actorUserId: viewer.userId, metadata: { viewerKind: viewer.kind } };
  if (viewer.kind === "TLT_DIRECTOR") return { metadata: { viewerKind: viewer.kind, actorAttendeeAccountId: viewer.accountId } };
  const { actor } = viewer;
  return actor.kind === "ATTENDEE"
    ? { metadata: { viewerKind: viewer.kind, actorAttendeeAccountId: actor.accountId } }
    : { actorUserId: actor.userId, metadata: { viewerKind: viewer.kind, actAsId: actor.actAsId, ...actAsActorRoleFields(actor) } };
}

function unionKeys(stored: readonly string[], seed: readonly string[] = []) {
  return [...new Set([...stored, ...seed])];
}

/**
 * Whether a club may delete a filled form directly: not an open application, not a TLT form (the conference keeps those),
 * and not one holding sensitive (health) answers, which can only be deleted by a request with a reason (Caleb, Dec 8).
 */
export function clubMayDeleteSubmission(row: { enteredVia: string; templateKey: string; hasSensitiveAnswers?: boolean }) {
  return row.enteredVia !== "OPEN_APPLICATION" && !isTltFormTemplateKey(row.templateKey) && !row.hasSensitiveAnswers;
}

/** Length limits for the reason a director gives when asking to delete a form with private answers. */
export const DELETION_REASON_MIN = 10;
export const DELETION_REASON_MAX = 500;
