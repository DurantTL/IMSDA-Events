import "server-only";

import type { Prisma } from "@prisma/client";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { containsAnyOf, everyTermMatches, insensitiveContains, insensitiveStartsWith } from "@/lib/server-search";
import { campHeritageEventWhere, hasActiveClubsAdministratorGrant, hasActiveYouthAdministratorGrant, clubsAdministratorPermissions, youthAdministratorPermissions, isCampHeritageEvent } from "@/modules/access/club-event-access";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";
import { eventPermissions, isKitchenWithoutEventView, kitchenCountsPath, rolePermissions, type EventPermission, type EventRole } from "@/modules/access/permissions";
import { findOtherRecordsForSearch, hasOtherRecordsAccess } from "@/modules/staff-search/other-records";
import { eventAccessFilter } from "@/modules/events/repository";
import { outstandingFigures, settlementLabel, settlementStatus } from "@/modules/invoices/delivery-domain";
import { moneyToCents } from "@/modules/payments/square-domain";
import { clubYearFor, staffClubYearView } from "@/modules/club-rosters/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { clubPeopleWhere, mergePeopleCandidates, type PeopleCandidate } from "@/modules/system-admin/people-directory-model";
import {
  STAFF_SEARCH_ATTENDEE_SELECT,
  STAFF_SEARCH_INVOICE_NUMBER_MIN_CHARACTERS,
  STAFF_SEARCH_INVOICE_SELECT,
  STAFF_SEARCH_PAYMENT_SELECT,
  STAFF_SEARCH_CODE_MIN_CHARACTERS,
  STAFF_SEARCH_DROPDOWN_PAGING,
  STAFF_SEARCH_MEMBER_SELECT,
  attendeeSearchStatuses,
  cleanStaffSearchQuery,
  clubMemberTermsAllowed,
  emptyStaffSearchResult,
  staffAttendeeOpenHref,
  staffChurchHref,
  staffInvoiceHref,
  staffPaymentHref,
  staffSearchMoneyTermsAllowed,
  staffSearchPaymentState,
  staffClubHref,
  staffClubMemberOpenHref,
  staffPersonHref,
  staffSearchAttendeeStatus,
  staffSearchMemberType,
  staffSearchTermsAllowed,
  pageStaffSearchGroup,
  staffSearchSeeAllHref,
  staffSearchGroupKeys,
  staffSearchTake,
  staffSearchTerms,
  yearRange,
  type StaffSearchAttendee,
  type StaffSearchGroupKey,
  type StaffSearchPaging,
  type StaffSearchClubMember,
  type StaffSearchGroup,
  type StaffSearchMoney,
  type StaffSearchRecord,
  type StaffSearchPerson,
  type StaffSearchResult,
} from "@/modules/staff-search/domain";

/**
 * Staff record search (#1837): clubs, events, churches and people for the header search box.
 *
 * Each group applies the permission of the page its result opens, on the server and inside the query, so a record the
 * viewer may not open is never read, let alone sent:
 * - Clubs: the staff club page opens for a system administrator or an active Clubs Administrator (`hasClubsAdministration`).
 * - Events: the same filter the event lists use (`eventAccessFilter`): everything for a system administrator, else the
 *   events the account has an active assignment on, plus club events for an active Clubs Administrator. Archived events
 *   and the hidden billing container are left out. The link is the one `resolveEventContext` would open for that
 *   account: the event overview, or Kitchen counts for kitchen staff, who lack the event view.
 * - Churches: every church page and the Clubs and churches directory are for system administrators only, so only they
 *   get churches, and the link is that directory filtered to the church.
 * - People (#1854): the rule of Staff and access (`resolvePeopleViewer`). A system administrator searches every staff login
 *   and website account; an active Clubs Administrator only club people (`clubPeopleWhere`, put inside the query for both
 *   tables, as `findPeople` does). Anyone else gets an empty group and no people query is run. A staff login and its linked
 *   website account are one row. Only the name (the email when there is none), the kind and the link are returned.
 *
 * - Club members (#2105): people on club rosters, who mostly have no account. A system administrator or an active Clubs
 *   Administrator (the roles that open every staff club page) searches every club's current roster; an active Youth Admin only
 *   the youth the Youth directory lists (`youthRosterWhere`); anyone else gets an empty group and no roster query runs. Each
 *   search word needs 3 letters. Only the name, club and member type are selected; the link goes through an audited open
 *   route. Past members are included only when the search asks (`includePast`), never for a Youth Admin.
 *
 * - Attendees (#2106): people on event registrations, across events. Visible exactly where the event's People page opens
 *   (`VIEW_SENSITIVE_DATA` on the event, as `resolveEventContext` computes it): a system administrator on every event that
 *   is not archived; anyone else on events where an ACTIVE assignment holds it (a role that carries it, or an extra grant);
 *   an active Clubs Administrator also on club events (they hold the Event Admin set there). The rule is one Prisma filter on
 *   the event (`attendeeEventScope`), so an event the viewer cannot open is never read; a viewer with no such assignment gets
 *   an empty group and no registration query runs. Each search word needs 3 letters. A word matches the person's first or
 *   last name, or the start of the registration's confirmation code (never the middle). Drafts and anonymised people are never
 *   found; cancelled registrations only when the search asks (`includeCancelled`). Only the name, event, dates, status word and
 *   link are selected; the link goes through an audited open route.
 *
 * - Money (#2107): invoices and payments, across events. Visible exactly where the event's Finance pages open
 *   (`MANAGE_FINANCE` on the event; Invoices, Payments and Owed by churches all check it): a system administrator on every
 *   event that is not archived; anyone else on events where an ACTIVE assignment holds it (a role that carries it, an
 *   extra grant); an active Clubs Administrator also on club events. One Prisma filter on the event
 *   (`eventScopeForPermission`); a viewer with no such assignment gets an empty group and no money query runs. The hidden
 *   billing container (conference club orders) is left out, like every other group. Invoices are the finalized ones the
 *   Invoices page lists (deferred and church invoices follow the same permission). A word matches the start of the invoice
 *   number (4 or more characters, never the middle), or the billed party's name; a payment matches the start of its
 *   registration's confirmation code (6 or more characters, the code the Finance page shows) or the account holder's name.
 *   Names need a word of 3 letters, and every word must match. Processor references are never matched. Only the number,
 *   amount, state word, payer, event and link are returned.
 *
 * - Other records (#2108): information forms, club form templates, honors, calendar entries, new club applications and conference
 *   club orders, by title or name only (`other-records.ts` lists each kind's page and rule). System administrators only: information
 *   forms and calendar entries; a system administrator or an active Clubs Administrator: club forms, honors, applications and
 *   orders. The check is inside each query, and a viewer who opens none gets an empty group and no read. Never answers, responses,
 *   notes, messages, descriptions, an applicant's name or contact, or order lines.
 *
 * - Full results page (#2109): `/search` calls this same function for the same viewer. `visibleStaffSearchGroups` lists the groups
 *   the viewer may search (the filter chips), `groups` reads only the chosen ones, and `paging` skips and limits each group. Every
 *   read takes rows up to the end of the page plus one, so a group that merges two tables (people, money, other records) pages
 *   in step and "is there a next page" needs no count. Every group's "See all results" is that page with the group chosen.
 *
 * Only the fields shown are selected. A club's director name is used to match and is never selected.
 */

type Viewer = { id: string; globalRole?: string | null };

/** The paging every read here takes: the dropdown's first five, or a page of the full results page (#2109). Each read takes the rows up to the end of the page plus one, so a merged group (people, money, other records) pages in step. */
const group = pageStaffSearchGroup;

function clubTermMatches(term: string, now: Date): Prisma.OrganizationWhereInput {
  const contains = insensitiveContains(term);
  return {
    OR: [
      { name: contains },
      { city: contains },
      { parentOrganization: { is: { name: contains } } },
      {
        // The club's current director, by name. Used to match only.
        directorGrants: {
          some: {
            role: "DIRECTOR",
            revokedAt: null,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
            attendeeAccount: { OR: [{ displayName: contains }, { firstName: contains }, { lastName: contains }] },
          },
        },
      },
    ],
  };
}

function eventTermMatches(term: string): Prisma.EventWhereInput {
  const year = yearRange(term);
  return { OR: [{ name: insensitiveContains(term) }, ...(year ? [{ startsAt: year }] : [])] };
}

function churchTermMatches(term: string): Prisma.OrganizationWhereInput {
  const contains = insensitiveContains(term);
  return { OR: [{ name: contains }, { city: contains }] };
}

function personTermMatches(term: string) {
  return containsAnyOf(["displayName", "email"], term);
}

/** People for the box: both tables read under the viewer's filter, linked pairs merged, cut to the limit. */
async function findPeopleForSearch(terms: string[], scope: "full" | "clubs", now: Date, seeAllHref: string | null, paging: StaffSearchPaging): Promise<StaffSearchGroup<StaffSearchPerson>> {
  const take = staffSearchTake(paging);
  const prisma = getPrisma();
  const club = scope === "full" ? null : clubPeopleWhere(now);
  const text = everyTermMatches(terms, personTermMatches);
  const within = (clubWhere: object | undefined) => (clubWhere ? { AND: [clubWhere, text] } : text);
  const orderBy = [{ displayName: "asc" as const }, { email: "asc" as const }];
  const [users, accounts] = await Promise.all([
    prisma.user.findMany({
      where: within(club?.staff),
      orderBy,
      take,
      select: { id: true, email: true, displayName: true, attendeeAccountId: true },
    }),
    prisma.attendeeAccount.findMany({
      where: within(club?.account),
      orderBy,
      take,
      select: { id: true, email: true, displayName: true, linkedUser: { select: { id: true } } },
    }),
  ]);
  const staff: PeopleCandidate[] = users.map((user) => ({ kind: "staff", id: user.id, name: user.displayName, email: user.email, linkedId: user.attendeeAccountId }));
  const website: PeopleCandidate[] = accounts.map((account) => ({ kind: "account", id: account.id, name: account.displayName, email: account.email, linkedId: account.linkedUser?.id ?? null }));
  const people = mergePeopleCandidates(staff, website).map((person): StaffSearchPerson => ({
    id: person.staffId ?? person.accountId ?? person.key,
    name: person.name.trim() || person.email,
    kind: person.staffId && person.accountId ? "Staff login and website account" : person.staffId ? "Staff login" : "Website account",
    href: staffPersonHref(person),
  }));
  return group(people, seeAllHref, paging);
}

export type MemberScope = "full" | "youth";

/** Which roster rows this viewer may open from search: all (system administrator, Clubs Administrator), youth only (Youth Admin), or none. Read from the database. */
export async function resolveMemberSearchScope(user: Viewer, clubsAdministrator?: boolean): Promise<MemberScope | null> {
  if (user.globalRole === "SYSTEM_ADMIN") return "full";
  if (clubsAdministrator ?? await hasActiveClubsAdministratorGrant(user.id)) return "full";
  return (await hasActiveYouthAdministratorGrant(user.id)) ? "youth" : null;
}

/**
 * The roster rows a scope may open, as one Prisma filter put inside the query. Youth scope is exactly the Youth
 * directory's rows (`listYouthDirectoryRows`): active youth of an active conference club, this club year, never past members.
 */
export function memberScopeWhere(scope: MemberScope, now: Date, includePast: boolean): Prisma.ClubRosterMemberWhereInput {
  if (scope === "youth") return { clubYear: clubYearFor(now), status: "ACTIVE", attendeeType: "YOUTH", organization: conferenceClubWhere() };
  return {
    organization: { type: "CLUB" },
    attendeeType: { in: ["YOUTH", "STAFF", "ADULT"] },
    // Past members: only the club years the staff club page offers, so a result always opens on its row.
    ...(includePast ? { status: { in: ["ACTIVE", "INACTIVE"] }, clubYear: { in: staffClubYearView(undefined, now).choices } } : { clubYear: clubYearFor(now), status: "ACTIVE" }),
  };
}

function memberTermMatches(term: string): Prisma.ClubRosterMemberWhereInput {
  const contains = insensitiveContains(term);
  return { person: { is: { anonymizedAt: null, OR: [{ firstName: contains }, { lastName: contains }] } } };
}

/** Club members for the box. The caller has already checked the scope and the 3-letter minimum. */
async function findClubMembersForSearch(terms: string[], scope: MemberScope, now: Date, includePast: boolean, seeAllHref: string, paging: StaffSearchPaging): Promise<StaffSearchGroup<StaffSearchClubMember>> {
  const rows = await getPrisma().clubRosterMember.findMany({
    where: { AND: [memberScopeWhere(scope, now, includePast), ...terms.map(memberTermMatches)] },
    orderBy: [{ person: { lastName: "asc" } }, { person: { firstName: "asc" } }, { id: "asc" }],
    take: staffSearchTake(paging),
    select: STAFF_SEARCH_MEMBER_SELECT,
  });
  const members = rows.map((row): StaffSearchClubMember => ({
    id: row.id,
    name: formatPersonName({ firstName: row.person?.firstName ?? "", lastName: row.person?.lastName ?? "" }),
    clubId: row.organization.id,
    club: row.organization.name,
    memberType: staffSearchMemberType({ attendeeType: row.attendeeType, clubKind: row.organization.clubKind }),
    href: staffClubMemberOpenHref(row.id),
  }));
  // The full results page (#2109) lists the rest; it applies the same roster scope.
  return group(members, seeAllHref, paging);
}

/** `youthAdministrator` (optional, false when left out) adds every event held at Camp Heritage, as an Event Admin. */
export type AttendeeAccess = { userId: string; systemAdmin: boolean; clubsAdministrator: boolean; youthAdministrator?: boolean; unionAdministrator?: boolean };

/** The roles whose permission set includes `permission`, read from `rolePermissions` (never a hard-coded list). */
export const rolesWithPermission = (permission: EventPermission): EventRole[] => (Object.keys(rolePermissions) as EventRole[]).filter((role) => rolePermissions[role].includes(permission));

/** The roles whose permission set includes `VIEW_SENSITIVE_DATA` (what the People page needs). */
export const rolesThatViewPeople = rolesWithPermission("VIEW_SENSITIVE_DATA");

/** The roles whose permission set includes `MANAGE_FINANCE` (what the Finance pages need). */
export const rolesThatManageFinance = rolesWithPermission("MANAGE_FINANCE");

/** The active membership rows that hold `permission`: through a role that carries it, or an extra grant. */
const membershipHolding = (permission: EventPermission) => ({
  status: "ACTIVE" as const,
  OR: [{ role: { in: rolesWithPermission(permission) } }, { permissions: { has: permission } }],
});

/**
 * The events on which this viewer holds `permission`, as one filter on the event. It mirrors `resolveEventContext`: a
 * system administrator holds every permission; anyone else needs an ACTIVE membership whose role or extra grants include
 * it, and an active Clubs Administrator is raised to Event Admin (which holds every permission a search needs) on club
 * events. Archived events and the hidden billing container are always left out.
 */
export function eventScopeForPermission(access: AttendeeAccess, permission: EventPermission): Prisma.EventWhereInput {
  const base = { archivedAt: null, isBillingContainer: false };
  if (access.systemAdmin || access.unionAdministrator) return base;
  const viaMembership: Prisma.EventWhereInput = { memberships: { some: { userId: access.userId, ...membershipHolding(permission) } } };
  return { ...base, OR: [viaMembership, ...(access.clubsAdministrator ? [{ audience: "CLUB" as const }] : []), ...(access.youthAdministrator ? [campHeritageEventWhere] : [])] };
}

/** The events whose registrations this viewer may search: where the People page opens. */
export const attendeeEventScope = (access: AttendeeAccess): Prisma.EventWhereInput => eventScopeForPermission(access, "VIEW_SENSITIVE_DATA");

/** One search word against an attendee: the person's first or last name, or (6 or more characters) the start of the confirmation code. */
function attendeeTermMatches(term: string): Prisma.RegistrationAttendeeWhereInput {
  const contains = insensitiveContains(term);
  return {
    OR: [
      { person: { is: { firstName: contains } } },
      { person: { is: { lastName: contains } } },
      ...(term.length >= STAFF_SEARCH_CODE_MIN_CHARACTERS ? [{ registration: { is: { confirmationCode: insensitiveStartsWith(term) } } }] : []),
    ],
  };
}

/** The attendee rows a viewer may open from search: the event scope, real registrations, and not anonymised people. */
export function attendeeSearchWhere(access: AttendeeAccess, includeCancelled: boolean): Prisma.RegistrationAttendeeWhereInput {
  return {
    event: { is: attendeeEventScope(access) },
    person: { is: { anonymizedAt: null } },
    registration: { is: { status: { in: attendeeSearchStatuses(includeCancelled) } } },
  };
}

/** Whether any open (not archived) event is held at Camp Heritage. */
async function hasCampHeritageEventToSearch(): Promise<boolean> {
  const found = await getPrisma().event.findFirst({ where: { archivedAt: null, isBillingContainer: false, ...campHeritageEventWhere }, select: { id: true } });
  return Boolean(found);
}

/** Whether this viewer holds `permission` on any event at all, checked cheaply so a viewer with none triggers no search query. */
export async function hasEventPermissionSearchAccess(access: AttendeeAccess, permission: EventPermission): Promise<boolean> {
  if (access.systemAdmin || access.clubsAdministrator || access.unionAdministrator) return true;
  // A Youth Admin holds every permission a search needs on events held at Camp Heritage: cheap check that one exists.
  if (access.youthAdministrator && await hasCampHeritageEventToSearch()) return true;
  const found = await getPrisma().eventMembership.findFirst({
    where: { userId: access.userId, ...membershipHolding(permission), event: { archivedAt: null, isBillingContainer: false } },
    select: { id: true },
  });
  return Boolean(found);
}

/** Whether this viewer may open any event's People page from search. */
export const hasAttendeeSearchAccess = (access: AttendeeAccess): Promise<boolean> => hasEventPermissionSearchAccess(access, "VIEW_SENSITIVE_DATA");

/** Attendees for the box. The caller has already checked the access and the 3-letter minimum. */
async function findAttendeesForSearch(terms: string[], access: AttendeeAccess, includeCancelled: boolean, seeAllHref: string, paging: StaffSearchPaging): Promise<StaffSearchGroup<StaffSearchAttendee>> {
  const rows = await getPrisma().registrationAttendee.findMany({
    where: { AND: [attendeeSearchWhere(access, includeCancelled), ...terms.map(attendeeTermMatches)] },
    orderBy: [{ person: { lastName: "asc" } }, { person: { firstName: "asc" } }, { id: "asc" }],
    take: staffSearchTake(paging),
    select: STAFF_SEARCH_ATTENDEE_SELECT,
  });
  const attendees = rows.map((row): StaffSearchAttendee => ({
    id: row.id,
    name: formatPersonName({ firstName: row.person.firstName, lastName: row.person.lastName }),
    registrationId: row.registration.id,
    eventId: row.event.id,
    eventName: row.event.name,
    startsAt: row.event.startsAt.toISOString(),
    endsAt: row.event.endsAt.toISOString(),
    timezone: row.event.timezone,
    status: staffSearchAttendeeStatus(row.registration.status),
    href: staffAttendeeOpenHref(row.id),
  }));
  return group(attendees, seeAllHref, paging);
}

/** One search word against an invoice: the start of its number (4 or more characters), or the billed party's name when names may be searched. */
function invoiceTermMatches(term: string, names: boolean): Prisma.InvoiceWhereInput | null {
  const live = { status: "FINALIZED" as const };
  const conditions: Prisma.InvoiceWhereInput[] = [
    ...(names ? [{ versions: { some: { ...live, OR: [{ organizationName: insensitiveContains(term) }, { groupTitle: insensitiveContains(term) }] } } }] : []),
    ...(term.length >= STAFF_SEARCH_INVOICE_NUMBER_MIN_CHARACTERS
      ? [{ baseNumber: insensitiveStartsWith(term) }, { versions: { some: { ...live, number: insensitiveStartsWith(term) } } }]
      : []),
  ];
  return conditions.length > 0 ? { OR: conditions } : null;
}

/** One search word against a payment: the start of the registration's confirmation code (6 or more characters), or the account holder's name when names may be searched. */
function paymentTermMatches(term: string, names: boolean): Prisma.PaymentWhereInput | null {
  const contains = insensitiveContains(term);
  const conditions: Prisma.PaymentWhereInput[] = [
    ...(names ? [{ registration: { is: { accountHolderPerson: { is: { OR: [{ firstName: contains }, { lastName: contains }] } } } } }] : []),
    ...(term.length >= STAFF_SEARCH_CODE_MIN_CHARACTERS ? [{ registration: { is: { confirmationCode: insensitiveStartsWith(term) } } }] : []),
  ];
  return conditions.length > 0 ? { OR: conditions } : null;
}

/** The invoices a viewer may open from search: the event scope, and only invoices that have a finalized version (a number). */
export function invoiceSearchWhere(access: AttendeeAccess): Prisma.InvoiceWhereInput {
  return { event: { is: eventScopeForPermission(access, "MANAGE_FINANCE") }, baseNumber: { not: null }, versions: { some: { status: "FINALIZED" } } };
}

/** The payments a viewer may open from search: the event scope, succeeded payments (what the Finance page lists), not anonymised holders. */
export function paymentSearchWhere(access: AttendeeAccess): Prisma.PaymentWhereInput {
  return {
    event: { is: eventScopeForPermission(access, "MANAGE_FINANCE") },
    status: "SUCCEEDED",
    registration: { is: { status: { in: attendeeSearchStatuses(true) }, accountHolderPerson: { is: { anonymizedAt: null } } } },
  };
}

/** Invoices and payments for the box. The caller has already checked the access. A word no field can take (too short) matches nothing. */
async function findMoneyForSearch(terms: string[], access: AttendeeAccess, seeAllHref: string, paging: StaffSearchPaging): Promise<StaffSearchGroup<StaffSearchMoney>> {
  const take = staffSearchTake(paging);
  const names = staffSearchTermsAllowed(terms);
  const invoiceTerms = terms.map((term) => invoiceTermMatches(term, names));
  const paymentTerms = terms.map((term) => paymentTermMatches(term, names));
  const prisma = getPrisma();
  const [invoices, payments] = await Promise.all([
    invoiceTerms.every((match) => match)
      ? prisma.invoice.findMany({
        where: { AND: [invoiceSearchWhere(access), ...invoiceTerms.flatMap((match) => (match ? [match] : []))] },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take,
        select: STAFF_SEARCH_INVOICE_SELECT,
      })
      : Promise.resolve([]),
    paymentTerms.every((match) => match)
      ? prisma.payment.findMany({
        where: { AND: [paymentSearchWhere(access), ...paymentTerms.flatMap((match) => (match ? [match] : []))] },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take,
        select: STAFF_SEARCH_PAYMENT_SELECT,
      })
      : Promise.resolve([]),
  ]);
  const rows: { createdAt: Date; item: StaffSearchMoney }[] = [
    ...invoices.flatMap((invoice) => {
      const live = invoice.versions[0];
      if (!live?.number) return [];
      const figures = outstandingFigures(live.amountDueCents, invoice.payments);
      return [{
        createdAt: invoice.createdAt,
        item: {
          id: invoice.id,
          kind: "Invoice" as const,
          number: live.number,
          amountCents: live.amountDueCents,
          state: settlementLabel(settlementStatus(figures)),
          payer: live.groupTitle,
          eventId: invoice.event.id,
          eventName: invoice.event.name,
          href: staffInvoiceHref(invoice.id, invoice.event.id),
        },
      }];
    }),
    ...payments.map((payment) => {
      const amountCents = moneyToCents(payment.amount);
      const refundedCents = payment.refunds.reduce((total, refund) => total + moneyToCents(refund.amount), 0);
      return {
        createdAt: payment.createdAt,
        item: {
          id: payment.id,
          kind: "Payment" as const,
          number: payment.registration.confirmationCode,
          amountCents,
          state: staffSearchPaymentState(amountCents, refundedCents),
          payer: formatPersonName({ firstName: payment.registration.accountHolderPerson.firstName, lastName: payment.registration.accountHolderPerson.lastName }),
          eventId: payment.event.id,
          eventName: payment.event.name,
          href: staffPaymentHref(payment.event.id, payment.registration.id),
        },
      };
    }),
  ];
  rows.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  return group(rows.slice(0, take).map((row) => row.item), seeAllHref, paging);
}

/** The permissions this account holds on an event, as `resolveEventContext` computes them. */
function permissionsOnEvent(input: {
  systemAdmin: boolean;
  clubsAdministrator: boolean;
  /** An active Youth Admin on an event held at Camp Heritage. */
  youthAtCampHeritage?: boolean;
  /** An active Union Admin (#2365): Event Admin on every event. */
  unionAdministrator?: boolean;
  audience: string;
  membership: { role: keyof typeof rolePermissions; status: string; permissions: readonly EventPermission[] } | null;
}): EventPermission[] {
  if (input.systemAdmin) return [...eventPermissions];
  const active = input.membership?.status === "ACTIVE" ? input.membership : null;
  const extra = active?.permissions ?? [];
  if (input.youthAtCampHeritage) return youthAdministratorPermissions(extra);
  if (input.unionAdministrator) return clubsAdministratorPermissions(extra);
  if (input.clubsAdministrator && input.audience === "CLUB") return clubsAdministratorPermissions(extra);
  return active ? [...new Set([...rolePermissions[active.role], ...extra])] : [];
}

export type StaffSearchOptions = {
  includePast?: boolean;
  includeCancelled?: boolean;
  /** Read only these groups (the full results page, #2109); the others come back empty and run no query. Left out: every group, as the header search does. */
  groups?: readonly StaffSearchGroupKey[];
  /** Which records of each group to read; the dropdown's first five when left out. */
  paging?: StaffSearchPaging;
};

/**
 * The groups this viewer may search at all, in the order the results page lists its chips (#2109). Every group is gated by the
 * same check `searchStaffRecords` makes before it reads, so a group listed here can return records and a group left out never
 * can: no chip is shown for a group that would always be empty. Cheap: a few grant lookups, no record is read.
 */
export async function visibleStaffSearchGroups(user: Viewer): Promise<StaffSearchGroupKey[]> {
  const systemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const clubsAdministrator = await hasActiveClubsAdministratorGrant(user.id);
  const youthAdministrator = await hasActiveYouthAdministratorGrant(user.id);
  const unionAdministrator = !systemAdmin && (await hasActiveUnionAdministratorGrant(user.id));
  const clubsAdministration = systemAdmin || clubsAdministrator;
  const access: AttendeeAccess = { userId: user.id, systemAdmin, clubsAdministrator, youthAdministrator, unionAdministrator };
  const [memberScope, attendees, money, assigned] = await Promise.all([
    resolveMemberSearchScope(user, clubsAdministrator),
    hasAttendeeSearchAccess(access),
    hasEventPermissionSearchAccess(access, "MANAGE_FINANCE"),
    // Events: an account with no active assignment (and no administration) matches no event, as `eventAccessFilter` decides.
    systemAdmin || clubsAdministrator
      ? Promise.resolve(true)
      : getPrisma().eventMembership.findFirst({ where: { userId: user.id, status: "ACTIVE", event: { archivedAt: null, isBillingContainer: false } }, select: { id: true } }).then(Boolean).then((own) => own || (youthAdministrator && hasCampHeritageEventToSearch())),
  ]);
  const visible: Record<StaffSearchGroupKey, boolean> = {
    people: systemAdmin || clubsAdministrator,
    members: memberScope !== null,
    attendees,
    clubs: clubsAdministration,
    events: assigned,
    churches: systemAdmin,
    money,
    records: hasOtherRecordsAccess({ systemAdmin, clubsAdministration }),
  };
  return staffSearchGroupKeys.filter((key) => visible[key]);
}

export async function searchStaffRecords(user: Viewer, rawQuery: string | null | undefined, now = new Date(), options: StaffSearchOptions = {}): Promise<StaffSearchResult> {
  const query = cleanStaffSearchQuery(rawQuery);
  const terms = staffSearchTerms(query);
  if (terms.length === 0) return emptyStaffSearchResult();

  const paging = options.paging ?? STAFF_SEARCH_DROPDOWN_PAGING;
  const take = staffSearchTake(paging);
  const wants = (key: StaffSearchGroupKey) => !options.groups || options.groups.includes(key);
  const prisma = getPrisma();
  const systemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const clubsAdministrator = await hasActiveClubsAdministratorGrant(user.id);
  const youthAdministrator = await hasActiveYouthAdministratorGrant(user.id);
  const unionAdministrator = !systemAdmin && (await hasActiveUnionAdministratorGrant(user.id));
  const clubsAdministration = systemAdmin || clubsAdministrator;
  // Every group's "See all results" is the full results page with that group chosen; the page applies the same checks.
  const seeAll = (key: StaffSearchGroupKey) => staffSearchSeeAllHref({ group: key, query });
  const empty = <T,>() => group<T>([], null);

  const peopleScope = systemAdmin ? "full" : clubsAdministrator ? "clubs" : null;
  // The roster is read only for a viewer with a scope and words of 3 letters or more; the grant lookups wait for the words.
  const memberScope = wants("members") && clubMemberTermsAllowed(terms) ? await resolveMemberSearchScope(user, clubsAdministrator) : null;
  // Attendees (#2106): the same 3-letter minimum, and a viewer with no access to any event's People page triggers no read.
  const attendeeAccess: AttendeeAccess = { userId: user.id, systemAdmin, clubsAdministrator, youthAdministrator, unionAdministrator };
  const [clubs, events, churches, people, members, attendees, money, records] = await Promise.all([
    wants("clubs") && clubsAdministration
      ? prisma.organization.findMany({
        where: { type: "CLUB", ...everyTermMatches(terms, (term) => clubTermMatches(term, now)) },
        orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }],
        take,
        select: { id: true, name: true, city: true, isActive: true, parentOrganization: { select: { name: true } } },
      })
      : Promise.resolve([]),
    // `eventAccessFilter` is the one rule the event lists use; an account with no access gets a filter that matches nothing it holds.
    wants("events")
      ? eventAccessFilter(user.id, systemAdmin, "include").then((access) => prisma.event.findMany({
        where: { AND: [access, { archivedAt: null, isBillingContainer: false }, ...terms.map(eventTermMatches)] },
        orderBy: [{ startsAt: "desc" }, { name: "asc" }, { id: "asc" }],
        take,
        select: {
          id: true,
          name: true,
          startsAt: true,
          endsAt: true,
          timezone: true,
          audience: true,
          location: true,
          mapSiteOrganization: { select: { name: true, type: true } },
          lodging: { select: { property: { select: { key: true } } } },
          memberships: { where: { userId: user.id }, select: { role: true, status: true, permissions: true } },
        },
      }))
      : Promise.resolve([]),
    wants("churches") && systemAdmin
      ? prisma.organization.findMany({
        where: { type: "CHURCH", ...everyTermMatches(terms, churchTermMatches) },
        orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }],
        take,
        select: { id: true, name: true, city: true },
      })
      : Promise.resolve([]),
    // No people query at all for anyone who has no Staff and access.
    wants("people") && peopleScope ? findPeopleForSearch(terms, peopleScope, now, seeAll("people"), paging) : Promise.resolve(empty<StaffSearchPerson>()),
    memberScope ? findClubMembersForSearch(terms, memberScope, now, Boolean(options.includePast), seeAll("members"), paging) : Promise.resolve(empty<StaffSearchClubMember>()),
    wants("attendees") && staffSearchTermsAllowed(terms) ? hasAttendeeSearchAccess(attendeeAccess).then((allowed) => (allowed ? findAttendeesForSearch(terms, attendeeAccess, Boolean(options.includeCancelled), seeAll("attendees"), paging) : empty<StaffSearchAttendee>())) : Promise.resolve(empty<StaffSearchAttendee>()),
    // Money (#2107): a viewer with no Finance access to any event triggers no invoice or payment read; the words are checked inside.
    wants("money") && staffSearchMoneyTermsAllowed(terms) ? hasEventPermissionSearchAccess(attendeeAccess, "MANAGE_FINANCE").then((allowed) => (allowed ? findMoneyForSearch(terms, attendeeAccess, seeAll("money"), paging) : empty<StaffSearchMoney>())) : Promise.resolve(empty<StaffSearchMoney>()),
    // Other records (#2108): each kind checks its own page's rule inside; a viewer who opens none of the pages triggers no read.
    wants("records") && hasOtherRecordsAccess({ systemAdmin, clubsAdministration }) ? findOtherRecordsForSearch(terms, { systemAdmin, clubsAdministration }, seeAll("records"), paging) : Promise.resolve(empty<StaffSearchRecord>()),
  ]);

  // The page is cut from the rows as read, then the events this viewer cannot open are dropped, so "more" and every page's start
  // follow the database rows and a dropped event can never hide the next page.
  const eventsMore = events.length > paging.offset + paging.limit;
  const eventRows = events.slice(paging.offset, paging.offset + paging.limit).flatMap((event) => {
    const permissions = permissionsOnEvent({ systemAdmin, clubsAdministrator, unionAdministrator, youthAtCampHeritage: youthAdministrator && isCampHeritageEvent(event), audience: event.audience, membership: event.memberships[0] ?? null });
    const id = encodeURIComponent(event.id);
    const href = permissions.includes("VIEW_EVENT")
      ? `/overview?event=${id}`
      : isKitchenWithoutEventView(permissions) ? `${kitchenCountsPath}?event=${id}` : null;
    return href
      ? [{ id: event.id, name: event.name, startsAt: event.startsAt.toISOString(), endsAt: event.endsAt.toISOString(), timezone: event.timezone, href }]
      : [];
  });

  return {
    query,
    clubs: group(clubs.map((club) => ({ id: club.id, name: club.name, city: club.city, sponsoringChurch: club.parentOrganization?.name ?? null, isActive: club.isActive, href: staffClubHref(club.id) })), seeAll("clubs"), paging),
    events: { items: eventRows, more: eventsMore, seeAllHref: eventsMore ? seeAll("events") : null },
    churches: group(churches.map((church) => ({ id: church.id, name: church.name, city: church.city, href: staffChurchHref(church.name) })), seeAll("churches"), paging),
    people,
    members,
    attendees,
    money,
    records,
  };
}
