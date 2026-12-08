import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor, type ClubDirectContact } from "@/modules/club-rosters/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { directContactForFamilyChoice, MEMBERSHIP_APPLICATION_TEMPLATE_KEY } from "@/modules/youth-directory/family-contact-domain";

/**
 * The family side of the youth director contact choice (#1685). Parents have no account link to a roster member, so a
 * family is recognised by the email a submitted membership application private link was sent to (any year; a carried-forward or transferred row is found through the person): a signed-in attendee whose
 * verified email is that address sees that child (first name and club only) and can allow or remove direct contact.
 * Nothing else about the child is shown: no birth date, grade, school, guardian or health detail. An account that currently
 * holds a role in the child's club is offered that child only when the roster also records its verified email as one of the
 * child's guardian or parent contacts.
 */

export type FamilyChild = { memberId: string; firstName: string; club: string; directContact: ClubDirectContact | null };

type Db = Pick<Prisma.TransactionClient, "clubRosterMember">;

function ownApplicationWhere(email: string): Prisma.ClubRosterMemberWhereInput {
  const submission = {
    status: "SUBMITTED" as const,
    template: { key: MEMBERSHIP_APPLICATION_TEMPLATE_KEY },
    // Links store the address lower-cased.
    link: { recipientEmail: email.trim().toLowerCase() },
  };
  return { OR: [{ clubFormSubmissions: { some: submission } }, { clubFormRosterActions: { some: submission } }] };
}

/**
 * The people this email's application links were sent for, from a submitted application in ANY year. A carried-forward or
 * transferred roster row has no submission of its own, so the family is recognised through the person, not the row.
 */
async function familyPersonIds(db: Db, email: string): Promise<string[]> {
  const rows = await db.clubRosterMember.findMany({
    where: { personId: { not: null }, ...ownApplicationWhere(email) },
    select: { personId: true },
  });
  return [...new Set(rows.flatMap((row) => (row.personId ? [row.personId] : [])))];
}

/**
 * Of these people, the ones the roster records this email as a guardian or parent contact for (on any of their roster rows,
 * compared without regard to case).
 */
async function recordedFamilyPersonIds(db: Db, email: string, personIds: string[]): Promise<Set<string>> {
  const match = { email: { equals: email.trim(), mode: "insensitive" as const } };
  const rows = await db.clubRosterMember.findMany({
    where: { personId: { in: personIds }, OR: [{ guardians: { some: match } }, { parents: { some: match } }] },
    select: { personId: true },
  });
  return new Set(rows.flatMap((row) => (row.personId ? [row.personId] : [])));
}

/** The ids of the clubs this account holds a role in right now. */
async function ledClubIds(accountId: string, now: Date): Promise<Set<string>> {
  return new Set((await listDirectedClubs(accountId, now)).map((club) => club.organizationId));
}

function currentYouthWhere(personIds: string[], now: Date): Prisma.ClubRosterMemberWhereInput {
  return {
    clubYear: clubYearFor(now),
    status: "ACTIVE",
    attendeeType: "YOUTH",
    personId: { in: personIds },
    organization: conferenceClubWhere(),
  };
}

/**
 * The current club year's youth whose application link went to this verified email. Empty for an account with no such link.
 * A child in a club the account holds a role in is left out unless the roster records the account's email as that child's
 * guardian or parent.
 */
export async function listFamilyChildren(account: { id: string; verifiedEmail?: string | null }, now = new Date()): Promise<FamilyChild[]> {
  const verifiedEmail = account.verifiedEmail;
  if (!verifiedEmail?.trim()) return [];
  const db = getPrisma();
  const personIds = await familyPersonIds(db, verifiedEmail);
  if (personIds.length === 0) return [];
  const rows = await db.clubRosterMember.findMany({
    where: currentYouthWhere(personIds, now),
    select: { id: true, personId: true, organizationId: true, directContact: true, organization: { select: { name: true } }, person: { select: { firstName: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const led = await ledClubIds(account.id, now);
  const needsRecord = rows.filter((row) => led.has(row.organizationId));
  const recorded = needsRecord.length > 0
    ? await recordedFamilyPersonIds(db, verifiedEmail, needsRecord.flatMap((row) => (row.personId ? [row.personId] : [])))
    : new Set<string>();
  const members = rows.filter((row) => !led.has(row.organizationId) || (row.personId !== null && recorded.has(row.personId)));
  return members.map((member) => ({
    memberId: member.id,
    firstName: member.person?.firstName?.trim() || "Your child",
    club: member.organization.name,
    directContact: member.directContact,
  }));
}

export class FamilyContactError extends Error {
  constructor(readonly code: "NOT_FOUND", message: string) {
    super(message);
  }
}

/**
 * Allows or removes direct contact for one child the account's email received the application for. The change applies to
 * that person's current and later club year rows, so it outlives one year, and records who and when (the account id, never
 * a name). Another family's child is "not found", the same as one that does not exist.
 */
export async function setFamilyDirectContact(
  input: { accountId: string; verifiedEmail: string | null | undefined; memberId: string; allow: boolean },
  now = new Date(),
): Promise<FamilyChild> {
  if (!input.verifiedEmail?.trim()) throw new FamilyContactError("NOT_FOUND", "That child could not be found.");
  const to = directContactForFamilyChoice(input.allow);
  return getPrisma().$transaction(async (tx) => {
    const personIds = await familyPersonIds(tx, input.verifiedEmail!);
    const member = personIds.length === 0 ? null : await tx.clubRosterMember.findFirst({
      where: { id: input.memberId, ...currentYouthWhere(personIds, now) },
      select: { id: true, personId: true, organizationId: true, clubYear: true, directContact: true, organization: { select: { name: true } }, person: { select: { firstName: true } } },
    });
    if (!member?.personId) throw new FamilyContactError("NOT_FOUND", "That child could not be found.");
    if ((await ledClubIds(input.accountId, now)).has(member.organizationId) && !(await recordedFamilyPersonIds(tx, input.verifiedEmail!, [member.personId])).has(member.personId)) {
      throw new FamilyContactError("NOT_FOUND", "That child could not be found.");
    }
    const changed = await tx.clubRosterMember.updateMany({
      where: { personId: member.personId, attendeeType: "YOUTH", status: { not: "REMOVED" }, clubYear: { gte: clubYearFor(now) } },
      data: { directContact: to, directContactChangedAt: now, directContactChangedByAccountId: input.accountId, directContactChangedByUserId: null },
    });
    await writeAuditLog({
      action: "CLUB_ROSTER_DIRECT_CONTACT_CHANGED",
      entityType: "ClubRosterMember",
      entityId: member.id,
      summary: input.allow ? "A family allowed direct contact from the youth director." : "A family removed direct contact from the youth director.",
      // Ids and the states only: no name, email or answer.
      metadata: { organizationId: member.organizationId, clubYear: member.clubYear, actorAttendeeAccountId: input.accountId, changedBy: "FAMILY", from: member.directContact, to, rowsChanged: changed.count },
    }, tx);
    return { memberId: member.id, firstName: member.person?.firstName?.trim() || "Your child", club: member.organization.name, directContact: to };
  });
}
