import "server-only";

import type { ClubRosterBaptized, ClubRosterChurchMember, ClubRosterSchoolGrade, ClubRosterSchoolType, Prisma } from "@prisma/client";
import { syncYouthAccountBirthDate } from "@/modules/youth-accounts/birth-date-sync";
import { getPrisma } from "@/lib/prisma";
import { isLockTimeoutError } from "@/lib/prisma-errors";
import { removeRosterMemberPhotoQuietly } from "@/modules/profile-photos/member-photos";
import { canRosterMemberHavePhoto } from "@/modules/profile-photos/member-photo-domain";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { personIsMarkedNonDriver, rosterMemberIdsMarkedNonDriver } from "@/modules/background-checks/repository";
import { lockClubOrders } from "@/modules/club-orders/repository";
import { BIRTH_DATE_LOCKED_ACTION_MESSAGE, openBirthDateOrLocked, openBirthDateOrNull, sealBirthDate } from "@/modules/club-rosters/birth-dates";
import type { ClubDirectContact } from "@/modules/club-rosters/domain";
import { ageOn, birthDateProblem, calendarDateOf, canBeApprovedDriver, clubYearFor, defaultRosterRole, guardianEditableYears, isDefaultYouthRole, rosterClassProblem, rosterIsTltFor } from "@/modules/club-rosters/domain";
import { contactProblem, guardianSetEmailProblem, guardianSetPhoneProblem } from "@/modules/club-rosters/guardians-domain";
import { deleteGuardiansForMember, deleteMemberContact, deleteParentsForMember, replaceGuardians, replaceMemberContact, replaceParents } from "@/modules/club-rosters/guardians-repository";
import type { RosterMemberInput, RosterMemberUpdate } from "@/modules/club-rosters/schemas";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { consumesClassSeat } from "@/modules/honors/enrollment-domain";
import { upcomingEventWithClassPlaces } from "@/modules/honors/seat-type-change";
import { rosterRowHolds, rosterRowScope } from "@/modules/legal-holds/held-records";
import { lockRetentionHoldsForRosterRemoval, RETENTION_HOLD_ROSTER_MESSAGE } from "@/modules/legal-holds/removal-guard";
import { formatPersonName } from "@/lib/person-name";

/**
 * Club roster storage (#356). Birth dates are sealed on write and opened only
 * to compute ages or for an audited reveal. Audit entries name the club and the
 * roster row, never a person's name or birth date.
 */

export type RosterErrorCode =
  | "MEMBER_NOT_FOUND"
  | "DUPLICATE_MEMBER"
  | "BIRTH_DATE_INVALID"
  | "CLASS_NOT_ALLOWED"
  | "CLASS_PLACES_HELD"
  | "MEMBER_REMOVED"
  | "GENDER_REQUIRED"
  | "GUARDIANS_PRIOR_YEAR"
  | "ROSTER_YEAR_READ_ONLY"
  | "GUARDIAN_PHONE_INVALID"
  | "GUARDIAN_EMAIL_INVALID"
  | "PARENT_PHONE_INVALID"
  | "PARENT_EMAIL_INVALID"
  | "CONTACT_EMAIL_INVALID"
  | "CONTACT_PHONE_INVALID"
  | "CONTACT_STATE_INVALID"
  | "CONTACT_POSTAL_CODE_INVALID"
  | "CARRY_FORWARD_DONE"
  | "CARRY_FORWARD_BUSY"
  | "NOT_AN_ADULT"
  | "MARKED_NON_DRIVER"
  | "MEMBER_NOT_ACTIVE"
  | "DATA_KEY_UNAVAILABLE"
  | "MEMBER_CHANGED"
  | "MEMBER_CANNOT_BE_REMOVED"
  | "PERSON_ANONYMIZED"
  | "ROSTER_BUSY";

const ROSTER_KEPT_DIRECTOR_MESSAGE =
  "The conference office needs to keep this record, so this person can't be removed from the roster right now. Please contact the conference office.";

export const PERSON_ANONYMIZED_NAME_MESSAGE = "This person's record has been anonymized, so a name can't be added to it again.";

export class RosterOperationError extends Error {
  constructor(public readonly code: RosterErrorCode, message: string) {
    super(message);
    this.name = "RosterOperationError";
  }
}

/**
 * Who did it, for attribution and audit. `userId` covers both the direct
 * staff "Open club" view (#386, no `actAsId`) and a staff "act as" director
 * (#442, with `actAsId` from the act-as record) — never an attendee account
 * credited for a staff action.
 */
type Actor = { accountId: string } | { userId: string; actAsId?: string };

const memberSelect = {
  id: true,
  organizationId: true,
  clubYear: true,
  personId: true,
  attendeeType: true,
  role: true,
  classLevel: true,
  isTlt: true,
  schoolGrade: true,
  schoolType: true,
  churchMember: true,
  baptized: true,
  approvedDriverAt: true,
  unitId: true,
  reportedAge: true,
  gender: true,
  sealedBirthDate: true,
  status: true,
  source: true,
  sourceRegistrationId: true,
  updatedAt: true,
  person: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ClubRosterMemberSelect;

type StoredMember = Prisma.ClubRosterMemberGetPayload<{ select: typeof memberSelect }>;

/** Whole years on a date from the sealed birth date, opened here and never returned; null without one (also used by the TLT directory, #1686). */
export function ageFrom(member: Pick<StoredMember, "sealedBirthDate">, onDate: string) {
  // A locked birth date (the personal-data key is unavailable) counts as unknown (#1652).
  const birthDate = openBirthDateOrNull(member.sealedBirthDate);
  return birthDate ? ageOn(birthDate, onDate) : null;
}

/** `includeSchoolDetails` (#1668, #1758): school type and church membership go only to the club's leaders, system administrators, Clubs Administrators and Area Coordinators (the last two view only), never event managers. Left out, the keys are absent, not null. */
function serializeMember(member: StoredMember, today: string, includeSchoolDetails = false, includeUnit = false, nonDriver = false) {
  return {
    id: member.id,
    /** Links a row to the member's class history (#791). */
    personId: member.personId,
    firstName: member.person?.firstName ?? "",
    lastName: member.person?.lastName ?? "",
    attendeeType: member.attendeeType,
    role: member.role,
    classLevel: member.classLevel,
    /** Teen Leadership Training (#1851): youth only. */
    isTlt: member.isTlt,
    /** School grade (#1664): shown wherever the class level is. */
    schoolGrade: member.schoolGrade,
    ...(includeSchoolDetails ? { schoolType: member.schoolType, churchMember: member.churchMember } : {}),
    /** Baptized (#1852): any member type, and shown to every viewer of the roster. */
    baptized: member.baptized,
    /** Approved-driver mark (#1695): the calendar day (Chicago) it was set, or null. Adults and staff only; shown to everyone who sees the roster, except that a person the Sterling list marks Non-Driver shows no mark to any viewer (only directors learn why). */
    approvedDriverOn: member.approvedDriverAt && !nonDriver ? calendarDateInEventTimeZone(member.approvedDriverAt, "America/Chicago") : null,
    /** The member's unit (#1690): present only when the caller asked for it (the club has units on); the key is absent otherwise. */
    ...(includeUnit ? { unitId: member.unitId ?? null } : {}),
    gender: member.gender,
    status: member.status,
    source: member.source,
    age: ageFrom(member, today),
    /** Imported without a birth date (#376): the form's age, until a birth date is added. */
    reportedAge: member.sealedBirthDate ? null : member.reportedAge,
    birthDateNeeded: !member.sealedBirthDate,
    updatedAt: member.updatedAt.toISOString(),
  };
}

/** `personId` is optional so records built without it (fixtures, older callers) still fit; the class history link needs it. */
export type RosterMemberRecord = Omit<ReturnType<typeof serializeMember>, "personId" | "isTlt" | "schoolGrade" | "schoolType" | "churchMember" | "baptized" | "unitId" | "approvedDriverOn"> & {
  /** Optional on the type so older fixtures still fit (#1695); `listRoster` always sets it. */
  approvedDriverOn?: string | null;
  /** Present only where the caller asked for units (#1690). */
  unitId?: string | null;
  personId?: string | null;
  /** Optional on the type so older fixtures still fit (#1851); `listRoster` always sets it. */
  isTlt?: boolean;
  /** Optional on the type so older fixtures still fit; `listRoster` always sets it. */
  schoolGrade?: ClubRosterSchoolGrade | null;
  /** Present only for a viewer allowed to see it (#1668). */
  schoolType?: ClubRosterSchoolType | null;
  churchMember?: ClubRosterChurchMember | null;
  /** Optional on the type so older fixtures still fit; `listRoster` always sets it. */
  baptized?: ClubRosterBaptized | null;
};

function audit(
  tx: Prisma.TransactionClient,
  actor: Actor,
  action: string,
  organizationId: string,
  entityId: string,
  summary: string,
  metadata: Record<string, Prisma.InputJsonValue> = {},
) {
  return writeAuditLog({
    ...("userId" in actor ? { actorUserId: actor.userId } : {}),
    action,
    entityType: "ClubRosterMember",
    entityId,
    summary,
    metadata: {
      organizationId,
      ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }),
      ...metadata,
    },
  }, tx);
}

function nameKey(firstName: string, lastName: string) {
  return formatPersonName({ firstName, lastName }).replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/** Everyone on the club's roster for the year except removed rows, sorted by name. */
export async function listRoster(organizationId: string, clubYear: string, now = new Date(), options: { includeSchoolDetails?: boolean; includeUnits?: boolean } = {}) {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: { not: "REMOVED" } },
    select: memberSelect,
  });
  const today = calendarDateOf(now);
  // A mark on someone the Sterling list now marks Non-Driver is hidden from every viewer, the reason never sent.
  const nonDrivers = await rosterMemberIdsMarkedNonDriver(organizationId, members.filter((member) => member.approvedDriverAt), now);
  return members
    .map((member) => serializeMember(member, today, options.includeSchoolDetails === true, options.includeUnits === true, nonDrivers.has(member.id)))
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.id.localeCompare(b.id));
}

/** Ages on a given date (e.g. an event's start) for the roster, computed on the server. */
export async function rosterAgesOn(organizationId: string, clubYear: string, onDate: string) {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: "ACTIVE" },
    select: memberSelect,
  });
  return new Map(members.map((member) => [member.id, ageFrom(member, onDate)]));
}

async function findMember(tx: Prisma.TransactionClient, organizationId: string, memberId: string) {
  const member = await tx.clubRosterMember.findFirst({
    where: { id: memberId, organizationId },
    select: memberSelect,
  });
  if (!member) throw new RosterOperationError("MEMBER_NOT_FOUND", "That person isn't on this roster.");
  if (member.status === "REMOVED") {
    throw new RosterOperationError("MEMBER_REMOVED", "That person was removed from the roster.");
  }
  return member;
}

function assertBirthDate(birthDate: string, now: Date) {
  const problem = birthDateProblem(birthDate, calendarDateOf(now));
  if (problem) throw new RosterOperationError("BIRTH_DATE_INVALID", problem);
}

/** Everyone on the club's roster for the year (not removed) with this name and birth date, except `exceptMemberId`. */
async function findDuplicateMembers(
  tx: Prisma.TransactionClient,
  organizationId: string,
  clubYear: string,
  firstName: string,
  lastName: string,
  birthDate: string,
  exceptMemberId?: string,
) {
  const key = nameKey(firstName, lastName);
  const others = await tx.clubRosterMember.findMany({
    where: { organizationId, clubYear, status: { not: "REMOVED" }, id: exceptMemberId ? { not: exceptMemberId } : undefined },
    select: memberSelect,
  });
  return others.filter((member) => {
    if (!member.person || nameKey(member.person.firstName, member.person.lastName) !== key || !member.sealedBirthDate) return false;
    const opened = openBirthDateOrLocked(member.sealedBirthDate);
    // The comparison needs the birth date: refuse rather than let a duplicate through unchecked.
    if (opened.locked) throw new RosterOperationError("DATA_KEY_UNAVAILABLE", BIRTH_DATE_LOCKED_ACTION_MESSAGE);
    return opened.birthDate === birthDate;
  });
}

async function assertNotDuplicate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  clubYear: string,
  firstName: string,
  lastName: string,
  birthDate: string,
  exceptMemberId?: string,
) {
  const duplicates = await findDuplicateMembers(tx, organizationId, clubYear, firstName, lastName, birthDate, exceptMemberId);
  if (duplicates.length > 0) {
    throw new RosterOperationError(
      "DUPLICATE_MEMBER",
      "Someone with this name and birth date is already on the roster. Edit or reactivate them instead.",
    );
  }
}

/**
 * Who is already on the club's roster for the year with this name and birth
 * date (#721), for the "Add to roster" review screen to offer "Link to
 * existing member". Names and ids only; the birth date is opened here to
 * compare and never returned.
 */
export async function listRosterDuplicates(organizationId: string, clubYear: string, firstName: string, lastName: string, birthDate: string) {
  if (!firstName.trim() || !birthDate) return [];
  const matches = await findDuplicateMembers(getPrisma(), organizationId, clubYear, firstName, lastName, birthDate);
  return matches
    .map((member) => ({
      id: member.id,
      firstName: member.person?.firstName ?? "",
      lastName: member.person?.lastName ?? "",
      attendeeType: member.attendeeType,
      status: member.status,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Roster people a parent's sign-up may be about (#485): the same name, whatever the birth date. `exact` marks a birth
 * date match, the roster's own duplicate rule. A date that is locked counts as no match.
 */
export async function findRosterNameMatches(organizationId: string, clubYear: string, firstName: string, lastName: string, birthDate: string) {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: { not: "REMOVED" } },
    select: memberSelect,
  });
  return matchRosterNames(members, firstName, lastName, birthDate);
}

/** The same matching over rows a caller has already read, so a list of sign-ups reads the roster once. */
export function matchRosterNames(
  members: ReadonlyArray<{ id: string; sealedBirthDate: string | null; person: { firstName: string; lastName: string } | null }>,
  firstName: string,
  lastName: string,
  birthDate: string,
) {
  const key = nameKey(firstName, lastName);
  return members
    .filter((member) => member.person && nameKey(member.person.firstName, member.person.lastName) === key)
    .map((member) => ({ id: member.id, exact: member.sealedBirthDate ? openBirthDateOrNull(member.sealedBirthDate) === birthDate : false }));
}

export type RosterAddOptions = {
  /** "YMMS": brought over from YMMS (#842); kept apart from "IMPORT", which "move import to another year" moves. */
  source?: "DIRECTOR" | "REGISTRATION" | "YMMS";
  sourceRegistrationId?: string | null;
  now?: Date;
  /** The family's answer to the youth director contact box on the form (#1685), youth only. Recorded with who added them and when. */
  directContact?: ClubDirectContact | null;
};

/**
 * `addRosterMember` inside a transaction the caller already holds (#721), so
 * "Add to roster" can record the form's outcome in the same transaction: a
 * failure to record rolls the new member back.
 */
export async function addRosterMemberInTransaction(
  tx: Prisma.TransactionClient,
  organizationId: string,
  clubYear: string,
  input: RosterMemberInput,
  actor: Actor,
  options: RosterAddOptions = {},
) {
  assertBirthDate(input.birthDate, options.now ?? new Date());
  await assertNotDuplicate(tx, organizationId, clubYear, input.firstName, input.lastName, input.birthDate);
  // The class list follows the club's kind (#841), and the schema fills a blank youth role with the Pathfinder
  // default, which an Adventurer club's replaces with "Adventurer" (#1517).
  const defaultedRole = input.attendeeType === "YOUTH" && input.role === defaultRosterRole("YOUTH");
  const clubKind = defaultedRole || input.classLevel || input.isTlt
    ? (await tx.organization.findUnique({ where: { id: organizationId }, select: { clubKind: true } }))?.clubKind
    : undefined;
  const classProblem = rosterClassProblem(clubKind, input);
  if (classProblem) throw new RosterOperationError("CLASS_NOT_ALLOWED", classProblem);
  const person = await tx.person.create({
    data: { firstName: input.firstName, lastName: input.lastName },
    select: { id: true },
  });
  const member = await tx.clubRosterMember.create({
    data: {
      organizationId,
      clubYear,
      personId: person.id,
      attendeeType: input.attendeeType,
      role: defaultedRole ? defaultRosterRole("YOUTH", clubKind) : input.role,
      classLevel: input.classLevel,
      // The TLT flag (#1851) is a youth member's own.
      isTlt: rosterIsTltFor(input.attendeeType, input.isTlt),
      // Grade, school type and church membership (#1664, #1668) belong to a youth member only.
      ...(input.attendeeType === "YOUTH"
        ? { schoolGrade: input.schoolGrade ?? null, schoolType: input.schoolType ?? null, churchMember: input.churchMember ?? null }
        : {}),
      // Baptized (#1852) is asked of every member type.
      baptized: input.baptized ?? null,
      // The family's youth director contact answer (#1685) comes from the form, never from the review screen's fields.
      ...(input.attendeeType === "YOUTH" && options.directContact
        ? {
          directContact: options.directContact,
          directContactChangedAt: options.now ?? new Date(),
          ...("accountId" in actor ? { directContactChangedByAccountId: actor.accountId } : { directContactChangedByUserId: actor.userId }),
        }
        : {}),
      gender: input.gender,
      sealedBirthDate: sealBirthDate(input.birthDate),
      source: options.source ?? "DIRECTOR",
      sourceRegistrationId: options.sourceRegistrationId ?? null,
      ...("accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId }),
    },
    select: { id: true },
  });
  // Guardian contacts (#510): the route has already refused anyone but a club leader.
  const guardianCounts = input.guardians ? await replaceGuardians(tx, member.id, input.guardians) : null;
  // Parent or guardian contacts (#2058): the same rule, a separate set.
  const parentCounts = input.parents ? await replaceParents(tx, member.id, input.parents) : null;
  // The member's own contact details (#2060): the same rule, a separate record.
  const contactCounts = input.contact ? await replaceMemberContact(tx, member.id, input.contact) : null;
  await audit(tx, actor, "CLUB_ROSTER_MEMBER_ADDED", organizationId, member.id, "Added a person to a club roster.", {
    clubYear,
    attendeeType: input.attendeeType,
    source: options.source ?? "DIRECTOR",
    // The state only, never a name.
    ...(input.attendeeType === "YOUTH" && options.directContact ? { directContact: options.directContact } : {}),
    // Counts only, never a guardian's name, email or phone.
    ...(guardianCounts ? { guardiansStored: guardianCounts.stored } : {}),
    ...(parentCounts ? { parentsStored: parentCounts.stored } : {}),
    ...(contactCounts ? { contactStored: contactCounts.stored } : {}),
  });
  return { memberId: member.id, personId: person.id };
}

export async function addRosterMember(
  organizationId: string,
  clubYear: string,
  input: RosterMemberInput,
  actor: Actor,
  options: RosterAddOptions = {},
) {
  // A bad birth date is refused before a transaction opens.
  assertBirthDate(input.birthDate, options.now ?? new Date());
  return getPrisma().$transaction((tx) => addRosterMemberInTransaction(tx, organizationId, clubYear, input, actor, options));
}

export async function updateRosterMember(
  organizationId: string,
  memberId: string,
  input: RosterMemberUpdate,
  actor: Actor,
  now = new Date(),
  options: { requireGender?: boolean; onlyFillBlanks?: boolean } = {},
) {
  if (input.birthDate !== undefined) assertBirthDate(input.birthDate, now);
  // Set inside the transaction when the edit leaves the person as something other than an adult (#1640).
  let photoNoLongerAllowed = false;
  const result = await getPrisma().$transaction(async (tx) => {
    // An import fills blanks only (#842): hold the row, so what is read here is what is written over.
    if (options.onlyFillBlanks) await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ${memberId} FOR UPDATE`;
    // A type change can start or stop class seat use: hold the row, so a registration being brought back reads the type
    // before or after the change, never during it. The person row comes first, the order a removal takes them.
    else if (input.attendeeType !== undefined) {
      await tx.$queryRaw`SELECT p."id" FROM "Person" p JOIN "ClubRosterMember" m ON m."personId" = p."id" WHERE m."id" = ${memberId} FOR NO KEY UPDATE OF p`;
      await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ${memberId} FOR NO KEY UPDATE`;
    }
    const member = await findMember(tx, organizationId, memberId);
    if (options.onlyFillBlanks && (
      (input.birthDate !== undefined && member.sealedBirthDate !== null)
      || (input.gender !== undefined && member.gender !== null)
      || (input.classLevel !== undefined && member.classLevel !== null)
    )) {
      throw new RosterOperationError("MEMBER_CHANGED", "Someone filled this in while the import ran, so it was left as it is.");
    }
    // Emergency contacts can be changed on the current club year's row and on
    // next year's (#959: a director fixes a carried-forward contact in August,
    // not in September). A past year is history: a crafted request against
    // it, or against a year further out, is refused.
    if ((input.guardians !== undefined || input.parents !== undefined || input.contact !== undefined) && !guardianEditableYears(now).includes(member.clubYear)) {
      throw new RosterOperationError("GUARDIANS_PRIOR_YEAR", "Emergency contacts, parents or guardians and contact details can only be changed on the current or next club year's roster.");
    }
    // Only the current club year's row can change anything but its emergency
    // contacts: next year's details stay read-only until the year starts, and a
    // past year is history. A crafted request mixing `guardians` with other
    // fields, or sending status or details alone, is refused whole.
    if (member.clubYear !== clubYearFor(now) && Object.keys(input).some((field) => field !== "guardians" && field !== "parents" && field !== "contact")) {
      throw new RosterOperationError("ROSTER_YEAR_READ_ONLY", "Only emergency contacts, parents or guardians and contact details can be changed outside the current club year's roster.");
    }
    // Nothing to change (an older client sending only `willingToDrive`, which
    // the schema strips, or an empty edit): no write, no audit entry.
    if (Object.keys(input).length === 0) return { personId: member.personId };
    // A details edit from the roster form (#424) must leave the person with a
    // gender, sent or already on file. Marking someone active or inactive
    // doesn't touch their details, so it stays exempt.
    // Nor does an emergency-contact-only edit (#959), such as one on next year's row.
    const editsDetails = Object.keys(input).some((field) => field !== "status" && field !== "guardians" && field !== "parents" && field !== "contact");
    if (options.requireGender && editsDetails && (input.gender === undefined ? member.gender : input.gender) === null) {
      throw new RosterOperationError("GENDER_REQUIRED", "Choose Male or Female.");
    }
    // A blank role defaults by the type the person ends up with (#424): youth
    // become "Pathfinder", staff and adults stay blank. A typed role is kept.
    const finalType = input.attendeeType ?? member.attendeeType;
    // Classes already chosen count seats by the person's type, so a change that starts or stops seat use waits for them to be removed.
    if (consumesClassSeat(finalType) !== consumesClassSeat(member.attendeeType)) {
      const eventName = await upcomingEventWithClassPlaces(tx, organizationId, memberId, now);
      if (eventName) {
        const name = formatPersonName({ firstName: member.person?.firstName ?? "", lastName: member.person?.lastName ?? "" }) || "This person";
        throw new RosterOperationError("CLASS_PLACES_HELD", `${name} has classes or waitlist places for ${eventName}. Remove those first, then change their type. If class choices have closed, ask a system administrator to remove them.`);
      }
    }
    // A photo is for adults only (#1640): a type that is no longer adult, or a birth date under 18, deletes it after the edit commits.
    const newAge = input.birthDate === undefined ? null : ageOn(input.birthDate, calendarDateOf(now));
    photoNoLongerAllowed = !canRosterMemberHavePhoto({ attendeeType: finalType, reportedAge: input.birthDate === undefined ? member.reportedAge : newAge });
    const classChosen = (input.classLevel != null && input.classLevel !== member.classLevel) || (input.isTlt === true && !member.isTlt);
    const clubKind = input.role !== undefined || input.attendeeType !== undefined || classChosen
      ? (await tx.organization.findUnique({ where: { id: organizationId }, select: { clubKind: true } }))?.clubKind
      : undefined;
    if (classChosen) {
      const classProblem = rosterClassProblem(clubKind, { attendeeType: finalType, classLevel: input.classLevel, isTlt: input.isTlt }, member);
      if (classProblem) throw new RosterOperationError("CLASS_NOT_ALLOWED", classProblem);
    }
    let role = input.role === undefined
      ? undefined
      : input.role.trim() || defaultRosterRole(finalType, clubKind);
    // Changing type carries the old type's default role along ("Pathfinder"
    // for a youth moved to staff). Re-default it, but never a typed role.
    const typeChanged = input.attendeeType !== undefined && input.attendeeType !== member.attendeeType;
    const effectiveRole = role ?? member.role ?? "";
    if (typeChanged && member.attendeeType === "YOUTH" && isDefaultYouthRole(effectiveRole)) {
      role = defaultRosterRole(finalType, clubKind);
    }
    const firstName = input.firstName ?? member.person?.firstName ?? "";
    const lastName = input.lastName ?? member.person?.lastName ?? "";
    if (input.firstName !== undefined || input.lastName !== undefined || input.birthDate !== undefined) {
      // The stored birth date is opened only when the duplicate check needs it; a save that changes neither the
      // name nor the date never touches it, so it keeps working while the personal-data key is unavailable.
      let birthDate = input.birthDate ?? "";
      if (input.birthDate === undefined && member.sealedBirthDate) {
        const opened = openBirthDateOrLocked(member.sealedBirthDate);
        if (opened.locked) throw new RosterOperationError("DATA_KEY_UNAVAILABLE", BIRTH_DATE_LOCKED_ACTION_MESSAGE);
        birthDate = opened.birthDate;
      }
      await assertNotDuplicate(tx, organizationId, member.clubYear, firstName, lastName, birthDate, memberId);
    }
    if ((input.firstName !== undefined || input.lastName !== undefined) && member.personId) {
      if (firstName !== member.person?.firstName || lastName !== member.person?.lastName) {
        const stored = await tx.person.findUnique({ where: { id: member.personId }, select: { anonymizedAt: true } });
        if (stored?.anonymizedAt) throw new RosterOperationError("PERSON_ANONYMIZED", PERSON_ANONYMIZED_NAME_MESSAGE);
      }
      await tx.person.update({ where: { id: member.personId }, data: { firstName, lastName } });
    }
    // Grade, school type and church membership (#1664, #1668) are a youth's own: a member who is not (or is
    // no longer) youth keeps none of them, so moving someone to staff clears what the roster held.
    const schoolInput = { schoolGrade: input.schoolGrade, schoolType: input.schoolType, churchMember: input.churchMember };
    const schoolChanges: Prisma.ClubRosterMemberUncheckedUpdateInput = finalType === "YOUTH"
      ? Object.fromEntries(Object.entries(schoolInput).filter(([, value]) => value !== undefined))
      : typeChanged || Object.values(schoolInput).some((value) => value !== undefined)
        ? { schoolGrade: null, schoolType: null, churchMember: null }
        : {};
    // The TLT flag (#1851) is youth only: moving someone off Youth (or sending it for a non-youth) clears it.
    const tltChanges: Prisma.ClubRosterMemberUncheckedUpdateInput = finalType === "YOUTH"
      ? (input.isTlt === undefined ? {} : { isTlt: input.isTlt })
      : typeChanged || input.isTlt !== undefined ? { isTlt: false } : {};
    // The youth director contact answer (#1685) is a youth's own too: moving someone off Youth clears it and who and when.
    const contactChanges: Prisma.ClubRosterMemberUncheckedUpdateInput = finalType !== "YOUTH" && typeChanged
      ? { directContact: null, directContactChangedAt: null, directContactChangedByAccountId: null, directContactChangedByUserId: null }
      : {};
    // The approved-driver mark (#1695) belongs to adults and staff: moving someone to youth or underage clears it.
    const driverChanges: Prisma.ClubRosterMemberUncheckedUpdateInput = typeChanged && !canBeApprovedDriver(finalType) ? { approvedDriverAt: null } : {};
    await tx.clubRosterMember.update({
      where: { id: memberId },
      data: {
        ...driverChanges,
        ...(input.attendeeType === undefined ? {} : { attendeeType: input.attendeeType }),
        ...(role === undefined ? {} : { role }),
        ...(input.classLevel === undefined ? {} : { classLevel: input.classLevel }),
        ...tltChanges,
        ...contactChanges,
        ...schoolChanges,
        ...(input.baptized === undefined ? {} : { baptized: input.baptized }),
        ...(input.gender === undefined ? {} : { gender: input.gender }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.birthDate === undefined ? {} : { sealedBirthDate: sealBirthDate(input.birthDate), reportedAge: null }),
      },
    });
    if (input.birthDate && member.personId) {
      await syncYouthAccountBirthDate(tx, { personId: member.personId, birthDate: input.birthDate, organizationId, actor });
    }
    if (input.guardians) {
      // An old saved phone left alone passes; a changed one must be valid (#855). Stored rows are this member's only.
      const storedGuardians = await tx.clubRosterGuardian.findMany({ where: { rosterMemberId: memberId }, select: { position: true, phone: true, email: true } });
      const emailProblem = guardianSetEmailProblem(input.guardians, storedGuardians);
      if (emailProblem) throw new RosterOperationError("GUARDIAN_EMAIL_INVALID", emailProblem);
      const phoneProblem = guardianSetPhoneProblem(input.guardians, storedGuardians);
      if (phoneProblem) throw new RosterOperationError("GUARDIAN_PHONE_INVALID", phoneProblem);
    }
    const guardianCounts = input.guardians ? await replaceGuardians(tx, memberId, input.guardians) : null;
    if (input.parents) {
      // The same checks for the parent or guardian set (#2058), slot by slot against what is stored.
      const storedParents = await tx.clubRosterParent.findMany({ where: { rosterMemberId: memberId }, select: { position: true, phone: true, email: true } });
      const parentEmailProblem = guardianSetEmailProblem(input.parents, storedParents);
      if (parentEmailProblem) throw new RosterOperationError("PARENT_EMAIL_INVALID", parentEmailProblem);
      const parentPhoneProblem = guardianSetPhoneProblem(input.parents, storedParents);
      if (parentPhoneProblem) throw new RosterOperationError("PARENT_PHONE_INVALID", parentPhoneProblem);
    }
    const parentCounts = input.parents ? await replaceParents(tx, memberId, input.parents) : null;
    if (input.contact) {
      // The member's own contact details (#2060): the same checks, against the stored email and phone.
      const storedContact = await tx.clubRosterMemberContact.findUnique({ where: { rosterMemberId: memberId }, select: { email: true, phone: true } });
      const problem = contactProblem(input.contact, storedContact);
      if (problem) throw new RosterOperationError(problem.code, problem.message);
    }
    const contactCounts = input.contact ? await replaceMemberContact(tx, memberId, input.contact) : null;
    const action = input.status === "INACTIVE" && member.status !== "INACTIVE"
      ? "CLUB_ROSTER_MEMBER_DEACTIVATED"
      : input.status === "ACTIVE" && member.status !== "ACTIVE"
        ? "CLUB_ROSTER_MEMBER_REACTIVATED"
        : "CLUB_ROSTER_MEMBER_UPDATED";
    await audit(tx, actor, action, organizationId, memberId, "Updated a person on a club roster.", {
      // Field names and counts only: a guardian's values never reach the audit log.
      fields: Object.keys(input),
      ...(guardianCounts ? { guardiansStored: guardianCounts.stored, guardiansCleared: guardianCounts.cleared } : {}),
      ...(parentCounts ? { parentsStored: parentCounts.stored, parentsCleared: parentCounts.cleared } : {}),
      ...(contactCounts ? { contactStored: contactCounts.stored, contactCleared: contactCounts.cleared } : {}),
    });
    return { personId: member.personId };
  });
  if (photoNoLongerAllowed) await removeRosterMemberPhotoQuietly(memberId, "no longer an adult row");
  return result;
}

/** Deletes one roster row's guardian, parent and member contact details. Counts only. */
export async function eraseRosterContacts(tx: Prisma.TransactionClient, memberId: string) {
  // Guardian contacts are kept only while the member is on the roster (#510).
  const guardiansErased = await deleteGuardiansForMember(tx, memberId);
  // Parent or guardian contacts go the same way (#2058).
  const parentsErased = await deleteParentsForMember(tx, memberId);
  // The member's own contact details go the same way (#2060).
  const contactErased = (await deleteMemberContact(tx, memberId)) > 0;
  return { guardiansErased, parentsErased, contactErased };
}

export async function eraseHealthRecords(tx: Prisma.TransactionClient, where: Prisma.HealthRecordWhereInput) {
  await tx.healthRecord.deleteMany({ where });
}

export async function revokeOpenHealthLinks(tx: Prisma.TransactionClient, where: Prisma.HealthRecordLinkWhereInput, now: Date) {
  await tx.healthRecordLink.updateMany({ where: { status: "OPEN", ...where }, data: { status: "REVOKED", revokedAt: now, tokenHash: null } });
}

/** A parent's sign-up or completion invitation about a person (#485), with its private links. */
export async function eraseParentSignups(tx: Prisma.TransactionClient, where: Prisma.ClubParentInvitationWhereInput & Prisma.ClubParentSubmissionWhereInput) {
  await tx.clubParentInvitation.deleteMany({ where });
  await tx.clubParentSubmission.deleteMany({ where });
}

/**
 * Erases one roster row the way ADR 0005 Addendum A section 6 requires:
 * birth date, gender, role, class, school grade, school type, church membership, reported age, the person link, and
 * any leftover willing-to-drive flag (unused since #544) all go, and the row is marked removed. Shared by a club
 * removing someone (`removeRosterMember`) and a completed transfer (#489)
 * leaving its sending row behind, so the two can never drift apart. Clearing
 * `personId` also frees the `[organizationId, clubYear, personId]` unique
 * key, which is what lets the same person transfer back later in the year.
 *
 * A legal hold comes first: a removal of a held person, or any erasure that
 * would delete something a hold keeps, is refused and nothing changes. A
 * transfer (`moving`) of a held person goes ahead when it deletes nothing held.
 */
export async function eraseRosterRow(
  tx: Prisma.TransactionClient,
  memberId: string,
  now: Date,
  options: { moving?: boolean; refusal?: () => Error } = {},
): Promise<{ guardiansErased: number; parentsErased: number; contactErased: boolean }> {
  const holds = await rosterRowHolds(tx, memberId);
  if (holds.erasesHeldData || (!options.moving && holds.personHeld)) {
    throw options.refusal?.() ?? new RosterOperationError("MEMBER_CANNOT_BE_REMOVED", ROSTER_KEPT_DIRECTOR_MESSAGE);
  }
  const { guardiansErased, parentsErased, contactErased } = await eraseRosterContacts(tx, memberId);
  // A meeting check-off names the member by roster row; it goes with them (#653).
  await tx.clubMeetingAttendance.deleteMany({ where: { rosterMemberId: memberId } });
  // Removing someone erases their Health Record at once, whether or not the
  // feature is switched on (#611, options report section 3), and withdraws any
  // open parent link so it can no longer be used.
  // A record follows the person across club-year roster rows, so every record
  // and open link for this person in this club goes, not only this row's. This
  // runs before `personId` is cleared below.
  const { personId, organizationId, whose } = await rosterRowScope(tx, memberId);
  // Quiz links and results about the person go with them (#1702).
  await tx.clubQuizShare.deleteMany({ where: whose });
  // So do their training course links (#493). This club's records of the courses they passed go too, unless the person
  // is only moving to another club.
  await tx.trainingCourseLink.deleteMany({ where: whose });
  if (!options.moving && personId && organizationId) await tx.trainingCourseCompletion.deleteMany({ where: { organizationId, personId } });
  await eraseHealthRecords(tx, whose);
  await revokeOpenHealthLinks(tx, whose, now);
  await eraseParentSignups(tx, whose);
  // The person leaves any unit and any counselor, captain or scribe label (#1690).
  await tx.clubUnit.updateMany({ where: { counselorMemberId: memberId }, data: { counselorMemberId: null } });
  await tx.clubUnit.updateMany({ where: { captainMemberId: memberId }, data: { captainMemberId: null } });
  await tx.clubUnit.updateMany({ where: { scribeMemberId: memberId }, data: { scribeMemberId: null } });
  await tx.clubRosterMember.update({
    where: { id: memberId },
    data: {
      status: "REMOVED",
      removedAt: now,
      unitId: null,
      sealedBirthDate: null,
      gender: null,
      role: "",
      classLevel: null,
      isTlt: false,
      // School grade, school type and church membership (#1664, #1668) are erased with the rest.
      schoolGrade: null,
      schoolType: null,
      churchMember: null,
      baptized: null,
      approvedDriverAt: null,
      // The youth director contact answer (#1685) is erased with the rest.
      directContact: null,
      directContactChangedAt: null,
      directContactChangedByAccountId: null,
      directContactChangedByUserId: null,
      reportedAge: null,
      personId: null,
      // The column is unused since #544; an erased row never keeps a leftover value.
      willingToDrive: false,
    },
  });
  return { guardiansErased, parentsErased, contactErased };
}

/**
 * A transfer record (#489) never keeps a person alive, and keeps no free text
 * about them once they're erased: the typed names, the reason, staff's note,
 * and every note on its history and its registration moves are blanked. The
 * person links fall to null when the Person is deleted (onDelete: SetNull).
 */
async function blankTransferText(tx: Prisma.TransactionClient, personId: string, options: { keepPending?: boolean } = {}) {
  const transfers = await tx.memberTransfer.findMany({
    where: {
      OR: [{ personId }, { pendingPersonId: personId }],
      // A still-pending transfer needs the requested name for the receiving director.
      ...(options.keepPending ? { status: { not: "PENDING" as const } } : {}),
    },
    select: { id: true },
  });
  if (transfers.length === 0) return;
  const transferIds = transfers.map((transfer) => transfer.id);
  await tx.memberTransfer.updateMany({
    where: { id: { in: transferIds } },
    data: { requestedFirstName: "", requestedLastName: "", reason: "", staffNote: "" },
  });
  await tx.memberTransferEvent.updateMany({ where: { transferId: { in: transferIds } }, data: { note: "" } });
  await tx.memberTransferRegistrationMove.updateMany({ where: { transferId: { in: transferIds } }, data: { note: "" } });
}

/**
 * The club takes someone off its roster: birth date, role, gender, and the
 * person link are erased (ADR 0005 Addendum A §6), and the Person record is
 * deleted when nothing else still refers to it.
 *
 * Under the club's order lock (#487, #566) this also:
 *   - cancels the club's not-yet-ordered (`NEEDED`) order needs, audited;
 *   - deletes the club's class completions: that history belongs to the
 *     membership being erased, so it never keeps a Person. This club's honor
 *     entries are deleted only when the Person itself is deleted (the
 *     foreign key stays `onDelete: Restrict`, so no other path drops honor
 *     history silently; a kept Person keeps their honor history);
 *   - deletes the club's Master Guide candidate row (#1698), unless the
 *     person still has another non-removed roster row in this club.
 *
 * The Person is kept when something outside this membership still needs it: a
 * registration, an account link, another roster or club's records, or an item
 * already ordered, received or awarded. When ordered items are the only
 * reason, the Person's email, phone and non-pending transfer free text are
 * erased and just the name remains, so pick lists and awards can still hand
 * out what was ordered. A registered Person keeps their contact fields:
 * they are registration data that account claiming, dedupe and background
 * check matching rely on. `nameKept` reports that ordered items keep a name.
 * A sealed per-event health copy (#924) also keeps the Person row (its key is
 * `Restrict`) but does not change `nameKept`, so what directors are told does not change.
 * See ADR 0005 Addendum B for exactly what stays.
 */
export async function removeRosterMember(organizationId: string, memberId: string, actor: Actor, now = new Date()): Promise<{ personId: string | null; nameKept: boolean }> {
  const result = await removeRosterMemberRow(organizationId, memberId, actor, now).catch((error: unknown) => {
    // A lock wait that gave up, or a transaction that ran out of time waiting: nothing was removed.
    if (isLockTimeoutError(error) || (error && typeof error === "object" && "code" in error && error.code === "P2028")) {
      throw new RosterOperationError("ROSTER_BUSY", "The roster is busy right now, so nothing was removed. Try again in a moment.");
    }
    throw error;
  });
  // A photo a director added for this member is deleted with them (#1640), after the removal commits. Never throws.
  await removeRosterMemberPhotoQuietly(memberId, "removed from the roster");
  return result;
}

async function removeRosterMemberRow(organizationId: string, memberId: string, actor: Actor, now: Date): Promise<{ personId: string | null; nameKept: boolean }> {
  return getPrisma().$transaction(async (tx) => {
    // The club's order lock serializes this with placing, receiving or
    // awarding an order and with the order-need sync, so a need can't appear
    // or move to ORDERED between the cancel below and the keep-the-Person
    // check. Only the lock wait is bounded.
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
    // Before any row lock, the order every path that takes the hold table uses.
    await lockRetentionHoldsForRosterRemoval(tx);
    await lockClubOrders(tx, organizationId);
    const member = await findMember(tx, organizationId, memberId);
    if (member.personId) {
      await tx.$queryRaw`SELECT "id" FROM "Person" WHERE "id" = ${member.personId} FOR UPDATE`;
    }
    // Both waits are done: a stuck lock gave up fast (55P03 -> 503) above.
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = 0");
    const { guardiansErased, parentsErased, contactErased } = await eraseRosterRow(tx, memberId, now, {
      // Staff are told about the hold; a director is told only what to do.
      refusal: () => new RosterOperationError("MEMBER_CANNOT_BE_REMOVED", "userId" in actor ? RETENTION_HOLD_ROSTER_MESSAGE : ROSTER_KEPT_DIRECTOR_MESSAGE),
    });
    // A need this club has not ordered yet has no reason to outlive the
    // membership (#566). ORDERED, RECEIVED and AWARDED needs are history and stay.
    let ordersCancelled = 0;
    let classCompletionsErased = 0;
    let masterGuideCandidatesErased = 0;
    if (member.personId) {
      ordersCancelled = (await tx.clubOrderNeed.deleteMany({
        where: { organizationId, personId: member.personId, status: "NEEDED" },
      })).count;
      if (ordersCancelled > 0) {
        await audit(tx, actor, "CLUB_ORDER_NEEDS_CANCELLED_ON_REMOVAL", organizationId, memberId,
          `Cancelled ${ordersCancelled} not-yet-ordered order need${ordersCancelled === 1 ? "" : "s"} for a person removed from the roster.`,
          { needCount: ordersCancelled });
      }
      classCompletionsErased = (await tx.memberClassCompletion.deleteMany({
        where: { organizationId, personId: member.personId },
      })).count;
      // The club's Master Guide candidate row (#1698) belongs to the membership too: erased with the last non-removed row of this person in this club.
      const otherClubRows = await tx.clubRosterMember.count({
        where: { organizationId, personId: member.personId, id: { not: memberId }, status: { not: "REMOVED" } },
      });
      if (otherClubRows === 0) {
        masterGuideCandidatesErased = (await tx.masterGuideCandidate.deleteMany({
          where: { organizationId, personId: member.personId },
        })).count;
      }
    }
    let personDeleted = false;
    let nameKept = false;
    let tltProfileErased = false;
    let honorEntriesErased = 0;
    if (member.personId) {
      const person = await tx.person.findUnique({
        where: { id: member.personId },
        select: {
          _count: {
            select: {
              householdMembers: true,
              heldRegistrations: true,
              registrationEvents: true,
              externalIdentities: true,
              notes: true,
              attendeeAccountLinks: true,
              // Attendee event tools (#87): shared cards and networking profiles belong to the Person.
              exhibitorLeads: true,
              networkingProfiles: true,
              userLinks: true,
              clubRosterMemberships: true,
              // A class instructor (#833) is tied to the Person with `onDelete: Restrict`.
              honorInstructorRoles: true,
              // Other clubs' class completions keep the Person (#566): the
              // foreign key is `onDelete: Restrict`.
              memberClassCompletions: true,
              // A group's billing person (#650) and a recorded billing responsibility (#165)
              // both point at the Person with `onDelete: Restrict`.
              groupBillingRegistrations: true,
              billingResponsibilities: true,
              // Declared guardian authority (#131): minor, adult and declaring registrant, and
              // the review items for either side, all `onDelete: Restrict`.
              guardianAuthoritiesAsMinor: true,
              guardianAuthoritiesAsAdult: true,
              guardianAuthoritiesDeclared: true,
              guardianConflictsAsMinor: true,
              guardianConflictsAsAdult: true,
              // A sealed per-event health copy (#924) outlives the roster row and the live record, and its person key is
              // `onDelete: Restrict`: the Person stays (name only, below) until the copy's retention job deletes it.
              healthSnapshots: true,
              // Acknowledgment evidence (#150), as the person acknowledged for or as the one who acknowledged: append-only,
              // and both references are `onDelete: Restrict`, so the Person stays rather than failing the removal.
              acknowledgmentEvidenceAsSubject: true,
              acknowledgmentEvidenceActed: true,
              // A withdrawal (#130) names the person who withdrew, also `onDelete: Restrict`.
              acknowledgmentWithdrawalsActed: true,
              // Merge history (#127) and the anonymization record both point at the Person with `onDelete: Restrict`.
              mergesAsPrimary: true,
              mergesAsSecondary: true,
            },
          },
        },
      });
      // Items already ordered (any club) and another club's open needs both
      // block deleting the Person (`onDelete: Restrict`).
      const orderedNeeds = await tx.clubOrderNeed.count({ where: { personId: member.personId, status: { not: "NEEDED" } } });
      const openElsewhere = await tx.clubOrderNeed.count({ where: { personId: member.personId, status: "NEEDED" } });
      // One-to-one, so it cannot be part of `_count`.
      const anonymizationRecords = await tx.personAnonymization.count({ where: { personId: member.personId } });
      // Holds a Person id with no foreign key (#87).
      const networkingReports = await tx.networkingReport.count({ where: { reportedPersonId: member.personId } });
      // An instructor's address copied from this roster record goes with it, unless they already signed in with it.
      await tx.honorInstructor.updateMany({
        where: { personId: member.personId, emailFromRoster: true, acceptedAt: null },
        data: { email: null, emailFromRoster: false, sentAt: null },
      });
      if (person) {
        const { heldRegistrations, registrationEvents, healthSnapshots, honorInstructorRoles, ...others } = person._count;
        const otherUses = Object.values(others).reduce((sum, count) => sum + count, 0) + openElsewhere + anonymizationRecords + networkingReports;
        const sealedCopies = healthSnapshots ?? 0;
        if (otherUses === 0 && heldRegistrations === 0 && registrationEvents === 0 && orderedNeeds === 0 && sealedCopies === 0 && !honorInstructorRoles) {
          await blankTransferText(tx, member.personId);
          const erased = await tx.memberHonorEntry.deleteMany({ where: { personId: member.personId } });
          honorEntriesErased = erased.count;
          await tx.person.delete({ where: { id: member.personId } });
          personDeleted = true;
        } else if (otherUses === 0 && heldRegistrations === 0 && registrationEvents === 0) {
          // Ordered items, a sealed health copy (#924) or a class instructor listing (#833) are the only reason left: erase every personal field
          // but the name (§6), and the free text on settled transfer records.
          await blankTransferText(tx, member.personId, { keepPending: true });
          await tx.person.update({ where: { id: member.personId }, data: { normalizedEmail: null, phone: null } });
        }
        // What directors are told is unchanged by a sealed copy: the name is reported as kept only for ordered items.
        nameKept = !personDeleted && orderedNeeds > 0;
        // The TLT director's record (#1686) is erased with the roster details unless the kept Person is still a TLT on
        // another roster row that is not removed (an inactive row may be made active again). (When the Person itself was deleted above, the record went with it.)
        if (!personDeleted) {
          const stillTlt = await tx.clubRosterMember.count({
            where: { personId: member.personId, id: { not: memberId }, status: { not: "REMOVED" }, attendeeType: "YOUTH", isTlt: true },
          });
          if (stillTlt === 0) tltProfileErased = (await tx.tltProfile.deleteMany({ where: { personId: member.personId } })).count > 0;
        }
      }
    }
    await audit(tx, actor, "CLUB_ROSTER_MEMBER_REMOVED", organizationId, memberId, "Removed a person from a club roster and erased their details.", {
      personDeleted,
      honorEntriesErased,
      ordersCancelled,
      classCompletionsErased,
      masterGuideCandidatesErased,
      guardiansErased,
      parentsErased,
      contactErased,
      nameKept,
      tltProfileErased,
    });
    // The person kept (still registered, on another roster…) is refreshed by the caller (#527).
    return { personId: personDeleted ? null : member.personId, nameKept };
    // The lock wait can take up to 5 s, past Prisma's default 5 s transaction limit.
  }, { timeout: 10_000 });
}

/** Full birth dates for the roster, for an authorized director. Audited without the dates. */
/** Staff reveal from the "Open club" view (#386), or a staff "act as" director (#442), is audited as the staff user. */
export async function revealRosterBirthDates(organizationId: string, clubYear: string, actor: Actor) {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: { not: "REMOVED" }, sealedBirthDate: { not: null } },
    select: { id: true, sealedBirthDate: true },
  });
  // Showing birth dates needs the key: refuse rather than show blanks.
  const birthDates = Object.fromEntries(members.map((member) => {
    const opened = openBirthDateOrLocked(member.sealedBirthDate!);
    if (opened.locked) throw new RosterOperationError("DATA_KEY_UNAVAILABLE", BIRTH_DATE_LOCKED_ACTION_MESSAGE);
    return [member.id, opened.birthDate];
  }));
  await writeAuditLog({
    ...("userId" in actor ? { actorUserId: actor.userId } : {}),
    action: "CLUB_ROSTER_BIRTH_DATES_REVEALED",
    entityType: "Organization",
    entityId: organizationId,
    summary: "Showed full birth dates on a club roster.",
    metadata: {
      organizationId,
      clubYear,
      count: members.length,
      ...("accountId" in actor
        ? { actorAttendeeAccountId: actor.accountId }
        : actor.actAsId ? { actAsId: actor.actAsId } : { viewedAsStaff: true }),
    },
  });
  return birthDates;
}

/**
 * A director or deputy marks an adult or staff member (the director included) as an approved driver, or takes the mark
 * off (#1695). Refused for youth and underage members, and while the Sterling list marks the person Non-Driver. The
 * route has already checked the role; this checks the person. Audited with the club and roster row, never a name.
 * Marking someone already marked keeps the first date. Current club year only, like every other roster edit.
 */
export async function setApprovedDriver(organizationId: string, memberId: string, approved: boolean, actor: Actor, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const member = await findMember(tx, organizationId, memberId);
    if (member.clubYear !== clubYearFor(now)) {
      throw new RosterOperationError("ROSTER_YEAR_READ_ONLY", "The approved-driver mark can only be changed on the current club year's roster.");
    }
    if (approved) {
      if (member.status !== "ACTIVE") {
        throw new RosterOperationError("MEMBER_NOT_ACTIVE", "Only an active member can be marked as an approved driver.");
      }
      if (!canBeApprovedDriver(member.attendeeType)) {
        throw new RosterOperationError("NOT_AN_ADULT", "Only adults and staff can be marked as approved drivers.");
      }
      if (member.personId && await personIsMarkedNonDriver(member.personId, now, tx, { sealedBirthDate: member.sealedBirthDate, organizationId })) {
        throw new RosterOperationError("MARKED_NON_DRIVER", "Marked Non-Driver: this person can't be approved to drive.");
      }
      if (member.approvedDriverAt) return { approvedDriverOn: calendarDateInEventTimeZone(member.approvedDriverAt, "America/Chicago") };
      await tx.clubRosterMember.update({ where: { id: memberId }, data: { approvedDriverAt: now } });
      await audit(tx, actor, "CLUB_ROSTER_DRIVER_APPROVED", organizationId, memberId, "Marked a person on a club roster as an approved driver.");
      return { approvedDriverOn: calendarDateInEventTimeZone(now, "America/Chicago") };
    }
    if (!member.approvedDriverAt) return { approvedDriverOn: null };
    await tx.clubRosterMember.update({ where: { id: memberId }, data: { approvedDriverAt: null } });
    await audit(tx, actor, "CLUB_ROSTER_DRIVER_REMOVED", organizationId, memberId, "Removed the approved-driver mark from a person on a club roster.");
    return { approvedDriverOn: null };
  });
}
