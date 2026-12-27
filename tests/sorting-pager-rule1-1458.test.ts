import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serverSort } from "@/lib/list-sort";

/**
 * Rule B1 guard (#1458): every staff and admin table sorts from its column headers, and the one count line is
 * `ListPager`'s "Showing 1\u201325 of 140". A `.tsx` under app/ or components/ that renders a `<table>` with a `<thead>`
 * but no `SortableHeader` (or `ColumnHeader`, its server wrapper), or that writes the word "Showing" outside
 * components/list-pager.tsx, must be on a list below with its reason. Reasons are plain: "set order", "short fixed list",
 * or "print sheet". Remove a file from a list when it is fixed.
 */

const root = path.resolve(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const files = [...sourceFiles(path.join(root, "app")), ...sourceFiles(path.join(root, "components"))].map((file) => ({
  relative: path.relative(root, file).split(path.sep).join("/"),
  source: readFileSync(file, "utf8"),
}));

/** Tables that are not sortable, and why. */
const unsortedTables: Record<string, string> = {
  "components/money-across-events.tsx": "set order: events in start-date order, beside the combined totals",
  "app/(public)/account/(portal)/clubs/[organizationId]/numbers/page.tsx": "set order: months in calendar order and portal parts in menu order, small fixed tables for one club (#1560)",
  "app/(workspace)/more/constituency-session/check-in/page.tsx": "set order: last name, then first name, so a station finds a delegate by search and never reshuffles mid-check-in (#2047)",
  "app/(workspace)/more/constituency-session/quorum/page.tsx": "set order: check-ins oldest period first, and churches by seats still to fill (#2047)",
  "app/(workspace)/more/constituency-session/churches/page.tsx": "set order: church name, so a church is found by search and the list never reshuffles while numbers are typed (#2047)",
  "app/(workspace)/more/constituency-session/submissions/page.tsx": "set order: the settled list is newest first, the most recent 100 (#2047)",
  "components/club-unit-scoring.tsx": "set order: unit rankings, highest points first with ties sharing a rank; the order is the point of the table (#494)",
  "components/constituency-import.tsx": "set order: a preview of the uploaded file, problems first and then the file's own order (#2047)",
  "app/(workspace)/admin/club-forms/made-form-samples/page.tsx": "short fixed list: the conference sample forms for clubs, by name",
  "app/(public)/account/(portal)/clubs/[organizationId]/events/[eventId]/schedule/page.tsx": "set order: schedule",
  "app/(public)/account/(portal)/clubs/[organizationId]/exports/class-tracking/page.tsx": "print sheet",
  "app/(public)/account/(portal)/clubs/[organizationId]/ledger/summary/page.tsx": "print sheet: year-end summary in a fixed order (categories, then the dues list by name)",
  "app/(public)/account/(portal)/clubs/[organizationId]/orders/print/page.tsx": "print sheet",
  "app/(public)/account/(portal)/clubs/[organizationId]/forms/outings/[outingId]/print/page.tsx": "print sheet: who signed an outing slip",
  "app/(workspace)/more/reports/packets/page.tsx": "print sheet",
  "components/honors-print-report.tsx": "print sheet",
  "components/emergency-reference-sheet.tsx": "print sheet",
  "components/event-health-sheet.tsx": "print sheet",
  "components/check-in-book.tsx": "print sheet",
  "components/bulk-actions-panel.tsx": "set order: the not-completed list by confirmation code, and the last 10 bulk actions newest first (a fixed short list)",
  "components/club-form-deletion-requests-admin.tsx": "short fixed list: deletion requests waiting for a decision, oldest first",
  "components/bulk-message-approvals.tsx": "short fixed list: messages waiting for approval, oldest first, and the last 10 decided",
  "components/kitchen-counts-table.tsx": "short fixed list: kitchen meal counts in meal order",
  "components/kitchen-meals-served.tsx": "short fixed list: kitchen meals served in meal order",
  "components/kitchen-report-view.tsx": "short fixed list: kitchen report in meal order",
  "components/attendee-configuration-workspace.tsx": "short fixed list: settings table",
  "components/cancellation-policy-workspace.tsx": "set order: refund tiers by date",
  "components/event-features-table.tsx": "short fixed list: event feature settings",
  "components/tag-configuration-workspace.tsx": "short fixed list: settings table",
  "components/calendar-feeds-panel.tsx": "short fixed list: settings table",
  "components/csv-import-dialog.tsx": "set order: import preview in file order",
  "components/club-import-workspace.tsx": "set order: import preview in file order",
  "components/eadventist-preview-table.tsx": "set order: import preview in file order",
  "components/eadventist-sync-workspace.tsx": "set order: officer changes by church, position and name, reviewed as one list before saving",
  "components/health-import-workspace.tsx": "set order: import preview in file order",
  "components/background-check-import.tsx": "set order: import preview in file order",
  "components/staff-invitation-import.tsx": "set order: import preview in file order",
  "components/scanner-import-workspace.tsx": "set order: import preview in file order",
  "app/(workspace)/more/kitchen-report/scanner-import/page.tsx": "set order: import preview in file order",
  "app/(workspace)/more/program-assignments/[runId]/page.tsx": "print sheet: frozen assignment run",
  "components/asset-return-panel.tsx": "short fixed list: one person's items on a return form",
  "components/club-form-submission-view.tsx": "print sheet: passenger roll call",
  "components/analytics-charts.tsx": "set order: a chart's data table in the chart's order (days or weeks in date order, steps in funnel order, events ranked as drawn)",
  "app/(workspace)/admin/analytics/site/page.tsx": "set order: each table is ranked as its caption says (most viewed, most problems, slowest first) and the counts are never reshuffled by a reader (#1560)",
  "app/(workspace)/admin/analytics/usage/page.tsx": "set order: the tables are ranked most used and least used, as their captions say, and are never reshuffled",
  "components/club-report-charts.tsx": "set order: months in year order and a chart's data table in the chart's order",
  "components/club-supply-catalog-workspace.tsx": "set order: import preview in file order",
  "components/information-form-responses-view.tsx": "set order: response log, newest first, paged by cursor",
  "components/meal-closeout.tsx": "set order: services in meal order with a totals row",
  "components/member-class-history.tsx": "set order: classes in class order",
  "components/notifications-workspace.tsx": "short fixed list: settings table",
  "components/roster-export-builder.tsx": "set order: preview in the CSV's column order",
  "components/records-export-builder.tsx": "set order: preview in the CSV's column order",
  "components/club-report-column-builder.tsx": "set order: preview in the CSV's column order",
};

/** Files that say "N of M ... shown" outside ListPager, and why. */
const shownWording: Record<string, string> = {
  "components/people-workspace.tsx": "screen-reader search status (SearchResultStatus), not a visible count line",
  "app/(workspace)/admin/clubs/summary/page.tsx": "screen-reader search status (SearchResultStatus) for the points chart",
  "components/club-honors-workspace.tsx": "screen-reader search status (SearchResultStatus)",
  "components/check-in-workspace.tsx": "screen-reader search status (SearchResultStatus)",
  "components/honor-catalog-workspace.tsx": "screen-reader search status (SearchResultStatus)",
  "components/club-earned-awards-workspace.tsx": "selection summary beside the bulk actions, not a list count",
  "components/tlt-staffing.tsx": "filter result status for the short unpaged list of an event's registered TLTs (#1678)",
};

/** Files with a sorted table and one more table that is not (the exact number), and why. */
const partlyUnsortedTables: Record<string, { unsorted: number; reason: string }> = {
  "components/recognitions-workspace.tsx": { unsorted: 1, reason: "short fixed list: the event's recognitions in the order staff listed them; the per-club table sorts" },
  "components/asset-closeout-workspace.tsx": { unsorted: 1, reason: "short fixed list: one row per asset kind, a reconciliation tally" },
  "components/honors-setup-workspace.tsx": { unsorted: 1, reason: "set order: copy plan preview in source order" },
  "components/lodging-assignments-panels.tsx": { unsorted: 3, reason: "set order: offer and plan previews in apply order, occupancy by night in date order" },
  "components/lodging-requests-workspace.tsx": { unsorted: 1, reason: "short fixed list: lodging types in the event's order" },
  "components/lodging-workspace.tsx": { unsorted: 2, reason: "set order: nights in date order; short fixed list: rate categories" },
  "components/meals-workspace.tsx": { unsorted: 3, reason: "set order: meal services by time, recent orders log; short fixed list: price grid" },
  "components/communications-workspace.tsx": { unsorted: 2, reason: "set order: recipient previews in the batch's queue order" },
  "components/background-check-review-panel.tsx": { unsorted: 3, reason: "set order: name-lookup results ranked by closeness" },
  "components/attendance-points-workspace.tsx": { unsorted: 1, reason: "short list: the people of the one club being reviewed, in registration order, beside the sortable club table" },
  "app/(workspace)/admin/youth/page.tsx": { unsorted: 1, reason: "set order: the counts matrix, grades in school order with a totals row, beside the sortable youth list" },
  "components/health-answer-retention-report.tsx": { unsorted: 1, reason: "short fixed list: the three-row by-kind table (registrations, club forms, all); the by-event table sorts" },
  "components/area-clubs-views.tsx": { unsorted: 1, reason: "AreaPointsChart is not used by any page; coordinator-points.tsx has the sortable ranking" },
};

/** Tables with a header row and no sortable header in one file: each `<table` up to the next one. */
function unsortedTableCount(source: string): number {
  const segments = source.split(/<table\b/).slice(1);
  return segments.filter((segment) => /<thead\b/.test(segment) && !/<(SortableHeader|ColumnHeader)\b|\{(\w+\.)?header\(/.test(segment)).length;
}

/** Files that write "Showing", and why. */
const showingWords: Record<string, string> = {
  "app/(workspace)/admin/organizations/[organizationId]/club/page.tsx": "not a count: club year banner",
  "app/(public)/account/(portal)/clubs/[organizationId]/roster/page.tsx": "not a count: club year banner",
  "components/club-home.tsx": "not a count: club year banner",
  "components/club-roster-workspace.tsx": "not a count: filter note",
  "components/public-club-directory.tsx": "not a count: map caption",
  "components/site-content-workspace.tsx": "not a count: revision status",
  "components/merchandise-admin-workspace.tsx": "not a count: preview status",
  "components/event-activity-panel.tsx": "not a count: filter note",
  "components/health-access-grants.tsx": "not a count: the repository's fixed 200-row cap note (#1617)",
  "components/health-access-holds.tsx": "not a count: the repository's fixed 200-row cap note (#1617)",
  "components/attendance-reconciliation.tsx": "not a count: snapshot banner",
  "components/import-workspace.tsx": "not a count: import step heading",
  "components/staff-invitation-import.tsx": "set order: import preview in file order",
  "components/scanner-import-workspace.tsx": "set order: import preview in file order",
  "app/(workspace)/more/kitchen-report/scanner-import/page.tsx": "set order: import preview in file order",
};

describe("sorting and the pager, rule B1 (#1458)", () => {
  it("every table with a header row has sortable headers or is on an allowlist with a reason", () => {
    const bad = files
      .map(({ relative, source }) => ({ relative, unsorted: unsortedTableCount(source) }))
      .filter(({ unsorted }) => unsorted > 0)
      .filter(({ relative, unsorted }) => !(relative in unsortedTables) && unsorted !== (partlyUnsortedTables[relative]?.unsorted ?? 0))
      .map(({ relative, unsorted }) => `${relative}: ${unsorted} table(s) with a header row and no sortable headers`);
    expect(bad).toEqual([]);
  });

  it("is not fooled by a second table: the allowed count of unsorted tables in a partly sorted file is exact", () => {
    const wrong = Object.entries(partlyUnsortedTables)
      .filter(([relative, entry]) => unsortedTableCount(files.find((file) => file.relative === relative)?.source ?? "") !== entry.unsorted)
      .map(([relative]) => relative);
    expect(wrong).toEqual([]);
  });

  it("keeps ColumnHeader free of \"use client\": its `sorting` holds a function, which cannot cross into a client component", () => {
    const columnHeader = files.find((file) => file.relative === "components/column-header.tsx")!;
    expect(columnHeader.source).not.toMatch(/^\s*["']use client["']/);
    // No client module takes or builds the server sort (it carries `hrefFor`), so no server page can hand it one.
    const clientTakingServerSort = files.filter(({ source }) => /^\s*["']use client["']/.test(source) && /\b(ServerSort|serverSort|hrefFor)\b/.test(source)).map((file) => file.relative);
    expect(clientTakingServerSort).toEqual([]);
  });

  it("serverSort returns only a function-free order next to its hrefFor, and SortableHeader takes plain strings", () => {
    const sorting = serverSort("/x", { sort: "a" }, ["a", "b"] as const, { key: null, dir: "asc" });
    expect(JSON.parse(JSON.stringify(sorting.order))).toEqual({ key: "a", dir: "asc" });
    expect(typeof sorting.hrefFor("b")).toBe("string");
    const listSort = files.find((file) => file.relative === "components/list-sort.tsx")!;
    expect(listSort.source).toMatch(/href\?: string/);
    expect(listSort.source).not.toMatch(/sorting\??: /);
  });

  it("writes no count line of its own: \"Showing\" belongs to ListPager", () => {
    const unlisted = files
      .filter(({ relative, source }) => relative !== "components/list-pager.tsx" && /\bShowing\b/.test(source))
      .map(({ relative }) => relative)
      .filter((relative) => !(relative in showingWords));
    expect(unlisted).toEqual([]);
  });

  it("writes no \"N of M shown\" count wording of its own", () => {
    const countWording = /(\}|\d) of (\$?\{|\d)[^\n]{0,80}\bshown\b/;
    const found = files
      .filter(({ relative, source }) => relative !== "components/list-pager.tsx" && source.split("\n").some((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && countWording.test(line)))
      .map(({ relative }) => relative)
      .filter((relative) => !(relative in shownWording));
    expect(found).toEqual([]);
  });

  it("keeps the allowlists honest: every entry still needs its exception and has a plain reason", () => {
    const bySource = new Map(files.map((file) => [file.relative, file.source]));
    const stale: string[] = [];
    for (const [relative, reason] of Object.entries(unsortedTables)) {
      const source = bySource.get(relative);
      if (source === undefined) stale.push(`${relative}: file is gone`);
      else if (/<(SortableHeader|ColumnHeader)\b|\{(\w+\.)?header\(/.test(source)) stale.push(`${relative}: now sortable, remove it`);
      else if (!reason.trim()) stale.push(`${relative}: no reason`);
    }
    for (const [relative, reason] of Object.entries(showingWords)) {
      const source = bySource.get(relative);
      if (source === undefined) stale.push(`${relative}: file is gone`);
      else if (!/\bShowing\b/.test(source)) stale.push(`${relative}: no longer says Showing, remove it`);
      else if (!reason.trim()) stale.push(`${relative}: no reason`);
    }
    expect(stale).toEqual([]);
  });

  it("the round A tables are sortable, not allowlisted", () => {
    const sortable = [
      "app/(workspace)/admin/clubs/summary/page.tsx",
      "components/staff-monthly-records.tsx",
      "components/area-clubs-views.tsx",
      "app/(workspace)/people/attendees/page.tsx",
      "components/club-roster-workspace.tsx",
      "app/(workspace)/admin/organizations/directory/page.tsx",
      "app/(workspace)/admin/organizations/background-checks/page.tsx",
      "components/club-forms-lists.tsx",
      "app/(workspace)/more/club-forms/page.tsx",
      "components/club-honors-workspace.tsx",
      "components/club-earned-awards-workspace.tsx",
      "components/coordinator-points.tsx",
      "components/coordinator-overview.tsx",
      "components/coordinator-destinations.tsx",
      "components/coordinator-monthly-records.tsx",
    ];
    for (const relative of sortable) expect(relative in unsortedTables, relative).toBe(false);
  });
});
