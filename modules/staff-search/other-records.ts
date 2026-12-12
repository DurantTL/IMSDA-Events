import "server-only";

import { getPrisma } from "@/lib/prisma";
import { everyTermMatches, insensitiveContains } from "@/lib/server-search";
import {
  STAFF_SEARCH_RECORD_SELECTS as select,
  interleaveRecords,
  pageStaffSearchGroup,
  staffSearchTake,
  staffCalendarEntryHref,
  staffClubApplicationHref,
  staffClubFormHref,
  staffClubOrdersHref,
  staffHonorHref,
  staffInformationFormHref,
  staffSearchRecordWhere as where,
  type StaffSearchGroup,
  type StaffSearchPaging,
  type StaffSearchRecord,
} from "@/modules/staff-search/domain";

/**
 * "Other records" in the header search (#2108): information forms, club form templates, honors, calendar entries, new club
 * applications and conference club orders, found by their title or name only. Each kind applies the check of the page it
 * links to, inside its own query, so a kind the viewer cannot open is never read:
 * - System administrators only: information forms (`/admin/information-forms`, general forms) and calendar entries
 *   (`/admin/calendar`).
 * - A system administrator or an active Clubs Administrator (`hasClubsAdministration`): club form templates
 *   (`/admin/club-forms`), the honor catalog (`/admin/honors`), new club applications (`/admin/clubs/applications`) and
 *   conference club orders (`/admin/club-supplies/conference-orders`).
 * Only the title or name is matched: a form's name, an honor's name, an entry's title, an application's proposed club name,
 * an order's club name. Never an answer, response, note, message, description, applicant or director name, or order line. A
 * kind's rows are read only for a viewer who may open its page; a viewer who may open none gets an empty group, no query.
 */

export type OtherRecordsAccess = { systemAdmin: boolean; clubsAdministration: boolean };

export const hasOtherRecordsAccess = (access: OtherRecordsAccess): boolean => access.systemAdmin || access.clubsAdministration;

/** One search word against a title or name column. */
const titleMatches = <K extends string>(field: K) => (term: string) => ({ [field]: insensitiveContains(term) }) as Record<K, ReturnType<typeof insensitiveContains>>;

/** The records for the box. The caller has checked `hasOtherRecordsAccess`; each kind is read only when its page opens for this viewer. */
export async function findOtherRecordsForSearch(terms: string[], access: OtherRecordsAccess, seeAllHref: string, paging: StaffSearchPaging): Promise<StaffSearchGroup<StaffSearchRecord>> {
  const take = staffSearchTake(paging);
  const prisma = getPrisma();
  const { systemAdmin, clubsAdministration } = access;
  const [informationForms, clubForms, honors, entries, applications, orders] = await Promise.all([
    systemAdmin
      ? prisma.informationForm.findMany({
        // The general forms the Information forms page lists; an event's own forms live on the event.
        where: { scope: "GENERAL", eventId: null, ...everyTermMatches(terms, titleMatches("name")) },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take,
        select: select.informationForm,
      })
      : [],
    clubsAdministration
      ? prisma.clubFormTemplate.findMany({
        where: everyTermMatches(terms, titleMatches("name")),
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
        take,
        select: select.clubForm,
      })
      : [],
    clubsAdministration
      ? prisma.honor.findMany({
        where: everyTermMatches(terms, titleMatches("name")),
        orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }],
        take,
        select: select.honor,
      })
      : [],
    systemAdmin
      ? prisma.calendarEntry.findMany({
        // An item gone from its feed is not matched; the Entries list shows past entries only when asked, so the link asks.
        where: { sourceRemovedAt: null, ...everyTermMatches(terms, titleMatches("title")) },
        orderBy: [{ startsOn: "desc" }, { title: "asc" }, { id: "asc" }],
        take,
        select: select.calendarEntry,
      })
      : [],
    clubsAdministration
      ? prisma.newClubApplication.findMany({
        // The proposed club's name; the applicant's and director's names and contacts are never matched or read.
        where: everyTermMatches(terms, titleMatches("clubName")),
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take,
        select: select.clubApplication,
      })
      : [],
    clubsAdministration
      ? prisma.conferenceClubOrder.findMany({
        // Orders carry no number or title; the club that placed one is what staff recognise it by.
        where: { club: { is: everyTermMatches(terms, titleMatches("name")) } },
        orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
        take,
        select: select.clubOrder,
      })
      : [],
  ]);
  const kinds: StaffSearchRecord[][] = [
    informationForms.map((row) => ({ id: row.id, kind: "Information form", title: row.name, where: where.informationForm(row.status), href: staffInformationFormHref(row.id) })),
    clubForms.map((row) => ({ id: row.key, kind: "Club form", title: row.name, where: where.clubForm(row.enabled), href: staffClubFormHref(row.key) })),
    honors.map((row) => ({ id: row.id, kind: "Honor", title: row.name, where: where.honor(row.category, row.isActive), href: staffHonorHref(row.id) })),
    entries.map((row) => ({ id: row.id, kind: "Calendar", title: row.title, where: where.calendarEntry(row.startsOn), href: staffCalendarEntryHref(row.title) })),
    applications.map((row) => ({ id: row.id, kind: "Club application", title: row.clubName, where: where.clubApplication(row.status), href: staffClubApplicationHref(row.id) })),
    orders.map((row) => ({ id: row.id, kind: "Club order", title: row.club.name, where: where.clubOrder(row.status, row.submittedAt), href: staffClubOrdersHref() })),
  ];
  // Each kind is read to the end of the page plus one, so taking turns between kinds gives the same rows on every page.
  return pageStaffSearchGroup(interleaveRecords(kinds), seeAllHref, paging);
}
