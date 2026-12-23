import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fastLane, MAX_FILES, MAX_LINES } from "../scripts/ci/fast-lane.mjs";

// docs/FAST-LANE.md: what an "[urgent]" pull request may skip, and what it never may.
const file = (name: string, lines = 10) => ({ path: name, lines });
const urgent = (...files: ReturnType<typeof file>[]) => fastLane("[urgent] Fix it", files);

describe("CI fast lane", () => {
  it("is only used when the title starts with [urgent]", () => {
    expect(fastLane("Fix an urgent thing", [file("components/a.tsx")]).fast).toBe(false);
    expect(urgent(file("components/a.tsx"), file("modules/help/guides.ts"), file("tests/a.test.ts")).fast).toBe(true);
  });

  it.each([
    "prisma/schema.prisma",
    "prisma/migrations/x/migration.sql",
    "modules/payments/a.ts",
    "modules/club-payments/a.ts",
    "modules/registrations/a.ts",
    "app/api/public/register/route.ts",
    "components/promo-code-form.tsx",
    "modules/health-records/a.ts",
    "modules/consent/a.ts",
    "modules/attendee-accounts/a.ts",
    "app/(public)/sign-in/page.tsx",
    "modules/access/a.ts",
    "modules/security/a.ts",
    "app/api/staff/route.ts",
    "proxy.ts",
    "package.json",
    ".github/workflows/ci.yml",
    "scripts/ci/fast-lane.mjs",
    "modules/club-forms/submissions.ts",
    "modules/club-rosters/repository.ts",
    "modules/forms/public-repository.ts",
    "modules/people/merge.ts",
    "modules/a-new-module/a.ts",
    "lib/logger.ts",
    "components/mfa-manager.tsx",
    "app/(workspace)/finance/page.tsx",
    "components/a/route.ts",
    "tests/setup/a.ts",
    "tests/fixtures/style-token-baseline-1770.json",
    "prisma.config.ts",
  ])("refuses %s", (name) => {
    expect(urgent(file("components/a.tsx"), file(name)).fast).toBe(false);
  });

  it("refuses a change that is not small, and an empty one", () => {
    const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => file(`components/c${i}.tsx`, 1));
    expect(urgent(...many).fast).toBe(false);
    expect(urgent(file("components/a.tsx", MAX_LINES + 1)).fast).toBe(false);
    expect(urgent(file("components/a.tsx"), file("tests/big.test.ts", MAX_LINES + 1)).fast).toBe(true);
    expect(urgent().fast).toBe(false);
  });

  it("is wired into CI, with the full set after the merge and a report if it fails", () => {
    const workflow = readFileSync(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("git show HEAD^1:scripts/ci/fast-lane.mjs");
    expect(workflow).toContain("|| echo false");
    expect(workflow).toContain("gh issue create");
    const after = readFileSync(path.join(process.cwd(), ".github/workflows/after-urgent-merge.yml"), "utf8");
    expect(after).toContain("gh workflow run ci.yml");
    expect(after).not.toContain("concurrency:");
  });
});
