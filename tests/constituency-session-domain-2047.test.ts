import { describe, expect, it } from "vitest";
import {
  DelegateCsvError,
  delegateCounts,
  delegateCsvRows,
  delegateFormSchema,
  delegateQueryString,
  filterChoices,
  filterDelegates,
  MAX_IMPORT_ROWS,
  parseDelegateCsv,
  parseDelegateFilters,
  parseDelegateType,
  planDelegateImport,
  previewRows,
  sortDelegates,
  splitDelegateName,
  type DelegateRecord,
  type ExistingDelegate,
} from "@/modules/constituency-session/domain";
import { toCsv } from "@/modules/reporting/csv";

const HEADER = "name,church,area,type,email";

const existing = (overrides: Partial<ExistingDelegate> & { id: string }): ExistingDelegate => ({
  firstName: "Avery",
  lastName: "Sample",
  churchName: "Maple Grove",
  area: "North",
  delegateType: "REGULAR",
  email: null,
  alternateForId: null,
  ...overrides,
});

const plan = (csv: string, stored: ExistingDelegate[] = []) => planDelegateImport(parseDelegateCsv(csv), stored);

describe("delegate types (#2047)", () => {
  it("reads the common spellings and nothing else", () => {
    expect(parseDelegateType("Regular")).toBe("REGULAR");
    expect(parseDelegateType("church delegate")).toBe("REGULAR");
    expect(parseDelegateType("At-Large")).toBe("AT_LARGE");
    expect(parseDelegateType("Delegate at large")).toBe("AT_LARGE");
    expect(parseDelegateType("AT_LARGE")).toBe("AT_LARGE");
    expect(parseDelegateType("Alternate")).toBe("ALTERNATE");
    expect(parseDelegateType("Observer")).toBe("OBSERVER");
    expect(parseDelegateType("Pastor")).toBeNull();
    expect(parseDelegateType("")).toBeNull();
  });
});

describe("splitDelegateName (#2047)", () => {
  it("handles First Last, Last, First and a suffix", () => {
    expect(splitDelegateName("Avery Sample")).toEqual({ firstName: "Avery", lastName: "Sample" });
    expect(splitDelegateName("Sample, Avery Q")).toEqual({ firstName: "Avery Q", lastName: "Sample" });
    expect(splitDelegateName("Chris Faux, Jr.")).toEqual({ firstName: "Chris", lastName: "Faux Jr." });
  });
});

describe("parseDelegateCsv (#2047)", () => {
  it("reads name, church, area, type and email, and tolerates extra columns and aliases", () => {
    const rows = parseDelegateCsv("Delegate Name,Church,District,Delegate Type,E-mail,Notes\r\nAvery Sample,Maple Grove,North,Regular,AVERY@Example.test,ignored\r\n");
    expect(rows).toHaveLength(1);
    expect(rows[0].fields).toEqual({ firstName: "Avery", lastName: "Sample", churchName: "Maple Grove", area: "North", delegateType: "REGULAR", email: "avery@example.test" });
    expect(rows[0].line).toBe(2);
  });

  it("reads first and last name columns", () => {
    const rows = parseDelegateCsv("first name,last name,church,type\nAvery,Sample,Maple Grove,observer\n");
    expect(rows[0].fields).toMatchObject({ firstName: "Avery", lastName: "Sample", delegateType: "OBSERVER", area: "", email: null });
  });

  it("refuses a file without the needed columns, naming them", () => {
    expect(() => parseDelegateCsv("name,area\nA B,North\n")).toThrow(/church, type/);
    expect(() => parseDelegateCsv("church,type\nX,regular\n")).toThrow(/name/);
  });

  it("refuses an empty or oversized file", () => {
    expect(() => parseDelegateCsv(`${HEADER}\n`)).toThrow(DelegateCsvError);
    const big = `${HEADER}\n${Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, index) => `Person ${index} Sample,Church ${index},A,regular,`).join("\n")}\n`;
    expect(() => parseDelegateCsv(big)).toThrow(/more than 1,500 rows/);
  });

  it("gives each bad row its own plain-words problems", () => {
    const rows = parseDelegateCsv([HEADER, "Madonna,Maple Grove,N,regular,", "Avery Sample,,N,regular,", "Avery Sample,Maple Grove,N,pastor,", "Avery Sample,Maple Grove,N,regular,not-an-email", "Avery Sample,Maple Grove,N,,"].join("\n"));
    expect(rows[0].problems).toEqual(["Needs a first and last name."]);
    expect(rows[1].problems).toEqual(["Needs a church."]);
    expect(rows[2].problems[0]).toMatch(/not one of regular, at large, alternate or observer/);
    expect(rows[3].problems).toEqual(["The email address is not valid."]);
    expect(rows[4].problems).toEqual(["Needs a delegate type."]);
    expect(rows.every((row) => row.fields === null)).toBe(true);
  });

  it("refuses cells a spreadsheet would run as a formula", () => {
    const rows = parseDelegateCsv([HEADER, '=HYPERLINK("x"),Maple Grove,N,regular,', "Avery Sample,@Church,N,regular,", "Avery Sample,Maple Grove,+1,regular,"].join("\n"));
    for (const row of rows) expect(row.problems.join(" ")).toMatch(/formula/);
  });
});

describe("planDelegateImport (#2047)", () => {
  it("counts new, updated, unchanged and problem rows and saves nothing itself", () => {
    const stored = [
      existing({ id: "d1", firstName: "Avery", lastName: "Sample", email: "avery@example.test" }),
      existing({ id: "d2", firstName: "Blake", lastName: "Sample", area: "South", email: "blake@example.test" }),
    ];
    const result = plan([HEADER, "Avery Sample,Maple Grove,North,regular,avery@example.test", "Blake Sample,Maple Grove,North,regular,blake@example.test", "Casey Sample,Maple Grove,North,observer,", "Bad Row,,North,regular,"].join("\n"), stored);
    expect(result.counts).toEqual({ NEW: 1, UPDATED: 1, UNCHANGED: 1, PROBLEM: 1 });
    expect(result.rows.find((row) => row.status === "UPDATED")?.reasons[0]).toBe("Changes: area.");
  });

  it("matches on email first, even when the name changed", () => {
    const result = plan([HEADER, "Avery Q Sample,Maple Grove,North,regular,avery@example.test"].join("\n"), [existing({ id: "d1", email: "avery@example.test" })]);
    expect(result.rows[0]).toMatchObject({ status: "UPDATED", existingId: "d1" });
    expect(result.rows[0].reasons[0]).toContain("first name");
  });

  it("matches on normalized name and church when there is no email", () => {
    const result = plan([HEADER, "  avery   SAMPLE ,maple  grove,North,regular,"].join("\n"), [existing({ id: "d1" })]);
    expect(result.rows[0]).toMatchObject({ existingId: "d1" });
    expect(result.counts.NEW).toBe(0);
  });

  it("lets an emailed row take over a stored row with the same name and church and no email", () => {
    const result = plan([HEADER, "Avery Sample,Maple Grove,North,regular,avery@example.test"].join("\n"), [existing({ id: "d1" })]);
    expect(result.rows[0]).toMatchObject({ status: "UPDATED", existingId: "d1" });
    expect(result.rows[0].fields?.email).toBe("avery@example.test");
  });

  const ALT_HEADER = "name,church,area,type,email,alternate for";

  it("does not link an alternate to a stored regular delegate the file makes something else", () => {
    const result = plan([ALT_HEADER, "Ann Alpha,Maple Grove,North,at large,,", "Bo Beta,Maple Grove,North,alternate,,Ann Alpha"].join("\n"), [existing({ id: "d1", firstName: "Ann", lastName: "Alpha" })]);
    expect(result.rows[1]).toMatchObject({ status: "NEW", alternateFor: null });
    expect(result.rows[1].reasons.join(" ")).toContain("not a regular delegate of this church, so it was left blank");
  });

  it("links an alternate to the first line when the file names the same regular twice", () => {
    const result = plan([ALT_HEADER, "Ann Alpha,Maple Grove,North,regular,,", "Ann Alpha,Maple Grove,North,regular,,", "Bo Beta,Maple Grove,North,alternate,,Ann Alpha"].join("\n"));
    expect(result.rows[1].status).toBe("PROBLEM");
    expect(result.rows[2].alternateFor).toEqual({ kind: "file", line: 2 });
  });

  it("says the current link was kept when a saved alternate's cell cannot be used", () => {
    const stored = [existing({ id: "d1", firstName: "Ann", lastName: "Alpha" }), existing({ id: "d2", firstName: "Bo", lastName: "Beta", delegateType: "ALTERNATE", alternateForId: "d1" })];
    const result = plan([ALT_HEADER, "Bo Beta,Maple Grove,North,alternate,,Nobody Here"].join("\n"), stored);
    expect(result.rows[0].reasons.join(" ")).toContain("the current link was kept");
    expect(result.rows[0].reasons.join(" ")).not.toContain("left blank");
  });

  it("notes a new row added beside two email-less delegates of the same name and church", () => {
    const stored = [existing({ id: "d1" }), existing({ id: "d2" })];
    const result = plan([HEADER, "Avery Sample,Maple Grove,North,regular,avery@example.test"].join("\n"), stored);
    expect(result.rows[0].status).toBe("NEW");
    expect(result.rows[0].reasons[0]).toContain("added as another person");
  });

  it("keeps a stored area and email when the file leaves them blank", () => {
    const result = plan([HEADER, "Avery Sample,Maple Grove,,regular,"].join("\n"), [existing({ id: "d1", area: "North", email: "avery@example.test" })]);
    // No email in the file: matched by name and church, and the stored email is kept.
    expect(result.rows[0].status).toBe("UNCHANGED");
    expect(result.rows[0].fields).toMatchObject({ area: "North", email: "avery@example.test" });
  });

  it("is idempotent: planning the same file against what it produced changes nothing", () => {
    const csv = [HEADER, "Avery Sample,Maple Grove,North,regular,avery@example.test", "Blake Sample,Maple Grove,North,alternate,"].join("\n");
    const first = plan(csv);
    expect(first.counts.NEW).toBe(2);
    const stored = first.rows.map((row, index) => ({ ...row.fields!, id: `d${index}`, alternateForId: null }));
    const second = plan(csv, stored);
    expect(second.counts).toEqual({ NEW: 0, UPDATED: 0, UNCHANGED: 2, PROBLEM: 0 });
  });

  it("flags the same person twice in one file, by email and by name", () => {
    const result = plan([HEADER, "Avery Sample,Maple Grove,N,regular,avery@example.test", "A Sample,Elm,N,regular,avery@example.test", "Avery Sample,Maple Grove,N,regular,"].join("\n"));
    expect(result.rows.map((row) => row.status)).toEqual(["NEW", "PROBLEM", "PROBLEM"]);
    expect(result.rows[1].reasons[0]).toContain("line 2");
  });

  it("keeps two people with the same name and church apart when both have emails", () => {
    const result = plan([HEADER, "Avery Sample,Maple Grove,N,regular,a1@example.test", "Avery Sample,Maple Grove,N,regular,a2@example.test"].join("\n"));
    expect(result.counts.NEW).toBe(2);
  });

  it("refuses a row with no email when two stored delegates share its name and church", () => {
    const result = plan([HEADER, "Avery Sample,Maple Grove,N,regular,"].join("\n"), [existing({ id: "d1", email: "a1@example.test" }), existing({ id: "d2", email: "a2@example.test" })]);
    expect(result.rows[0].status).toBe("PROBLEM");
    expect(result.rows[0].reasons[0]).toMatch(/add|email/i);
  });

  it("links an alternate to a regular delegate of the same church, stored or in the file", () => {
    const csv = "name,church,area,type,email,alternate for\nAvery Sample,Maple Grove,N,regular,,\nCasey Alt,Maple Grove,N,alternate,,Avery Sample\nDrew Alt,Maple Grove,N,alternate,,Nobody Here\nEli Obs,Maple Grove,N,observer,,Avery Sample\n";
    const result = plan(csv);
    expect(result.rows[1].alternateFor).toEqual({ kind: "file", line: 2 });
    expect(result.rows[2].alternateFor).toBeNull();
    expect(result.rows[2].reasons.join(" ")).toMatch(/left blank/);
    expect(result.rows[3].reasons.join(" ")).toMatch(/ignored/);
    const stored = plan(csv).rows.map((row, index) => ({ ...row.fields!, id: `d${index}`, alternateForId: index === 1 ? "d0" : null }));
    const again = plan(csv, stored);
    expect(again.rows[1].status).toBe("UNCHANGED");
    expect(again.rows[1].alternateFor).toEqual({ kind: "existing", id: "d0" });
  });

  it("changes the digest only when what would be written changes", () => {
    const csv = [HEADER, "Avery Sample,Maple Grove,N,regular,"].join("\n");
    expect(plan(csv).digest).toBe(plan(csv).digest);
    expect(plan(`${csv}\nBlake Sample,Maple Grove,N,regular,`).digest).not.toBe(plan(csv).digest);
  });

  it("builds a preview that names rows but carries no email", () => {
    const parsed = parseDelegateCsv([HEADER, "Avery Sample,Maple Grove,N,at large,avery@example.test", "Bad,,N,regular,"].join("\n"));
    const rows = previewRows(planDelegateImport(parsed, []), parsed);
    expect(rows[0]).toEqual({ line: 2, status: "NEW", name: "Avery Sample", church: "Maple Grove", type: "Delegate at large", reasons: [] });
    expect(rows[1].status).toBe("PROBLEM");
    expect(JSON.stringify(rows)).not.toContain("example.test");
  });
});

const record = (overrides: Partial<DelegateRecord> & { id: string }): DelegateRecord => ({
  firstName: "Avery",
  lastName: "Sample",
  churchName: "Maple Grove",
  area: "North",
  delegateType: "REGULAR",
  email: null,
  alternateForId: null,
  alternateForName: null,
  churchLinked: false,
  ...overrides,
});

describe("the list (#2047)", () => {
  const rows = [
    record({ id: "1", firstName: "Zed", lastName: "Alpha", churchName: "Elm", area: "South", delegateType: "AT_LARGE" }),
    record({ id: "2", firstName: "Avery", lastName: "Beta", churchName: "Maple Grove", area: "North" }),
    record({ id: "3", firstName: "Blake", lastName: "Beta", churchName: "maple  grove", area: "north", delegateType: "ALTERNATE" }),
  ];

  it("counts regular and at-large delegates apart", () => {
    expect(delegateCounts(rows)).toEqual({ REGULAR: 1, AT_LARGE: 1, ALTERNATE: 1, OBSERVER: 0, total: 3 });
  });

  it("searches by name in either order, and filters by church, area and type", () => {
    expect(filterDelegates(rows, parseDelegateFilters({ q: "beta, avery" })).map((row) => row.id)).toEqual(["2"]);
    expect(filterDelegates(rows, parseDelegateFilters({ church: "Maple Grove" })).map((row) => row.id)).toEqual(["2", "3"]);
    expect(filterDelegates(rows, parseDelegateFilters({ area: "NORTH" })).map((row) => row.id)).toEqual(["2", "3"]);
    expect(filterDelegates(rows, parseDelegateFilters({ type: "AT_LARGE" })).map((row) => row.id)).toEqual(["1"]);
    expect(filterDelegates(rows, parseDelegateFilters({ type: "bogus" })).map((row) => row.id)).toEqual(["1", "2", "3"]);
  });

  it("sorts by last name by default and by a whitelisted column both ways", () => {
    expect(sortDelegates(rows).map((row) => row.id)).toEqual(["1", "2", "3"]);
    expect(sortDelegates(rows, { key: "name", dir: "desc" }).map((row) => row.id)).toEqual(["3", "2", "1"]);
    expect(sortDelegates(rows, { key: "type", dir: "asc" }).map((row) => row.id)).toEqual(["2", "1", "3"]);
    expect(sortDelegates(rows, { key: "church", dir: "asc" }).map((row) => row.id)[0]).toBe("1");
  });

  it("lists each church and area once for the filter choices", () => {
    expect(filterChoices(rows)).toEqual({ churches: ["Elm", "Maple Grove"], areas: ["North", "South"] });
  });

  it("keeps the filters and a non-default order in the address", () => {
    const filters = parseDelegateFilters({ q: "avery", type: "REGULAR" });
    expect(delegateQueryString(filters, { key: "name", dir: "asc" })).toBe("?q=avery&type=REGULAR");
    expect(delegateQueryString(filters, { key: "church", dir: "desc" }, { page: "2" })).toBe("?q=avery&type=REGULAR&sort=church&dir=desc&page=2");
  });
});

describe("the hand-entered delegate (#2047)", () => {
  const valid = { firstName: " Avery ", lastName: "Sample", churchName: "Maple Grove", delegateType: "REGULAR", email: " AVERY@example.test " };

  it("trims, lowercases the email and defaults the rest", () => {
    expect(delegateFormSchema.parse(valid)).toMatchObject({ firstName: "Avery", email: "avery@example.test", area: "", alternateForId: null });
  });

  it("explains each problem", () => {
    expect(delegateFormSchema.safeParse({ ...valid, firstName: " " }).error?.issues[0].message).toBe("Enter a first name.");
    expect(delegateFormSchema.safeParse({ ...valid, delegateType: "PASTOR" }).error?.issues[0].message).toBe("Choose a delegate type.");
    expect(delegateFormSchema.safeParse({ ...valid, email: "nope" }).error?.issues[0].message).toMatch(/valid email/);
    expect(delegateFormSchema.safeParse({ ...valid, lastName: "=cmd" }).error?.issues[0].message).toMatch(/letter or number/);
    expect(delegateFormSchema.safeParse({ ...valid, alternateForId: "abc" }).error?.issues[0].message).toMatch(/Only an alternate/);
    expect(delegateFormSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
});

describe("the export (#2047)", () => {
  it("writes the import's columns and guards formula cells", () => {
    const csv = toCsv(delegateCsvRows([record({ id: "1", firstName: "=Avery", churchName: "Maple Grove", email: "a@example.test", delegateType: "ALTERNATE", alternateForName: "Blake Sample" })]));
    const [header, line] = csv.trim().split("\r\n");
    expect(header).toBe('"Last name","First name","Church","Area","Type","Email","Alternate for"');
    expect(line).toBe('"Sample","\'=Avery","Maple Grove","North","Alternate","a@example.test","Blake Sample"');
  });

  it("round-trips a name that starts with a dash without keeping the guard quote", () => {
    const stored = [record({ id: "1", firstName: "-Avery", email: "a@example.test" })];
    const csv = toCsv(delegateCsvRows(stored));
    expect(csv).toContain("\"'-Avery\"");
    const parsed = parseDelegateCsv(csv);
    expect(parsed[0].fields?.firstName).toBe("-Avery");
    expect(planDelegateImport(parsed, stored.map((row) => ({ ...row }))).counts).toEqual({ NEW: 0, UPDATED: 0, UNCHANGED: 1, PROBLEM: 0 });
  });

  it("round-trips: an exported list imports as unchanged", () => {
    const stored = [
      record({ id: "1", firstName: "Avery", email: "a@example.test" }),
      record({ id: "2", firstName: "Blake", lastName: "Alt", delegateType: "ALTERNATE", alternateForId: "1", alternateForName: "Avery Sample" }),
    ];
    const csv = toCsv(delegateCsvRows(stored)).replaceAll("'", "");
    const result = planDelegateImport(parseDelegateCsv(csv), stored.map((row) => ({ ...row })));
    expect(result.counts).toEqual({ NEW: 0, UPDATED: 0, UNCHANGED: 2, PROBLEM: 0 });
  });
});
