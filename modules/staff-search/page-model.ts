import {
  STAFF_SEARCH_DROPDOWN_PAGING,
  STAFF_SEARCH_MAX_PAGE,
  STAFF_SEARCH_PAGE_SIZE,
  cleanStaffSearchQuery,
  clubMemberTermsAllowed,
  isStaffSearchGroupKey,
  staffSearchMoneyTermsAllowed,
  staffSearchPageHref,
  staffSearchPagingForPage,
  staffSearchTerms,
  type StaffSearchGroupKey,
  type StaffSearchPaging,
} from "@/modules/staff-search/domain";

/**
 * The full results page (#2109), pure parts: what the address asks for, turned into what the server reads. No database and no
 * authorization here: `visibleStaffSearchGroups` (service.ts) says which groups this viewer may search, and the page passes that
 * list in. A chip, a `type`, or an "include" choice for a group the viewer cannot search is dropped, never trusted.
 */

export type StaffSearchPageParams = { q?: string; type?: string; page?: string; past?: string; cancelled?: string };

export type StaffSearchPageState = {
  query: string;
  /** The chosen group, or null for All. */
  type: StaffSearchGroupKey | null;
  /** 1-based; always 1 for All. */
  page: number;
  /** What to read for each group: the dropdown's first five for All, a page of 25 for one group. */
  paging: StaffSearchPaging;
  includePast: boolean;
  includeCancelled: boolean;
  /** The groups to read. */
  groups: StaffSearchGroupKey[];
};

export function resolveStaffSearchPage(params: StaffSearchPageParams, visible: readonly StaffSearchGroupKey[]): StaffSearchPageState {
  const type = isStaffSearchGroupKey(params.type) && visible.includes(params.type) ? params.type : null;
  const paging = type ? staffSearchPagingForPage(params.page) : { ...STAFF_SEARCH_DROPDOWN_PAGING, page: 1 };
  return {
    query: cleanStaffSearchQuery(params.q),
    type,
    page: paging.page,
    paging: { offset: paging.offset, limit: paging.limit },
    // The two choices exist only for their own group, and only for a viewer who may search it.
    includePast: params.past === "1" && visible.includes("members"),
    includeCancelled: params.cancelled === "1" && visible.includes("attendees"),
    groups: type ? [type] : [...visible],
  };
}

/** The address of a chip: the same words and choices, one group (or All), back at page 1. */
export const staffSearchChipHref = (state: StaffSearchPageState, type: StaffSearchGroupKey | null): string =>
  staffSearchPageHref({ query: state.query, type, includePast: state.includePast, includeCancelled: state.includeCancelled });

/** The previous and next page addresses for the chosen group. Next only when the group says more follow and the page limit is not reached. */
export function staffSearchPagerLinks(state: StaffSearchPageState, more: boolean): { previous: string | null; next: string | null; from: number; atLimit: boolean } {
  const link = (page: number) => staffSearchPageHref({ query: state.query, type: state.type, page, includePast: state.includePast, includeCancelled: state.includeCancelled });
  return {
    previous: state.type && state.page > 1 ? link(state.page - 1) : null,
    next: state.type && more && state.page < STAFF_SEARCH_MAX_PAGE ? link(state.page + 1) : null,
    from: state.paging.offset + 1,
    atLimit: Boolean(state.type) && more && state.page >= STAFF_SEARCH_MAX_PAGE,
  };
}

export const STAFF_SEARCH_PAGE_LIMIT_NOTE = `Only the first ${STAFF_SEARCH_MAX_PAGE * STAFF_SEARCH_PAGE_SIZE} matches can be paged through. Add more words to narrow the search.`;

/**
 * Plain-words notes for the groups the words are too short for (rules S11 to S13), for the groups this page is reading. The
 * group is not searched then, so its empty answer is not "no matches".
 */
export function staffSearchShortWordNotes(query: string, groups: readonly StaffSearchGroupKey[]): string[] {
  const terms = staffSearchTerms(query);
  if (terms.length === 0) return [];
  const people = (["members", "attendees"] as const).filter((key) => groups.includes(key));
  const notes: string[] = [];
  if (people.length > 0 && !clubMemberTermsAllowed(terms)) {
    notes.push(`Type at least 3 letters to search ${people.map((key) => (key === "members" ? "club members" : "attendees")).join(" and ")}.`);
  }
  if (groups.includes("money") && !staffSearchMoneyTermsAllowed(terms)) {
    notes.push("Type at least 3 letters of a name, or the first 4 characters of an invoice number, to search money.");
  }
  return notes;
}
