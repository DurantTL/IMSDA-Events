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

/** The sample forms (#2099) hold no club data, so the staff pages and routes that manage them may import that one module. */
const SAMPLE_ADMIN = /^(app\/\(workspace\)\/admin\/club-forms\/made-form-samples\/|app\/api\/admin\/club-forms\/made-form-samples\/)/;

describe("club-made forms stay inside the club (#2098)", { timeout: 30_000 }, () => {
  const files = sourceFiles(root);
  const touching = (pattern: RegExp) => files.filter((file) => pattern.test(readFileSync(join(root, file), "utf8")));

  it("reads the new tables only from the club-made forms module and the link email hooks", () => {
    const readers = touching(/\bclubMadeForm(?:Link|Reply)?\b/);
    expect(readers.filter((file) => !ALLOWED.some((pattern) => pattern.test(file))), "unexpected readers").toEqual([]);
  });

  it("keeps staff, admin and area pages and routes from importing the club-made forms module", () => {
    const importers = touching(/@\/modules\/club-made-forms\//).filter((file) => !/^(modules\/club-made-forms\/|modules\/communications\/|modules\/club-analytics\/repository\.ts$)/.test(file));
    // #1560: the Club portal usage page reads counts through the usage reader only (ids and dates, no form content).
    // #2099: the helper pages and routes (Shared with you) import only the help-access functions, which read through a live grant.
    for (const file of importers) {
      if (SAMPLE_ADMIN.test(file)) continue;
      expect(file, "only the club's own pages, routes and components may import it").toMatch(/^(app\/\(public\)\/account\/\(portal\)\/clubs\/\[organizationId\]\/forms\/|app\/\(public\)\/club-made-forms\/|app\/api\/attendee\/clubs\/\[organizationId\]\/forms\/made\/|app\/api\/public\/club-made-forms\/|components\/club-made-form|app\/\(public\)\/account\/\(portal\)\/area-clubs\/shared-forms\/|app\/\(workspace\)\/home\/shared-forms\/|app\/api\/attendee\/area-clubs\/shared-forms\/|app\/api\/staff\/shared-forms\/)/);
    }
    expect(importers.length).toBeGreaterThan(0);
  });

  it("lets only the sample management pages and routes under admin import the module, and only its samples file (#2099)", () => {
    const admins = touching(/@\/modules\/club-made-forms\//).filter((file) => SAMPLE_ADMIN.test(file));
    expect(admins.length).toBeGreaterThan(0);
    for (const file of admins) {
      const imports = [...readFileSync(join(root, file), "utf8").matchAll(/@\/modules\/club-made-forms\/([a-z-]+)/g)].map((match) => match[1]);
      expect(imports.filter((name) => name !== "samples"), file).toEqual([]);
    }
  });

  it("does not add club-made forms to any conference club form table", () => {
    const readers = touching(/clubFormSubmission|clubFormTemplate|clubFormLink/).filter((file) => /^modules\/club-made-forms\//.test(file));
    expect(readers).toEqual([]);
  });

  it("reads help grants only in the help access module, and lets helper pages import only its access functions (#2099)", () => {
    expect(touching(/clubMadeFormHelpGrant/), "unexpected readers of help grants").toEqual(["modules/club-made-forms/help-access.ts"]);
    const helperFiles = files.filter((file) => /^(app\/\(public\)\/account\/\(portal\)\/area-clubs\/shared-forms\/|app\/\(workspace\)\/home\/shared-forms\/|app\/api\/attendee\/area-clubs\/shared-forms\/|app\/api\/staff\/shared-forms\/)/.test(file));
    expect(helperFiles.length).toBeGreaterThan(0);
    for (const file of helperFiles) {
      const imports = [...readFileSync(join(root, file), "utf8").matchAll(/@\/modules\/club-made-forms\/([a-z-]+)/g)].map((match) => match[1]);
      expect(imports.filter((name) => !["access", "help-access"].includes(name)), `${file} imports`).toEqual([]);
    }
  });
});
