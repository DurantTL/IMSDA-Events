import { vi } from "vitest";

// Many tests mock the database with only what their code reads. Every access check now also asks whether the person is a
// union copy's Union Admin (#2365), which reads two tables those mocks don't have. By default tests see a copy that is
// not a union's, which is how this app ships. tests/union-admin-2365.test.ts opts out with vi.unmock and checks the rule
// itself, including that a grant has no effect while the setting is off.
vi.mock("@/modules/access/union-copy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/access/union-copy")>()),
  isUnionCopy: async () => false,
  unionAdministratorFromGrant: async () => false,
  hasActiveUnionAdministratorGrant: async () => false,
  eventAdminOpensClubFormAnswers: async () => true,
}));
