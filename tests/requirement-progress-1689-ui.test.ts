import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Requirement tracking (#1689): where the tool shows up, and that the migration is additive. Source scans; synthetic only. */

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("a club that never switches it on sees nothing new", () => {
  const workspace = read("components/club-honors-workspace.tsx");

  it("shows the Requirements button only for an in-progress honor, when the switch is on, and never read-only or for staff", () => {
    expect(workspace).toContain('requirementTracking = false');
    expect(workspace).toContain('requirementTracking && !readOnly && !staff && entry.status === "IN_PROGRESS"');
    expect(workspace).toContain("historyFor && requirementsFor && requirementTracking && !readOnly && !staff");
  });

  it("reads the switch on the club's Honors page and passes it down", () => {
    const page = read("app/(public)/account/(portal)/clubs/[organizationId]/honors/page.tsx");
    expect(page).toContain("isClubFeatureEnabled(organizationId, REQUIREMENT_TRACKING_FEATURE_KEY)");
    expect(page).toContain("requirementTracking={requirementTracking}");
  });

  it("is not passed by the Area Coordinator or staff honors pages", () => {
    for (const path of ["app/(public)/account/(portal)/area/[organizationId]/honors/page.tsx", "app/(workspace)/admin/organizations/[organizationId]/club/honors/page.tsx"]) {
      try {
        expect(read(path)).not.toContain("requirementTracking");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  });
});

describe("the dialog", () => {
  const workspace = read("components/club-honors-workspace.tsx");
  const dialog = read("components/honor-requirement-progress.tsx");

  it("asks before unticking and before marking complete, and shows Saving while it works", () => {
    expect(dialog).toContain('confirmLabel="Untick"');
    expect(dialog).toContain('confirmLabel="Mark honor complete"');
    expect(dialog).toContain('submittingLabel="Saving…"');
  });

  it("offers Mark honor complete only to a director or deputy; a registrar sees a plain note", () => {
    expect(dialog).toContain("view.canComplete && canSignOff && (");
    expect(dialog).toContain("view.canComplete && !canSignOff &&");
    expect(dialog).toContain("A director or deputy marks the honor complete.");
  });

  it("gets canSignOff from the page the way canVoid is passed", () => {
    const page = read("app/(public)/account/(portal)/clubs/[organizationId]/honors/page.tsx");
    expect(page).toContain("canSignOff={access.capabilities.manageTeam}");
    expect(workspace).toContain("canSignOff={canSignOff}");
  });

  it("never sends a signer: the server signs with the signed-in leader", () => {
    expect(dialog).not.toMatch(/signedOffBy[A-Za-z]*Id/);
  });
});

describe("the migration", () => {
  const sql = read("prisma/migrations/20270201600000_requirement_progress/migration.sql");

  it("is additive: one new table, no drops and no changes to existing columns", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/ALTER COLUMN/i);
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(sql).not.toMatch(/ALTER TABLE "(?!RequirementProgress")/);
  });

  it("keeps one tick per club, person, subject and requirement, and a real date and at most one signer", () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX[^\n]+\("organizationId", "personId", "kind", "subjectId", "requirementKey"\)/);
    expect(sql).toMatch(/CHECK \("completedOn" ~ /);
    expect(sql).toMatch(/CHECK \("signedOffByAccountId" IS NULL OR "signedOffByUserId" IS NULL\)/);
  });
});
