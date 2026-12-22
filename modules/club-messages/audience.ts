import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { isEmail } from "@/lib/field-validation";
import { formatPersonName } from "@/lib/person-name";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { announcementOptOutFor, normalizeEmailAddress } from "@/modules/communications/email-preferences";
import { loadAnnouncementOptOuts } from "@/modules/communications/email-preferences-repository";
import { findActiveAddressSuppressions } from "@/modules/communications/effective-delivery";
import type { ClubMessageAudience, ClubMessageRecipient, ClubMessageStaffType } from "@/modules/club-messages/domain";

type Client = Pick<PrismaClient, "clubRosterMember" | "emailAnnouncementOptOut" | "emailAddressSuppression"> | Prisma.TransactionClient;

export type ClubMessageAudienceResult = {
  /** One entry per distinct address, in a stable order. Server side only: callers return the count, never this list. */
  recipients: ClubMessageRecipient[];
  /** Distinct valid addresses left out: an opt-out of all announcements or of this club's messages, or an address that cannot receive email. */
  skipped: number;
  /** The addresses behind `skipped`, so a send to several clubs counts a person once. Server side only, like `recipients`. */
  skippedEmails: string[];
  /** The addresses found as a parent or guardian, for the same reason. Server side only. */
  parentEmails: string[];
  /** Of `recipients`, how many were found as a parent or guardian and how many as club staff or an adult (an address found as both counts as a parent). Counts only. */
  groups: { parents: number; staff: number };
};

/** Only these roster member types have a parent or guardian to write to; the rest are adults. */
const PARENT_MEMBER_TYPES = ["YOUTH", "UNDERAGE"] as const;

function cleanEmail(value: string | null | undefined) {
  const email = normalizeEmailAddress(value ?? "");
  return email && isEmail(email) ? email : null;
}

/**
 * Who a message reaches: the active roster of the club's current year. Parents or guardians come from the parent
 * contacts on youth and under-age members (limited to the chosen classes when any are chosen); club staff come from the
 * roster adults' own contact email, or the email on their person record. Each address appears once. People who opted out
 * of all announcements or of this club's messages, and addresses suppressed after a bounce or complaint, are left out and only counted.
 *
 * The roster is read for this club only, by its id; the caller has already checked that the actor leads this club.
 * `audience.unitIds` is the hook for units, which do not exist yet: it is ignored.
 *
 * `options.calendar` (#1999) honours the club's calendar-reminder opt-out instead of its message opt-out, for the family
 * calendar reminders. `options.excludeAnonymized` leaves out every member whose person record was anonymized, so nothing
 * is sent about, or to the guardians of, a person who asked to be forgotten; a member with no person record stays in.
 */
export async function resolveClubMessageAudience(
  client: Client,
  organizationId: string,
  audience: ClubMessageAudience,
  now: Date,
  options: { calendar?: boolean; excludeAnonymized?: boolean } = {},
): Promise<ClubMessageAudienceResult> {
  const staffTypes: ClubMessageStaffType[] = audience.staffTypes.length > 0 ? audience.staffTypes : ["STAFF", "ADULT"];
  const or: Prisma.ClubRosterMemberWhereInput[] = [];
  if (audience.parents) {
    or.push({
      attendeeType: { in: [...PARENT_MEMBER_TYPES] },
      ...(audience.classLevels.length > 0 ? { classLevel: { in: audience.classLevels } } : {}),
      parents: { some: {} },
    });
  }
  if (audience.staff) or.push({ attendeeType: { in: staffTypes } });
  if (or.length === 0) return { recipients: [], skipped: 0, skippedEmails: [], parentEmails: [], groups: { parents: 0, staff: 0 } };

  const members = await client.clubRosterMember.findMany({
    where: {
      organizationId,
      clubYear: clubYearFor(now),
      status: "ACTIVE",
      OR: or,
      ...(options.excludeAnonymized ? { AND: [{ OR: [{ personId: null }, { person: { is: { anonymizedAt: null } } }] }] } : {}),
    },
    orderBy: { id: "asc" },
    select: {
      attendeeType: true,
      person: { select: { firstName: true, lastName: true, normalizedEmail: true } },
      contact: { select: { email: true } },
      parents: { orderBy: { position: "asc" }, select: { name: true, email: true } },
    },
  });

  const found = new Map<string, string>();
  const parentEmails = new Set<string>();
  const add = (email: string | null, name: string, parent = false) => {
    if (email && !found.has(email)) {
      found.set(email, name.trim());
      if (parent) parentEmails.add(email);
    }
  };
  for (const member of members) {
    const isParentType = (PARENT_MEMBER_TYPES as readonly string[]).includes(member.attendeeType);
    if (audience.parents && isParentType) {
      for (const parent of member.parents) add(cleanEmail(parent.email), parent.name, true);
    }
    if (audience.staff && (staffTypes as readonly string[]).includes(member.attendeeType)) {
      const name = member.person ? formatPersonName(member.person) : "";
      add(cleanEmail(member.contact?.email) ?? cleanEmail(member.person?.normalizedEmail), name);
    }
  }
  const emails = [...found.keys()].sort();
  if (emails.length === 0) return { recipients: [], skipped: 0, skippedEmails: [], parentEmails: [], groups: { parents: 0, staff: 0 } };

  // An event-less message honours an opt-out of ALL announcements and this club's own (#2085), nothing else.
  const [optOuts, suppressed] = await Promise.all([
    loadAnnouncementOptOuts(client, emails, "", organizationId, options.calendar === true),
    findActiveAddressSuppressions(client, emails),
  ]);
  const recipients: ClubMessageRecipient[] = [];
  const skippedEmails: string[] = [];
  for (const email of emails) {
    if (announcementOptOutFor(optOuts, email, "", organizationId, options.calendar === true) !== null || suppressed.has(email)) {
      skippedEmails.push(email);
      continue;
    }
    recipients.push({ email, name: found.get(email) ?? "" });
  }
  const parents = recipients.filter((recipient) => parentEmails.has(recipient.email)).length;
  return { recipients, skipped: skippedEmails.length, skippedEmails, parentEmails: [...parentEmails], groups: { parents, staff: recipients.length - parents } };
}
