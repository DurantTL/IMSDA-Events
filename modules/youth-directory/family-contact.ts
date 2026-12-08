import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor, type ClubDirectContact } from "@/modules/club-rosters/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { directContactForFamilyChoice, MEMBERSHIP_APPLICATION_TEMPLATE_KEY } from "@/modules/youth-directory/family-contact-domain";

/**
 * The family side of the youth director contact choice (#1685). Parents have no account link to a roster member, so a
 * family is recognised by the email its membership application private link was sent to: a signed-in attendee whose
 * verified email is that address sees that child (first name and club only) and can allow or remove direct contact.
 * Nothing else about the child is shown: no birth date, grade, school, guardian or health detail.
 */

export type FamilyChild = { memberId: string; firstName: string; club: string; directContact: ClubDirectContact | null };

function ownApplicationWhere(email: string): Prisma.ClubRosterMemberWhereInput {
  const submission = {
    status: "SUBMITTED" as const,
    template: { key: MEMBERSHIP_APPLICATION_TEMPLATE_KEY },
    // Links store the address lower-cased.
    link: { recipientEmail: email.trim().toLowerCase() },
  };
  return { OR: [{ clubFormSubmissions: { some: submission } }, { clubFormRosterActions: { some: submission } }] };
}

function familyChildrenWhere(email: string, now: Date): Prisma.ClubRosterMemberWhereInput {
  return {
    clubYear: clubYearFor(now),
    status: "ACTIVE",
    attendeeType: "YOUTH",
    personId: { not: null },
    organization: conferenceClubWhere(),
    ...ownApplicationWhere(email),
  };
}

/** The current club year's youth whose application link went to this verified email. Empty for an account with no such link. */
export async function listFamilyChildren(verifiedEmail: string | null | undefined, now = new Date()): Promise<FamilyChild[]> {
  if (!verifiedEmail?.trim()) return [];
  const members = await getPrisma().clubRosterMember.findMany({
    where: familyChildrenWhere(verifiedEmail, now),
    select: { id: true, directContact: true, organization: { select: { name: true } }, person: { select: { firstName: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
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
    const member = await tx.clubRosterMember.findFirst({
      where: { id: input.memberId, ...familyChildrenWhere(input.verifiedEmail!, now) },
      select: { id: true, personId: true, organizationId: true, clubYear: true, directContact: true, organization: { select: { name: true } }, person: { select: { firstName: true } } },
    });
    if (!member?.personId) throw new FamilyContactError("NOT_FOUND", "That child could not be found.");
    const changed = await tx.clubRosterMember.updateMany({
      where: { personId: member.personId, status: { not: "REMOVED" }, clubYear: { gte: clubYearFor(now) } },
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
