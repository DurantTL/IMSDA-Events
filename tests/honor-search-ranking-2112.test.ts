import { describe, expect, it } from "vitest";
import { filterHonorsByWordPrefix, searchHonors } from "@/modules/honors/honor-search";
import { requirementSearchWords, requirementSnippet } from "@/modules/requirements/search";

// #2112: ranked, forgiving honor search. Synthetic honors only.
const honors = [
  { id: "1", name: "Abseiling", code: "SAMPLE-001", catalogNumber: "AS-0101" },
  { id: "2", name: "Abseiling - Advanced", code: "SAMPLE-002" },
  { id: "3", name: "Aboriginal Lore", code: "SAMPLE-003" },
  { id: "4", name: "Birds" },
  { id: "5", name: "Camping Skills I" },
  { id: "6", name: "Camping Skills II" },
  { id: "7", name: "Dams & Hydroelectricity" },
  { id: "8", name: "First Aid - Advanced" },
  { id: "9", name: "Knots" },
  { id: "10", name: "Hiker's Guide" },
  { id: "11", name: "Adventist Heritage" },
  { id: "12", name: "Insects" },
  { id: "13", name: "Basic Rescue" },
];
const names = (query: string) => searchHonors(honors, query).map((match) => match.option.name);
const kinds = (query: string) => searchHonors(honors, query).map((match) => `${match.option.name}:${match.kind}`);

describe("honor ranking (#2112)", () => {
  it("keeps everything, in order, for a blank query", () => {
    expect(names("")).toEqual(honors.map((honor) => honor.name));
    expect(names("   ")).toEqual(honors.map((honor) => honor.name));
  });

  it("lists today's word-prefix matches first and in their order, with the exact name on top", () => {
    expect(names("ab")).toEqual(["Abseiling", "Abseiling - Advanced", "Aboriginal Lore"]);
    expect(filterHonorsByWordPrefix(honors, "ab").map((honor) => honor.name)).toEqual(names("ab"));
    expect(kinds("abseiling")).toEqual(["Abseiling:exact", "Abseiling - Advanced:starts"]);
    expect(kinds("advanced")[0]).toBe("Abseiling - Advanced:words");
  });

  it("finds a typo as a similar name, after the real matches", () => {
    expect(kinds("knott")).toEqual(["Knots:similar"]);
    expect(kinds("birdes")).toEqual(["Birds:similar"]);
    expect(kinds("abseilng")).toEqual(["Abseiling:similar", "Abseiling - Advanced:similar"]);
    // a swap of two letters
    expect(names("bidrs")).toEqual(["Birds"]);
  });

  it("allows two edits only from eight letters, and never for short words", () => {
    expect(names("hydroelectrisity")).toEqual(["Dams & Hydroelectricity"]);
    expect(names("abseilxxxg")).toEqual([]);
    expect(names("bxxd")).toEqual([]);
    expect(names("brd")).toEqual([]);
    expect(names("nots")).toEqual([]);
  });

  it("treats & and and, numerals and digits, plurals and adv as the same", () => {
    expect(names("dams and hydroelectricity")).toEqual(["Dams & Hydroelectricity"]);
    expect(names("dam & hydroelectricity")).toEqual(["Dams & Hydroelectricity"]);
    expect(names("camping skills 2")).toEqual(["Camping Skills II"]);
    expect(kinds("camping skills 1")).toEqual(["Camping Skills I:exact"]);
    expect(names("camping skill iii")).toEqual([]);
    expect(names("bird")).toEqual(["Birds"]);
    expect(names("knot")).toEqual(["Knots"]);
    expect(names("first aid adv")).toEqual(["First Aid - Advanced"]);
    expect(names("hikers guide")).toEqual(["Hiker's Guide"]);
  });

  it("keeps the typed word as well as its folded form, so folding never hides a real word", () => {
    expect(names("adv")).toEqual(expect.arrayContaining(["Adventist Heritage", "Abseiling - Advanced", "First Aid - Advanced"]));
    expect(names("ad")).toEqual(expect.arrayContaining(["Adventist Heritage", "Abseiling - Advanced"]));
    expect(names("i")).toEqual(expect.arrayContaining(["Insects", "Camping Skills I", "Camping Skills II"]));
    expect(names("ii")).toEqual(expect.arrayContaining(["Camping Skills II"]));
    expect(names("ii")).not.toContain("Insects");
    expect(names("basi")).toEqual(["Basic Rescue"]);
    expect(names("adventist")).toEqual(["Adventist Heritage"]);
  });

  it("ignores punctuation and accents", () => {
    expect(names("FIRST-AID: advanced!")).toEqual(["First Aid - Advanced"]);
    expect(searchHonors([{ name: "Café Skills" }], "cafe skills")).toHaveLength(1);
  });

  it("matches a code or catalog number last, never above a name match", () => {
    expect(kinds("as-0101")).toEqual(["Abseiling:code"]);
    expect(names("sample 002")).toEqual(["Abseiling - Advanced"]);
    expect(names("sample")).toEqual(["Aboriginal Lore", "Abseiling", "Abseiling - Advanced"]);
    expect(kinds("ab")[0]).toBe("Abseiling:starts");
  });

  it("sorts similar names by name and never mutates the input", () => {
    const input = [{ name: "Zebra Care" }, { name: "Zebras" }, { name: "Zebre" }];
    const before = JSON.stringify(input);
    expect(searchHonors(input, "zebrz").map((match) => match.option.name)).toEqual(["Zebra Care", "Zebras", "Zebre"]);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("requirement search words and snippets (#2112)", () => {
  it("reads letters and digits, caps the length and words, and needs a word of 3+ characters", () => {
    expect(requirementSearchWords("Tie  KNOTS, bowline!")).toEqual(["tie", "knots", "bowline"]);
    expect(requirementSearchWords("a b")).toBeNull();
    expect(requirementSearchWords("")).toBeNull();
    expect(requirementSearchWords(null)).toBeNull();
    expect(requirementSearchWords("one two three four five six seven")).toHaveLength(5);
    expect(requirementSearchWords(`${"x".repeat(200)} y`)).toEqual(["x".repeat(80)]);
    expect(requirementSearchWords("a'b c d feed")).toEqual(["ab", "c", "d", "feed"]);
  });

  it("shortens a long line around the first word that starts a word", () => {
    expect(requirementSnippet("Tie three sample knots.", ["knots"])).toBe("Tie three sample knots.");
    const long = `${"Intro words here. ".repeat(12)}Then build a bird feeder and hang it. ${"More words follow. ".repeat(12)}`;
    const snippet = requirementSnippet(long, ["feeder"]);
    expect(snippet).toContain("feeder");
    expect(snippet.length).toBeLessThanOrEqual(146);
    expect(snippet.startsWith("...")).toBe(true);
    expect(snippet.endsWith("...")).toBe(true);
  });
});
