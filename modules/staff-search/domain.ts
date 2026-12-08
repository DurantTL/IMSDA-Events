import { searchTerms as splitSearchTerms } from "@/lib/server-search";
import { honorCategoryLabels, type HonorCategory } from "@/modules/honors/domain";
import { registrationStatusWord } from "@/modules/registrations/status-words";

/**
 * Staff record search (#1837), pure parts: limits, the query, and the shapes the header search shows. No database,
 * no authorization: who may see which group is decided in `service.ts`, next to the read.
 */

/** Most records shown in each group; one more is read to know whether "See all results" is needed. */
export const STAFF_SEARCH_GROUP_LIMIT = 5;
/** Records on one page of the full results page (#2109) when one group is chosen. */
export const STAFF_SEARCH_PAGE_SIZE = 25;
/** The furthest page the results page offers: each group is read from its start to the end of the page, so the depth is capped. */
export const STAFF_SEARCH_MAX_PAGE = 20;

/** Which records of a group to show: skip `offset`, show `limit`. The dropdown is `{ offset: 0, limit: STAFF_SEARCH_GROUP_LIMIT }`. */
export type StaffSearchPaging = { offset: number; limit: number };
export const STAFF_SEARCH_DROPDOWN_PAGING: StaffSearchPaging = { offset: 0, limit: STAFF_SEARCH_GROUP_LIMIT };

/** How many rows a read takes to know the page and whether another page follows (one more than the page ends at). */
export const staffSearchTake = (paging: StaffSearchPaging): number => paging.offset + paging.limit + 1;

/** The paging for a 1-based page of the results page. A bad or out-of-range page is page 1 or the last page offered. */
export function staffSearchPagingForPage(rawPage: string | number | null | undefined): StaffSearchPaging & { page: number } {
  const number = typeof rawPage === "number" ? rawPage : Number(rawPage);
  const page = Number.isInteger(number) ? Math.min(Math.max(1, number), STAFF_SEARCH_MAX_PAGE) : 1;
  return { page, offset: (page - 1) * STAFF_SEARCH_PAGE_SIZE, limit: STAFF_SEARCH_PAGE_SIZE };
}

/** One group from rows read up to `staffSearchTake(paging)`: the rows of the page, and whether another follows. */
export function pageStaffSearchGroup<T>(rows: readonly T[], seeAllHref: string | null, paging: StaffSearchPaging = STAFF_SEARCH_DROPDOWN_PAGING): StaffSearchGroup<T> {
  const more = rows.length > paging.offset + paging.limit;
  return { items: rows.slice(paging.offset, paging.offset + paging.limit), more, seeAllHref: more ? seeAllHref : null };
}
/** The query is cut to this length before it is split. */
export const STAFF_SEARCH_MAX_QUERY_LENGTH = 80;
const MAX_TERMS = 4;
/** Requests one signed-in account may make per minute (the box is debounced; this only stops a runaway script). */
export const STAFF_SEARCH_REQUESTS_PER_MINUTE = 240;

export type StaffSearchGroupKey = "clubs" | "events" | "churches" | "people" | "members" | "attendees" | "money" | "records";

export type StaffSearchClub = {
  id: string;
  name: string;
  city: string | null;
  sponsoringChurch: string | null;
  isActive: boolean;
  href: string;
};

export type StaffSearchEvent = {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  href: string;
};

export type StaffSearchChurch = {
  id: string;
  name: string;
  city: string | null;
  href: string;
};

/** What a person is, in words: a staff login, a website account, or both linked as one person. */
export const staffSearchPersonKinds = ["Staff login", "Website account", "Staff login and website account"] as const;

/** One person (#1854). Name and kind only: never a phone, birth date, address, role, event or health detail. */
export type StaffSearchPerson = {
  /** The staff login id when there is one, else the website account id. */
  id: string;
  /** The display name, or the email when the account has no name (what Staff and access lists). */
  name: string;
  kind: (typeof staffSearchPersonKinds)[number];
  href: string;
};

/** What a person on a club roster is, in words (#2105). Underage children are not club members and are never searched. */
export const staffSearchMemberTypes = ["Pathfinder", "Adventurer", "Staff or adult"] as const;

/**
 * One person on a club roster (#2105). The whole list of what a result may hold is `STAFF_SEARCH_MEMBER_FIELDS`: the name,
 * the club and the member type, and the link. Never a birth date, age, grade, school, guardian, address, phone, email,
 * photo, note, form answer or health detail.
 */
export type StaffSearchClubMember = {
  /** The roster row id. */
  id: string;
  name: string;
  clubId: string;
  club: string;
  memberType: (typeof staffSearchMemberTypes)[number];
  /** The audited open route, never the destination itself. */
  href: string;
};

/** Every field a club member result may hold; the guard test checks results hold nothing else. */
export const STAFF_SEARCH_MEMBER_FIELDS = ["id", "name", "clubId", "club", "memberType", "href"] as const;

/** Every column the roster read may select for this group (plus the club kind, used only to say Pathfinder or Adventurer). */
export const STAFF_SEARCH_MEMBER_SELECT = {
  id: true,
  attendeeType: true,
  person: { select: { firstName: true, lastName: true } },
  organization: { select: { id: true, name: true, clubKind: true } },
} as const;

/**
 * One person on an event registration (#2106). The whole list of what a result may hold is `STAFF_SEARCH_ATTENDEE_FIELDS`: the
 * name, the event and its dates, the registration's status word, and the link. Never a birth date, age, contact, form answer,
 * health detail, payment or the profile snapshot.
 */
export type StaffSearchAttendee = {
  /** The registration attendee row id. */
  id: string;
  name: string;
  registrationId: string;
  eventId: string;
  eventName: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  /** The status word staff pages use ("Confirmed", "Waitlisted"). */
  status: string;
  /** The audited open route, never the destination itself. */
  href: string;
};

/** Every field an attendee result may hold; the guard test checks results hold nothing else. */
export const STAFF_SEARCH_ATTENDEE_FIELDS = ["id", "name", "registrationId", "eventId", "eventName", "startsAt", "endsAt", "timezone", "status", "href"] as const;

/** Every column the attendee read may select. */
export const STAFF_SEARCH_ATTENDEE_SELECT = {
  id: true,
  person: { select: { firstName: true, lastName: true } },
  registration: { select: { id: true, status: true } },
  event: { select: { id: true, name: true, startsAt: true, endsAt: true, timezone: true } },
} as const;

/**
 * One invoice or one payment (#2107). The whole list of what a result may hold is `STAFF_SEARCH_MONEY_FIELDS`: what it is, its
 * number, the amount in cents, a state word, the payer's name, the event and the link. Never card details, a processor id or
 * token, an idempotency key, a payment attempt, or an invoice's lines or snapshot.
 */
export type StaffSearchMoney = {
  /** The invoice id or the payment id. */
  id: string;
  kind: "Invoice" | "Payment";
  /** The invoice number ("SC27-0001", or "SC27-0001-R1" for a revision), or for a payment its registration's confirmation code. */
  number: string;
  amountCents: number;
  /** "Paid", "Unpaid", "Partly paid", "Overpaid", "Nothing due", "Refunded" or "Partly refunded". */
  state: string;
  /** The billed party (invoice) or the registration's account holder (payment). */
  payer: string;
  eventId: string;
  eventName: string;
  /** The invoice page, or the registration's payments on the Finance page; both check the viewer again. */
  href: string;
};

/** Every field a money result may hold; the guard test checks results hold nothing else. */
export const STAFF_SEARCH_MONEY_FIELDS = ["id", "kind", "number", "amountCents", "state", "payer", "eventId", "eventName", "href"] as const;

/** Every column the invoice read may select: the live finalized version's number, amount and party, and the payment entries that say what is paid. */
export const STAFF_SEARCH_INVOICE_SELECT = {
  id: true,
  createdAt: true,
  baseNumber: true,
  event: { select: { id: true, name: true } },
  versions: {
    where: { status: "FINALIZED" },
    orderBy: { revision: "desc" },
    take: 1,
    select: { number: true, amountDueCents: true, groupTitle: true },
  },
  payments: { select: { id: true, kind: true, amountCents: true, reversesPaymentId: true } },
} as const;

/** Every column the payment read may select: the amount, the registration's code and account holder, and the amounts of its succeeded refunds. */
export const STAFF_SEARCH_PAYMENT_SELECT = {
  id: true,
  createdAt: true,
  amount: true,
  event: { select: { id: true, name: true } },
  registration: { select: { id: true, confirmationCode: true, accountHolderPerson: { select: { firstName: true, lastName: true } } } },
  refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } },
} as const;

/** What kind of record an "Other records" result is (#2108), in the order the group interleaves them. */
export const staffSearchRecordKinds = ["Information form", "Club form", "Honor", "Calendar", "Club application", "Club order"] as const;
export type StaffSearchRecordKind = (typeof staffSearchRecordKinds)[number];

/**
 * One record found by its title or name only (#2108): an information form, club form template, honor, calendar entry, new club
 * application (its proposed club name) or conference club order (its club's name). The whole list of what a result may hold is
 * `STAFF_SEARCH_RECORD_FIELDS`: what it is, the title, where it lives in words, and the link. Never an answer, a response, a note,
 * a message, a description, an applicant's or director's name or contact, or an order's lines.
 */
export type StaffSearchRecord = {
  /** The record's id (a club form's key). */
  id: string;
  kind: StaffSearchRecordKind;
  title: string;
  /** Where it lives, in words: "Calendar · Dec 7, 2026", "Honor · Nature", "Club application · Waiting". */
  where: string;
  /** The record's own page when it has one, else its list page; that page checks the viewer again. */
  href: string;
};

/** Every field an "Other records" result may hold; the guard test checks results hold nothing else. */
export const STAFF_SEARCH_RECORD_FIELDS = ["id", "kind", "title", "where", "href"] as const;

/** Every column each "Other records" read may select: the title or name, and only what the "where" words and the link need. */
export const STAFF_SEARCH_RECORD_SELECTS = {
  informationForm: { id: true, name: true, status: true },
  clubForm: { key: true, name: true, enabled: true },
  honor: { id: true, name: true, category: true, isActive: true },
  calendarEntry: { id: true, title: true, startsOn: true },
  clubApplication: { id: true, clubName: true, status: true },
  clubOrder: { id: true, status: true, submittedAt: true, club: { select: { name: true } } },
} as const;

const informationFormStatusWords: Record<string, string> = { DRAFT: "Draft", OPEN: "Open", CLOSED: "Closed" };
const applicationStatusWords: Record<string, string> = { PENDING: "Waiting", APPROVED: "Approved", DECLINED: "Declined" };
const orderStatusWords: Record<string, string> = { SUBMITTED: "Submitted", FILLED: "Filled", CANCELLED: "Cancelled" };

/** "Dec 7, 2026" from a stored calendar day ("2026-12-07") or a moment in the conference time zone. */
function dayWords(value: string | Date): string {
  const date = typeof value === "string" ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : value;
  const timeZone = typeof value === "string" ? "UTC" : "America/Chicago";
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(date);
}

const joinWords = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

export const staffSearchRecordWhere = {
  informationForm: (status: string) => joinWords("Information form", informationFormStatusWords[status]),
  clubForm: (enabled: boolean) => joinWords("Club form", enabled ? "On" : "Off"),
  honor: (category: string | null, isActive: boolean) => joinWords("Honor", category ? honorCategoryLabels[category as HonorCategory] : null, !isActive && "Inactive"),
  calendarEntry: (startsOn: string) => joinWords("Calendar", dayWords(startsOn)),
  clubApplication: (status: string) => joinWords("Club application", applicationStatusWords[status]),
  clubOrder: (status: string, submittedAt: Date) => joinWords("Club order", orderStatusWords[status], dayWords(submittedAt)),
};

export const staffInformationFormHref = (formId: string) => `/admin/information-forms/${encodeURIComponent(formId)}`;
export const staffClubFormHref = (templateKey: string) => `/admin/club-forms/${encodeURIComponent(templateKey)}`;
export const staffHonorHref = (honorId: string) => `/admin/honors/${encodeURIComponent(honorId)}`;
/** The Entries list narrowed to the title, with past entries on, since the list shows only upcoming ones by default. */
export const staffCalendarEntryHref = (title: string) => withQuery("/admin/calendar", { q: title.slice(0, STAFF_SEARCH_MAX_QUERY_LENGTH), time: "all" });
export const staffClubApplicationHref = (applicationId: string) => withQuery("/admin/clubs/applications", { application: applicationId });
/** Conference orders have no page of their own or search words; the list shows every order. */
export const staffClubOrdersHref = () => "/admin/club-supplies/conference-orders";

/**
 * One group out of several kinds: take one from each kind in turn so a kind with many matches cannot push every other kind
 * out of the five rows. Each list is already in its own order.
 */
export function interleaveRecords<T>(lists: readonly (readonly T[])[]): T[] {
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, index) => lists.flatMap((list) => (index < list.length ? [list[index]] : []))).flat();
}

/** The fewest characters a search word needs to be tried as the start of an invoice number (so "SC" alone matches nothing). */
export const STAFF_SEARCH_INVOICE_NUMBER_MIN_CHARACTERS = 4;

/** Whether the words can search money at all: some word has 3 letters (names), or every word is long enough to start an invoice number. */
export function staffSearchMoneyTermsAllowed(terms: readonly string[]): boolean {
  return terms.length > 0 && (staffSearchTermsAllowed(terms) || terms.every((term) => term.length >= STAFF_SEARCH_INVOICE_NUMBER_MIN_CHARACTERS));
}

/** The state word for a payment: refunded in full, in part, or still paid. Amounts are whole cents. */
export function staffSearchPaymentState(amountCents: number, refundedCents: number): string {
  if (refundedCents <= 0) return "Paid";
  return refundedCents >= amountCents ? "Refunded" : "Partly refunded";
}

/** Where an invoice result links: the invoice page, which checks MANAGE_FINANCE itself. */
export const staffInvoiceHref = (invoiceId: string, eventId: string) => `/finance/invoices/${encodeURIComponent(invoiceId)}?${new URLSearchParams({ event: eventId }).toString()}`;

/** Where a payment result links: the Finance page with that registration's payments open. */
export const staffPaymentHref = (eventId: string, registrationId: string) => withQuery("/finance", { event: eventId, registration: registrationId });

/** The fewest characters a search word needs to be tried as the start of a confirmation code (so "REG-" alone matches nothing). */
export const STAFF_SEARCH_CODE_MIN_CHARACTERS = 6;

/** The registration statuses an attendee search may show: never drafts (not real registrations yet), and cancelled ones only when asked. */
export function attendeeSearchStatuses(includeCancelled: boolean): ("SUBMITTED" | "CONFIRMED" | "WAITLISTED" | "CANCELLED")[] {
  return includeCancelled ? ["SUBMITTED", "CONFIRMED", "WAITLISTED", "CANCELLED"] : ["SUBMITTED", "CONFIRMED", "WAITLISTED"];
}

/** The status word an attendee result shows. */
export const staffSearchAttendeeStatus = (status: "DRAFT" | "SUBMITTED" | "CONFIRMED" | "WAITLISTED" | "CANCELLED"): string => registrationStatusWord({ status });

/** Where an attendee result links: the route that checks the viewer again, writes the audit entry and redirects. */
export const staffAttendeeOpenHref = (attendeeId: string) => `/api/staff/search/open/attendee/${encodeURIComponent(attendeeId)}`;

/** The People page for one event, with the registration selected when there is one. */
export const staffPeopleHref = (eventId: string, registrationId?: string | null) =>
  withQuery("/people", { event: eventId, ...(registrationId ? { registration: registrationId } : {}) });

/** The fewest letters a search word needs before club members are searched (#2105). */
export const STAFF_SEARCH_MEMBER_MIN_LETTERS = 3;

/** Whether at least one word has enough letters to search people on rosters. Every word must still match, so a short word only narrows the search. */
export function clubMemberTermsAllowed(terms: readonly string[]): boolean {
  return terms.some((term) => (term.match(/\p{L}/gu)?.length ?? 0) >= STAFF_SEARCH_MEMBER_MIN_LETTERS);
}

/** The same minimum, under a name that fits every group that searches people (#2106: attendees). */
export const staffSearchTermsAllowed = clubMemberTermsAllowed;

export function staffSearchMemberType(input: { attendeeType: string; clubKind: string }): (typeof staffSearchMemberTypes)[number] {
  if (input.attendeeType === "YOUTH") return input.clubKind === "ADVENTURER" ? "Adventurer" : "Pathfinder";
  return "Staff or adult";
}

/** Where a club member result links: the route that checks the viewer again, writes the audit entry and redirects. */
export const staffClubMemberOpenHref = (memberId: string) => `/api/staff/search/open/club-member/${encodeURIComponent(memberId)}`;

/** The anchor on the staff club page's roster row. */
export const staffClubMemberRowHref = (organizationId: string, memberId: string, clubYear?: string | null, currentClubYear?: string) =>
  `${staffClubHref(organizationId)}${clubYear && clubYear !== currentClubYear ? `?year=${encodeURIComponent(clubYear)}` : ""}#member-${encodeURIComponent(memberId)}`;

/** The Youth directory filtered to one club (it has no name filter). */
export const youthDirectoryClubHref = (organizationId: string) => withQuery("/admin/youth", { club: organizationId });

export type StaffSearchGroup<T> = {
  items: T[];
  /** True when more than `STAFF_SEARCH_GROUP_LIMIT` records match. */
  more: boolean;
  /** A page this viewer may open that takes the same words, or null when there is none. */
  seeAllHref: string | null;
};

export type StaffSearchResult = {
  query: string;
  clubs: StaffSearchGroup<StaffSearchClub>;
  events: StaffSearchGroup<StaffSearchEvent>;
  churches: StaffSearchGroup<StaffSearchChurch>;
  people: StaffSearchGroup<StaffSearchPerson>;
  members: StaffSearchGroup<StaffSearchClubMember>;
  attendees: StaffSearchGroup<StaffSearchAttendee>;
  money: StaffSearchGroup<StaffSearchMoney>;
  records: StaffSearchGroup<StaffSearchRecord>;
};

export function emptyStaffSearchResult(query = ""): StaffSearchResult {
  const empty = <T,>(): StaffSearchGroup<T> => ({ items: [], more: false, seeAllHref: null });
  return { query, clubs: empty(), events: empty(), churches: empty(), people: empty(), members: empty(), attendees: empty(), money: empty(), records: empty() };
}

/** The query as searched: NFKC-normalised, length-capped, whitespace collapsed. Blank when it holds no letter or digit. */
export function cleanStaffSearchQuery(value: string | null | undefined): string {
  const text = (value ?? "").slice(0, STAFF_SEARCH_MAX_QUERY_LENGTH).normalize("NFKC").trim().replace(/\s+/g, " ");
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

export function staffSearchTerms(query: string): string[] {
  return splitSearchTerms(query, { maxTerms: MAX_TERMS, maxQueryLength: STAFF_SEARCH_MAX_QUERY_LENGTH });
}

/** The first and last instant (UTC) of a four-digit year, for matching an event by the year it starts in. */
export function yearRange(term: string): { gte: Date; lt: Date } | null {
  if (!/^\d{4}$/.test(term)) return null;
  const year = Number(term);
  return { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
}

export const staffClubHref = (organizationId: string) => `/admin/organizations/${encodeURIComponent(organizationId)}/club`;

const withQuery = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params).toString()}`;

/** The person page Staff and access opens: the staff login's when there is one, else the website account's. */
export function staffPersonHref(person: { staffId: string | null; accountId: string | null }): string {
  return person.staffId
    ? `/admin/people/staff/${encodeURIComponent(person.staffId)}`
    : `/admin/people/account/${encodeURIComponent(person.accountId ?? "")}`;
}

/** The full results page (#2109). */
export const STAFF_SEARCH_PAGE_PATH = "/search";

/** The groups the results page has a chip for, in the order the header search lists them, with the chip's words. */
export const staffSearchGroupChips: Record<StaffSearchGroupKey, string> = {
  people: "People",
  members: "Club members",
  attendees: "Attendees",
  clubs: "Clubs",
  events: "Events",
  churches: "Churches",
  money: "Money",
  records: "Other records",
};
export const staffSearchGroupKeys = Object.keys(staffSearchGroupChips) as StaffSearchGroupKey[];

/** A chip of the results page: a record group, or "pages" (the pages and tasks the header search lists, which need no database). */
export type StaffSearchPageType = StaffSearchGroupKey | "pages";
export const STAFF_SEARCH_PAGES_CHIP = "Pages";
export const staffSearchChipKeys: readonly StaffSearchPageType[] = ["pages", ...staffSearchGroupKeys];
export const staffSearchChipLabel = (key: StaffSearchPageType): string => (key === "pages" ? STAFF_SEARCH_PAGES_CHIP : staffSearchGroupChips[key]);
export const isStaffSearchPageType = (value: string | null | undefined): value is StaffSearchPageType => value === "pages" || isStaffSearchGroupKey(value);

export const isStaffSearchGroupKey = (value: string | null | undefined): value is StaffSearchGroupKey => Boolean(value) && (staffSearchGroupKeys as string[]).includes(value as string);

/** The results page for these words: all groups, or one group (`type`), at a page, with the two "include" choices when on. */
export function staffSearchPageHref(input: { query: string; type?: StaffSearchPageType | null; page?: number; includePast?: boolean; includeCancelled?: boolean; event?: string | null }): string {
  const params: Record<string, string> = {};
  if (input.query) params.q = input.query;
  if (input.type) params.type = input.type;
  if (input.event) params.event = input.event;
  if (input.page && input.page > 1) params.page = String(input.page);
  if (input.includePast) params.past = "1";
  if (input.includeCancelled) params.cancelled = "1";
  return Object.keys(params).length > 0 ? withQuery(STAFF_SEARCH_PAGE_PATH, params) : STAFF_SEARCH_PAGE_PATH;
}

/** Where a group's "See all results" goes: the full results page with that group chosen. It applies the same checks as the header search, so it is offered for every group the dropdown shows. */
export function staffSearchSeeAllHref(input: { group: StaffSearchGroupKey; query: string }): string {
  return staffSearchPageHref({ query: input.query, type: input.group });
}

/** The directory view filtered to exactly one church (there is no single church page). */
export function staffChurchHref(name: string): string {
  return withQuery("/admin/organizations", { kind: "CHURCH", q: name.slice(0, STAFF_SEARCH_MAX_QUERY_LENGTH) });
}
