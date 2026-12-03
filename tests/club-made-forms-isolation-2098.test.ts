import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Club-made forms (#2098) are private to the club. Their tables are read only by the club-made forms module, the
 * email delivery hooks that mint and retire their links, and the club-made form pages and routes. No conference
 * club forms code, export, staff page or area page may touch them.
 */

const root = process.cwd();
const SKIP = new Set(["node_modules", ".next", ".git", "prisma", "tests", "docs", ".claude", "scripts"]);

function sourceFiles(dir: string, found: string[] = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, found);
    else if (/\.(ts|tsx)$/.test(entry)) found.push(relative(root, full));
  }
  return found;
}

const ALLOWED = [
  /^modules\/club-made-forms\//,
  /^modules\/communications\/(email-delivery|resend-webhook-repository|ses-event-repository)\.ts$/,
];

describe("club-made forms stay inside the club (#2098)", { timeout: 30_000 }, () => {
  const files = sourceFiles(root);
  const touching = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(join(root, file), "utf8")));

  it("reads the new tables only from the club-made forms module and the link email hooks", () => {
    const readers = touching(/\bclubMadeForm(?:Link|Reply)?\b/);
    expect(readers.filter((file) => !ALLOWED.some((pattern) => pattern.test(file))), "unexpected readers").toEqual([]);
  });

  it("keeps staff, admin and area pages and routes from importing the club-made forms module", () => {
    const importers = touching(/@\/modules\/club-made-forms\//).filter((file) => !/^(modules\/club-made-forms\/|modules\/communications\/)/.test(file));
    for (const file of importers) {
      expect(file, "only the club's own pages, routes and components may import it").toMatch(/^(app\/\(public\)\/account\/\(portal\)\/clubs\/\[organizationId\]\/forms\/|app\/\(public\)\/club-made-forms\/|app\/api\/attendee\/clubs\/\[organizationId\]\/forms\/made\/|app\/api\/public\/club-made-forms\/|components\/club-made-form)/);
    }
    expect(importers.length).toBeGreaterThan(0);
  });

  it("does not add club-made forms to any conference club form table", () => {
    const readers = touching(/clubFormSubmission|clubFormTemplate|clubFormLink/).filter((file) => /^modules\/club-made-forms\//.test(file));
    expect(readers).toEqual([]);
  });
});
