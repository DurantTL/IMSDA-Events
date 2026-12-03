import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { HonorRequirementPanels } from "@/components/honor-requirements";
import {
  parseHonorFactsHtml, wikiAnswerKeyTitle, wikiAnswerKeyUrl, wikiHonorTitle, wikiPageExists, wikiPageExistsApiUrl,
} from "@/modules/requirements/honor-facts";
import { requirementSourceForUrl } from "@/modules/requirements/sources";

const header = (level: string, year: string, authority: string) => `
  <div class="header-items">
    <div id="honorlevel" class="header-item header-item--bottom"><p>Skill Level</p><p>${level}</p></div>
    <div id="honoryear" class="header-item header-item--bottom"><p>Year</p><p>${year}</p></div>
    <div id="honorinstitution" class="header-item header-item--bottom"><p>Approval authority</p><p>${authority}</p></div>
  </div><p>Sample overview text that is never read.</p>`;

describe("honor wiki facts reader (#2111)", () => {
  it("reads skill level, year and approval authority from the print header", () => {
    expect(parseHonorFactsHtml(header("1", "1928", "General Conference"))).toEqual({ skillLevel: 1, yearIntroduced: 1928, approvalAuthority: "General Conference" });
    expect(parseHonorFactsHtml(header("3", "2010", "North American &amp; Division"))).toEqual({ skillLevel: 3, yearIntroduced: 2010, approvalAuthority: "North American & Division" });
  });

  it("leaves out a fact that is missing or doesn't look right", () => {
    expect(parseHonorFactsHtml(header("4", "recent", ""))).toEqual({});
    expect(parseHonorFactsHtml("<div id=\"honorlevel\"><p>Skill Level</p></div><p>nothing else</p>")).toEqual({});
    expect(parseHonorFactsHtml("")).toEqual({});
  });

  it("names the main page, the answer key page and its address, which is a recorded source", () => {
    expect(wikiHonorTitle(" Sample Birds ")).toBe("AY Honors/Sample Birds");
    expect(wikiAnswerKeyTitle("Sample Birds")).toBe("AY Honors/Sample Birds/Answer Key");
    expect(wikiAnswerKeyUrl("Sample Birds")).toBe("https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Birds/Answer_Key");
    expect(requirementSourceForUrl(wikiAnswerKeyUrl("Sample Birds"))?.key).toBe("pathfinder-wiki");
    expect(wikiPageExistsApiUrl("AY Honors/Sample Birds/Answer Key")).toContain("action=query");
  });

  it("tells an existing page from a missing one in the query answer", () => {
    expect(wikiPageExists({ query: { pages: [{ pageid: 5, title: "AY Honors/Sample Birds/Answer Key" }] } })).toBe(true);
    expect(wikiPageExists({ query: { pages: [{ title: "AY Honors/Sample Birds/Answer Key", missing: true }] } })).toBe(false);
    expect(wikiPageExists({})).toBe(false);
    expect(wikiPageExists(null)).toBe(false);
  });
});

describe("honor facts on the honor pages (#2111)", () => {
  const base = { code: "SAMPLE-BIRDS", category: null, isActive: true };
  const html = (honor: Record<string, unknown>) => renderToStaticMarkup(createElement(HonorRequirementPanels, { emptyHint: "Import them.", honor: { ...base, ...honor }, requirements: null }));

  it("shows the facts, master awards and answer key link that are set", () => {
    const out = html({
      skillLevel: 2, yearIntroduced: 1928, approvalAuthority: "General Conference",
      answerKeyUrl: "https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Birds/Answer_Key",
      masterAwards: ["Sample Master Award", "Another Sample Award"],
    });
    expect(out).toContain("Skill level: 2");
    expect(out).toContain("Year introduced: 1928");
    expect(out).toContain("Approval authority: General Conference");
    expect(out).toContain("Counts toward: Sample Master Award, Another Sample Award");
    expect(out).toContain('href="https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Birds/Answer_Key"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain("Answer key on the Pathfinder Wiki");
  });

  it("shows nothing extra when the facts are not set, or when the address is not a recorded source", () => {
    const out = html({ skillLevel: null, yearIntroduced: null, approvalAuthority: null, answerKeyUrl: "https://example.com/key", masterAwards: [] });
    expect(out).not.toMatch(/Skill level|Year introduced|Approval authority|Counts toward|Answer key/);
    expect(html({})).not.toMatch(/Skill level|Counts toward|data-answer-key-link/);
  });
});

describe("honor wiki facts migration (#2111)", () => {
  const sql = readFileSync("prisma/migrations/20270199800000_honor_wiki_facts/migration.sql", "utf8");

  it("adds four nullable columns and backfills nothing", () => {
    expect(sql).not.toMatch(/\bDROP\b|\bUPDATE\b|\bNOT NULL\b|\bDEFAULT\b/);
    for (const column of ["skillLevel", "yearIntroduced", "approvalAuthority", "answerKeyUrl"]) expect(sql).toContain(`ADD COLUMN "${column}"`);
  });
});
