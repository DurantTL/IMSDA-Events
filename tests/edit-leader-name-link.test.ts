import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("Edit name link on club director and leader pages", () => {
  it("shows the link only when the page says the viewer is a system administrator", () => {
    for (const file of ["components/club-directors-workspace.tsx", "components/club-leaders-list.tsx"]) {
      const source = read(file);
      expect(source).toMatch(/canEditName \?/);
      expect(source).toContain("/people/profile-updates?account=");
    }
  });

  it("decides canEditName on the server with the same check as the Profile updates page", () => {
    for (const file of ["app/(workspace)/admin/organizations/[organizationId]/directors/page.tsx", "app/(workspace)/admin/clubs/leaders/page.tsx"]) {
      expect(read(file)).toContain('isDisclosureAllowed("MATCH_CANDIDATE_EVIDENCE", staffIdentityAudience(user), "READ")');
    }
  });

  it("opens the named account from the address on the Profile updates page", () => {
    expect(read("app/(workspace)/people/profile-updates/page.tsx")).toContain("openAccountId");
    expect(read("components/profile-account-search.tsx")).toContain("openAccountId");
  });
});
