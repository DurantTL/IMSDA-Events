import { decodeEntities, wikiPageUrl } from "@/modules/requirements/wiki-parser";

/**
 * The few facts an honor's Pathfinder Wiki page lists (#2111): skill level,
 * year introduced and approval authority, read from the page's print header,
 * plus the address of its Answer Key page. Used by the local script
 * `scripts/fetch-honor-requirements.ts`; the app never fetches the wiki. Only
 * the facts and an address are kept: no answer key text, no overview text.
 */
export type HonorFacts = {
  skillLevel?: number;
  yearIntroduced?: number;
  approvalAuthority?: string;
};

/** The value paragraph that follows the label paragraph inside `<div id="...">`, as plain text. */
function headerValue(html: string, id: string) {
  const block = new RegExp(`<div\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</div>`, "i").exec(html)?.[1];
  if (!block) return "";
  const paragraphs = [...block.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => decodeEntities(match[1]!.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim());
  return paragraphs[1] ?? "";
}

/** The facts found in a rendered honor page. A fact that is missing or doesn't look right is left out. */
export function parseHonorFactsHtml(html: string): HonorFacts {
  const facts: HonorFacts = {};
  const level = /^[1-3]$/.exec(headerValue(html, "honorlevel"));
  if (level) facts.skillLevel = Number(level[0]);
  const year = /^\d{4}$/.exec(headerValue(html, "honoryear"));
  if (year) facts.yearIntroduced = Number(year[0]);
  const authority = headerValue(html, "honorinstitution").slice(0, 120);
  if (authority) facts.approvalAuthority = authority;
  return facts;
}

/** The wiki page title of an honor's main page: "AY Honors/Birds". */
export function wikiHonorTitle(honorName: string) {
  return `AY Honors/${honorName.trim()}`;
}

/** The wiki page title of an honor's answer key: "AY Honors/Birds/Answer Key". */
export function wikiAnswerKeyTitle(honorName: string) {
  return `${wikiHonorTitle(honorName)}/Answer Key`;
}

/** The address a staff member or leader opens for the answer key. */
export function wikiAnswerKeyUrl(honorName: string) {
  return wikiPageUrl(wikiAnswerKeyTitle(honorName));
}

/** The query API address that says whether a title exists, following redirects. */
export function wikiPageExistsApiUrl(title: string) {
  const params = new URLSearchParams({ action: "query", titles: title, format: "json", formatversion: "2", redirects: "1" });
  return `https://wiki.pathfindersonline.org/api.php?${params.toString()}`;
}

/** Whether a query API answer says the page exists (a missing page has `missing: true`). */
export function wikiPageExists(body: unknown) {
  const pages = (body as { query?: { pages?: Array<{ missing?: boolean; invalid?: boolean }> } } | null)?.query?.pages;
  return Array.isArray(pages) && pages.length > 0 && pages.every((page) => !page.missing && !page.invalid);
}
