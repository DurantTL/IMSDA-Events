import "server-only";

import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { lockClubOrders } from "@/modules/club-orders/repository";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import {
  carriedClassLevel,
  carriedIsTlt,
  carriedRole,
  carriedSchoolValue,
  carryForwardYears,
  type CarryForwardInput,
} from "@/modules/club-rosters/carry-forward-domain";
import { ageOn, calendarDateOf, rosterClassProblem } from "@/modules/club-rosters/domain";
import { RosterOperationError } from "@/modules/club-rosters/repository";

/**
 * Carrying last year's roster forward (#414). A carried person keeps the same
 * Person record and the same sealed birth date (the ciphertext is copied as is,
 * never opened); nothing goes into registrations or answers. Last year's rows
 * are not touched, so that roster stays readable for history, and removal
 * (ADR 0005 Addendum A section 6) works exactly as before. The audit and the
 * confirmation record hold ids and counts only.
 */

type Actor = { accountId: string } | { userId: string; actAsId?: string };
type Db = Prisma.TransactionClient;

const maxAttempts = 6;

async function runSerializable<T>(operation: (tx: Db) => Promise<T>) {
  const prisma = getPrisma();
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // A lost race (or a concurrent confirmation hitting the unique key) wrote nothing; the retry sees the winner.
      const retryable = isSerializationFailure(error)
        || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002");
      if (!retryable) throw error;
      if (attempt < maxAttempts - 1) await pauseBeforeRetry(attempt);
    }
  }
  throw new RosterOperationError("CARRY_FORWARD_BUSY", "Another change to this roster was in progress. Try again in a moment.");
}

export type CarryForwardCandidate = {
  memberId: string;
  firstName: string;
  lastName: string;
  attendeeType: "YOUTH" | "STAFF" | "ADULT" | "UNDERAGE";
  role: string;
  classLevel: string | null;
  /** Last year's grade (#1664), for the reviewed "Move everyone up one grade" step. Not school type or church membership. */
  schoolGrade: string | null;
  /** A pending transfer request moves this person to another club: shown flagged and unticked. */
  transferring: boolean;
  /** This club declined a transfer request; it is now with conference staff. Shown with a neutral note, still ticked. */
  transferWithStaff: boolean;
  /** Whole years today, computed here. The birth date itself never leaves the server. */
  age: number | null;
};

export type CarryForwardOffer =
  | { state: "AVAILABLE"; fromClubYear: string; toClubYear: string; candidates: CarryForwardCandidate[] }
  | { state: "DONE"; fromClubYear: string; toClubYear: string; confirmedAt: Date }
  | { state: "NOTHING_TO_CARRY"; fromClubYear: string; toClubYear: string };

/** Who is already on the club's roster for the new year (removed rows hold no person). */
async function personsAlreadyOnTarget(db: Db, organizationId: string, toClubYear: string, personIds: string[]) {
  if (personIds.length === 0) return new Set<string>();
  const rows = await db.clubRosterMember.findMany({
    where: { organizationId, clubYear: toClubYear, personId: { in: personIds } },
    select: { personId: true },
  });
  return new Set(rows.flatMap((row) => (row.personId ? [row.personId] : [])));
}

/**
 * What the director sees: last year's active people who aren't on the new
 * year's roster yet, or that the year was already started. The caller has
 * already checked this director's access to this club.
 */
export async function getCarryForwardOffer(organizationId: string, now = new Date()): Promise<CarryForwardOffer> {
  const { fromClubYear, toClubYear } = carryForwardYears(now);
  const prisma = getPrisma();
  const done = await prisma.clubRosterCarryForward.findUnique({
    where: { organizationId_toClubYear: { organizationId, toClubYear } },
    select: { createdAt: true },
  });
  if (done) return { state: "DONE", fromClubYear, toClubYear, confirmedAt: done.createdAt };
  const members = await prisma.clubRosterMember.findMany({
    where: { organizationId, clubYear: fromClubYear, status: "ACTIVE", personId: { not: null } },
    select: {
      id: true, personId: true, attendeeType: true, role: true, classLevel: true, schoolGrade: true, sealedBirthDate: true,
      person: { select: { firstName: true, lastName: true } },
    },
  });
  const present = await personsAlreadyOnTarget(prisma, organizationId, toClubYear, members.flatMap((member) => (member.personId ? [member.personId] : [])));
  const today = calendarDateOf(now);
  // Open outbound transfer requests (#489): pending (with the other club) or declined (with conference staff).
  const personIds = members.flatMap((member) => (member.personId ? [member.personId] : []));
  const transfers = personIds.length === 0 ? [] : await prisma.memberTransfer.findMany({
    where: { fromOrganizationId: organizationId, status: { in: ["PENDING", "DECLINED"] }, pendingPersonId: { in: personIds } },
    select: { pendingPersonId: true, status: true },
  });
  const personsWith = (status: "PENDING" | "DECLINED") => new Set(
    transfers.flatMap((transfer) => (transfer.pendingPersonId && transfer.status === status ? [transfer.pendingPersonId] : [])),
  );
  const transferring = personsWith("PENDING");
  const withStaff = personsWith("DECLINED");
  const candidates = members
    .filter((member) => member.personId && !present.has(member.personId))
    .map((member) => ({
      memberId: member.id,
      firstName: member.person?.firstName ?? "",
      lastName: member.person?.lastName ?? "",
      attendeeType: member.attendeeType,
      role: member.role,
      classLevel: member.classLevel,
      schoolGrade: member.schoolGrade,
      transferring: member.personId ? transferring.has(member.personId) : false,
      transferWithStaff: member.personId ? withStaff.has(member.personId) : false,
      // Locked (the personal-data key is unavailable) counts as unknown.
      age: (() => {
        const birthDate = openBirthDateOrNull(member.sealedBirthDate);
        return birthDate ? ageOn(birthDate, today) : null;
      })(),
    }))
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.memberId.localeCompare(b.memberId));
  if (candidates.length === 0) return { state: "NOTHING_TO_CARRY", fromClubYear, toClubYear };
  return { state: "AVAILABLE", fromClubYear, toClubYear, candidates };
}

/**
 * Copies each carried member's emergency contacts (#942, stored as
 * `ClubRosterGuardian` since #510) parent or guardian contacts (#2058, stored as `ClubRosterParent`) and the member's own contact details
 * (#2060, stored as `ClubRosterMemberContact`) onto the new year's row, whatever the member's type or age. The values
 * are copied exactly as stored (the source is plain text by director decision,
 * so nothing is sealed or opened here) and last year's rows are only read.
 * Returns the number of contacts copied of each kind; no value leaves this function.
 */
async function copyContacts(tx: Db, organizationId: string, toClubYear: string, sourceByPerson: Map<string, string>) {
  const created = await tx.clubRosterMember.findMany({
    where: { organizationId, clubYear: toClubYear, personId: { in: [...sourceByPerson.keys()] } },
    select: { id: true, personId: true },
  });
  const targetBySource = new Map(created.flatMap((row) => {
    const sourceId = row.personId ? sourceByPerson.get(row.personId) : undefined;
    return sourceId ? [[sourceId, row.id] as const] : [];
  }));
  const select = { rosterMemberId: true, position: true, name: true, relationship: true, email: true, phone: true } as const;
  const where = { rosterMemberId: { in: [...targetBySource.keys()] } };
  const contacts = await tx.clubRosterGuardian.findMany({ where, select });
  const guardians = contacts.length === 0 ? 0 : (await tx.clubRosterGuardian.createMany({
    data: contacts.map((contact) => ({ ...contact, rosterMemberId: targetBySource.get(contact.rosterMemberId)! })),
  })).count;
  const parentRows = await tx.clubRosterParent.findMany({ where, select });
  const parents = parentRows.length === 0 ? 0 : (await tx.clubRosterParent.createMany({
    data: parentRows.map((contact) => ({ ...contact, rosterMemberId: targetBySource.get(contact.rosterMemberId)! })),
  })).count;
  const ownRows = await tx.clubRosterMemberContact.findMany({
    where,
    select: { rosterMemberId: true, email: true, phone: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true },
  });
  const memberContacts = ownRows.length === 0 ? 0 : (await tx.clubRosterMemberContact.createMany({
    data: ownRows.map((contact) => ({ ...contact, rosterMemberId: targetBySource.get(contact.rosterMemberId)! })),
  })).count;
  return { guardians, parents, contacts: memberContacts };
}

export type CarryForwardResult = {
  fromClubYear: string;
  toClubYear: string;
  carried: number;
  leftBehind: number;
  typeChanged: number;
  /** Youth whose grade the director changed in the review (a count only). */
  gradesChanged: number;
  /** Ticked people who were already on the new year's roster, so nothing was added for them. */
  alreadyThere: number;
  /** Emergency contacts copied onto the new year's rows (a count only, never a value). */
  guardiansCopied: number;
  /** Parent or guardian contacts copied the same way (#2058; a count only). */
  parentsCopied: number;
  /** Members whose own contact details were copied (#2060; a count only). */
  contactsCopied: number;
  personIds: string[];
};

/**
 * One confirmation, one transaction. Refused cleanly (`CARRY_FORWARD_DONE`)
 * when this club already confirmed the new year, so a double click or a
 * second tab changes nothing. A person who is not an active member of this
 * club's previous roster is `MEMBER_NOT_FOUND`, the same answer for another
 * club's person as for an id that doesn't exist.
 */
export async function carryRosterForward(organizationId: string, input: CarryForwardInput, actor: Actor, now = new Date()): Promise<CarryForwardResult> {
  const { fromClubYear, toClubYear } = carryForwardYears(now);
  return runSerializable(async (tx) => {
    // The club's order lock, the same one `removeRosterMember` takes first, so a carry and a removal never take the
    // person and row locks in opposite orders (a deadlock) and a removal that commits first is seen by the carry.
    await lockClubOrders(tx, organizationId);
    const clubKind = (await tx.organization.findUnique({ where: { id: organizationId }, select: { clubKind: true } }))?.clubKind;
    const done = await tx.clubRosterCarryForward.findUnique({
      where: { organizationId_toClubYear: { organizationId, toClubYear } },
      select: { id: true },
    });
    if (done) {
      throw new RosterOperationError("CARRY_FORWARD_DONE", "This club has already started its new year's roster.");
    }
    const ids = input.people.map((person) => person.memberId);
    // Lock the chosen rows. A removal that commits first, or one still running, makes this fail to serialize (or
    // shows the row as removed on the retry), so a person removed meanwhile is never carried.
    await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ANY(${ids}::text[]) AND "organizationId" = ${organizationId} FOR UPDATE`;
    const sources = await tx.clubRosterMember.findMany({
      where: { id: { in: ids }, organizationId, clubYear: fromClubYear, status: "ACTIVE", personId: { not: null } },
      select: { id: true, personId: true, attendeeType: true, role: true, classLevel: true, isTlt: true, schoolGrade: true, schoolType: true, churchMember: true, baptized: true, directContact: true, directContactChangedAt: true, directContactChangedByAccountId: true, directContactChangedByUserId: true, gender: true, reportedAge: true, sealedBirthDate: true },
    });
    if (sources.length !== ids.length) {
      throw new RosterOperationError("MEMBER_NOT_FOUND", "One of those people isn't on last year's roster.");
    }
    const present = await personsAlreadyOnTarget(tx, organizationId, toClubYear, sources.flatMap((source) => (source.personId ? [source.personId] : [])));
    const choices = new Map(input.people.map((person) => [person.memberId, person]));
    const rows: Prisma.ClubRosterMemberCreateManyInput[] = [];
    // New row's person -> the source member whose contacts it inherits.
    const sourceByPerson = new Map<string, string>();
    let typeChanged = 0;
    let gradesChanged = 0;
    for (const source of sources) {
      if (!source.personId || present.has(source.personId)) continue;
      const choice = choices.get(source.id)!;
      // A class the director chose must be one the club's kind offers (#841); an untouched one carries as it was.
      const classProblem = rosterClassProblem(clubKind, choice, source);
      if (classProblem) throw new RosterOperationError("CLASS_NOT_ALLOWED", classProblem);
      if (choice.attendeeType !== source.attendeeType) typeChanged += 1;
      if (choice.attendeeType === "YOUTH" && choice.schoolGrade !== undefined && choice.schoolGrade !== source.schoolGrade) gradesChanged += 1;
      sourceByPerson.set(source.personId, source.id);
      rows.push({
        organizationId,
        clubYear: toClubYear,
        personId: source.personId,
        attendeeType: choice.attendeeType,
        role: carriedRole(source, choice, clubKind),
        classLevel: carriedClassLevel(source, choice),
        isTlt: carriedIsTlt(source, choice),
        schoolGrade: carriedSchoolValue(source.schoolGrade, choice, choice.schoolGrade),
        schoolType: carriedSchoolValue(source.schoolType, choice, undefined),
        churchMember: carriedSchoolValue(source.churchMember, choice, undefined),
        // Baptized (#1852) is asked of every member type, so it carries whatever the new type.
        baptized: source.baptized,
        // The family's youth director contact choice (#1685) carries with the same history, so it outlives one club year. Youth only.
        directContact: carriedSchoolValue(source.directContact, choice, undefined),
        ...(choice.attendeeType === "YOUTH" && source.directContact
          ? { directContactChangedAt: source.directContactChangedAt, directContactChangedByAccountId: source.directContactChangedByAccountId, directContactChangedByUserId: source.directContactChangedByUserId }
          : {}),
        gender: source.gender,
        reportedAge: source.reportedAge,
        // The ciphertext moves as it is: a carried birth date is never opened here, so it never exists in plain text.
        sealedBirthDate: source.sealedBirthDate,
        source: "DIRECTOR",
        ...("accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId }),
      });
    }
    const totalActive = await tx.clubRosterMember.count({
      where: { organizationId, clubYear: fromClubYear, status: "ACTIVE", personId: { not: null } },
    });
    const carried = rows.length;
    const alreadyThere = sources.length - carried;
    // People already on the new roster count as handled, not as left behind.
    const leftBehind = totalActive - sources.length;
    if (carried > 0) await tx.clubRosterMember.createMany({ data: rows });
    const { guardians: guardiansCopied, parents: parentsCopied, contacts: contactsCopied } = carried > 0
      ? await copyContacts(tx, organizationId, toClubYear, sourceByPerson)
      : { guardians: 0, parents: 0, contacts: 0 };
    const record = await tx.clubRosterCarryForward.create({
      data: {
        organizationId,
        fromClubYear,
        toClubYear,
        carriedCount: carried,
        leftBehindCount: leftBehind,
        typeChangedCount: typeChanged,
        ...("accountId" in actor ? { confirmedByAccountId: actor.accountId } : { confirmedByUserId: actor.userId }),
      },
      select: { id: true },
    });
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_ROSTER_CARRIED_FORWARD",
      entityType: "Organization",
      entityId: organizationId,
      summary: "Started a club's next year roster by carrying people forward.",
      // Ids and counts only: no name, role or birth date.
      metadata: {
        organizationId,
        carryForwardId: record.id,
        fromClubYear,
        toClubYear,
        carried,
        leftBehind,
        typeChanged,
        gradesChanged,
        alreadyThere,
        guardiansCopied,
        parentsCopied,
        contactsCopied,
        ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId ?? null }),
      },
    }, tx);
    return {
      fromClubYear,
      toClubYear,
      carried,
      leftBehind,
      typeChanged,
      gradesChanged,
      alreadyThere,
      guardiansCopied,
      parentsCopied,
      contactsCopied,
      personIds: rows.flatMap((row) => (row.personId ? [row.personId] : [])),
    };
  });
}

export type ClubNewYearStatus = {
  organizationId: string;
  name: string;
  church: string | null;
  /** Active people on last year's roster: what there is to carry. */
  lastYearActive: number;
  started: boolean;
};

/**
 * For staff and Area Coordinators (#414): which active clubs with people on
 * last year's roster haven't started the new year, a club counting as started
 * once its director confirmed a carry-forward or any person is on its new
 * roster. Counts only, never a person. The caller has already authorized the
 * viewer for the all-clubs view. `kinds` limits it to an Area Coordinator's ministries (#843); staff pass every kind.
 */
export async function listClubsNewYearStatus(now = new Date(), options: { kinds: readonly ClubKindValue[] }) {
  const { fromClubYear, toClubYear } = carryForwardYears(now);
  const prisma = getPrisma();
  const clubs = await prisma.organization.findMany({
    where: areaClubWhere(options.kinds),
    orderBy: { name: "asc" },
    select: { id: true, name: true, parentOrganization: { select: { name: true } } },
  });
  const clubIds = clubs.map((club) => club.id);
  const [lastYear, thisYear, confirmations] = await Promise.all([
    prisma.clubRosterMember.groupBy({
      by: ["organizationId"],
      where: { organizationId: { in: clubIds }, clubYear: fromClubYear, status: "ACTIVE" },
      _count: { _all: true },
    }),
    prisma.clubRosterMember.groupBy({
      by: ["organizationId"],
      where: { organizationId: { in: clubIds }, clubYear: toClubYear, status: { not: "REMOVED" } },
      _count: { _all: true },
    }),
    prisma.clubRosterCarryForward.findMany({ where: { organizationId: { in: clubIds }, toClubYear }, select: { organizationId: true } }),
  ]);
  const last = new Map(lastYear.map((group) => [group.organizationId, group._count._all]));
  const started = new Set([...thisYear.map((group) => group.organizationId), ...confirmations.map((row) => row.organizationId)]);
  const statuses: ClubNewYearStatus[] = clubs
    .map((club) => ({
      organizationId: club.id,
      name: club.name,
      church: club.parentOrganization?.name ?? null,
      lastYearActive: last.get(club.id) ?? 0,
      started: started.has(club.id),
    }))
    .filter((club) => club.lastYearActive > 0);
  return {
    fromClubYear,
    toClubYear,
    clubs: statuses,
    notStarted: statuses.filter((club) => !club.started),
  };
}
