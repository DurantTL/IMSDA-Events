/**
 * Who approved an honor and whether AdventSource has a patch for it (#2134). Pure, so the catalog, the pickers and the
 * honor pages share one reading of `Honor.approvalAuthority` and `Honor.catalogNumber`.
 */

export type ApprovalGroup = "NAD" | "GC" | "OTHER" | "NONE";
export type ApprovalLabel = { short: string; spoken: string };

const clean = (value: string | null | undefined) => (value ?? "").trim();
const squash = (value: string) => value.toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Which group an authority belongs to. Blank is "NONE"; the two main authorities match by name or by their short form. */
export function approvalGroup(approvalAuthority: string | null | undefined): ApprovalGroup {
  const text = squash(clean(approvalAuthority));
  if (!text) return "NONE";
  if (text === "general conference" || text === "gc") return "GC";
  if (text === "north american division" || text === "nad") return "NAD";
  return "OTHER";
}

/**
 * The short label and its spoken form: "GC" for the General Conference, "NAD" for the North American Division, the
 * initials of another division ("South Pacific Division" is "SPD"), and nothing when unset.
 */
export function approvalLabel(approvalAuthority: string | null | undefined): ApprovalLabel | null {
  const value = clean(approvalAuthority);
  const group = approvalGroup(value);
  if (group === "NONE") return null;
  if (group === "GC") return { short: "GC", spoken: "Approved by the General Conference" };
  if (group === "NAD") return { short: "NAD", spoken: "Approved by the North American Division" };
  const words = value.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // One word that is already an abbreviation (for example "SPD") is kept; a single plain word is kept as written.
  const short = words.length === 1 ? words[0]! : words.map((word) => word[0]!.toLocaleUpperCase("en-US")).join("");
  return { short, spoken: /division|conference|union/i.test(value) ? `Approved by the ${value}` : `Approved by ${value}` };
}

/** Whether AdventSource has a patch: a catalog number is set. `undefined` (not loaded) is neither. */
export function hasPatch(catalogNumber: string | null | undefined): boolean | null {
  if (catalogNumber === undefined) return null;
  return clean(catalogNumber) !== "";
}

export const OPTIONAL_PATCH_NOTE = "Optional, no AdventSource patch";

/** Where an honor came from. Only a STANDARD honor can be on a patch order. */
export type HonorKindValue = "STANDARD" | "REGIONAL" | "CUSTOM";

export const REGIONAL_HONOR_NOTE = "Regional honor. The conference can't order this patch, so clubs find it themselves.";
export const CUSTOM_HONOR_NOTE = "Custom honor. The conference can't order this patch, so clubs find it themselves.";

/** The short label and the sentence for a REGIONAL or CUSTOM honor; null for a standard one or one whose kind was not loaded. */
export function honorKindLabel(kind: HonorKindValue | null | undefined): { short: string; note: string } | null {
  if (kind === "REGIONAL") return { short: "Regional", note: REGIONAL_HONOR_NOTE };
  if (kind === "CUSTOM") return { short: "Custom", note: CUSTOM_HONOR_NOTE };
  return null;
}

export type ApprovalFilter = "all" | ApprovalGroup;
export type PatchFilter = "all" | "has" | "none";

/** The staff catalog's "Approved by" filter. "all" keeps everything. Never mutates the input. */
export function filterByApproval<T extends { approvalAuthority?: string | null }>(honors: readonly T[], filter: ApprovalFilter): T[] {
  return filter === "all" ? [...honors] : honors.filter((honor) => approvalGroup(honor.approvalAuthority) === filter);
}

/** The staff catalog's "AdventSource patch" filter. "all" keeps everything. Never mutates the input. */
export function filterByPatch<T extends { catalogNumber?: string | null }>(honors: readonly T[], filter: PatchFilter): T[] {
  if (filter === "all") return [...honors];
  return honors.filter((honor) => hasPatch(honor.catalogNumber) === (filter === "has"));
}

/**
 * The main split: honors AdventSource stocks first, the optional ones after, the given order kept inside each group
 * (the catalog arrives by name). An honor whose catalog number was not loaded counts as stocked, so a list without
 * that field keeps its order. Never mutates the input.
 */
export function stockedFirst<T extends { catalogNumber?: string | null }>(honors: readonly T[]): T[] {
  return [
    ...honors.filter((honor) => hasPatch(honor.catalogNumber) !== false),
    ...honors.filter((honor) => hasPatch(honor.catalogNumber) === false),
  ];
}

/** 0 for stocked (or unknown), 1 for optional: the tie-break inside a match tier. */
export const stockRank = (honor: { catalogNumber?: string | null }) => (hasPatch(honor.catalogNumber) === false ? 1 : 0);

/**
 * Splits "GC" and "NAD" typed as whole words out of a search: they filter by approval authority and are not matched
 * against names. `text` is what is left to match.
 */
export function parseAuthorityWords(query: string | undefined): { groups: ReadonlySet<"GC" | "NAD">; text: string } {
  const groups = new Set<"GC" | "NAD">();
  const rest: string[] = [];
  for (const word of (query ?? "").split(/\s+/).filter(Boolean)) {
    const bare = word.toLocaleLowerCase("en-US").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (bare === "gc") groups.add("GC");
    else if (bare === "nad") groups.add("NAD");
    else rest.push(word);
  }
  return { groups, text: rest.join(" ") };
}
