import { beforeEach, describe, expect, it, vi } from "vitest";

/** Only a system administrator or an active Clubs Administrator can set who gets the submission summary, through the real gate. */
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), grantFindFirst: vi.fn(), save: vi.fn(), crossOrigin: vi.fn() }));

vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.crossOrigin }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ clubsAdministratorGrant: { findFirst: mocks.grantFindFirst } }) }));
vi.mock("@/modules/club-reports/submission-notices", () => ({ setSubmissionNoticeRecipients: mocks.save, SubmissionNoticeError: class extends Error {} }));

import { PUT } from "@/app/api/admin/club-reports/submission-notices/route";
import { SubmissionNoticeError } from "@/modules/club-reports/submission-notices";

type Role = "systemAdmin" | "clubsAdmin" | "revokedClubsAdmin" | "plainStaff";
const roles: Record<Role, { id: string; globalRole: "SYSTEM_ADMIN" | null }> = {
  systemAdmin: { id: "u-sys", globalRole: "SYSTEM_ADMIN" },
  clubsAdmin: { id: "u-clubs", globalRole: null },
  revokedClubsAdmin: { id: "u-revoked", globalRole: null },
  plainStaff: { id: "u-plain", globalRole: null },
};

function signInAs(role: Role) {
  const user = { ...roles[role], email: `${role}@imsda-events.test`, displayName: role };
  mocks.getCurrentSession.mockResolvedValue({ user });
  mocks.grantFindFirst.mockImplementation(async ({ where }: { where: { userId: string; revokedAt: null } }) => (
    role === "clubsAdmin" && where.userId === user.id && where.revokedAt === null ? { id: "grant-1" } : null
  ));
}

const call = (body: unknown = { recipients: "office@example.test" }) => PUT(new Request("https://events.imsda.test/api/admin/club-reports/submission-notices", {
  method: "PUT",
  headers: { "content-type": "application/json", origin: "https://events.imsda.test" },
  body: JSON.stringify(body),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.crossOrigin.mockReturnValue(null);
  mocks.save.mockResolvedValue({ recipients: ["office@example.test"] });
});

describe("setting who gets the Monthly Record submission summary", () => {
  for (const role of ["systemAdmin", "clubsAdmin"] as const) {
    it(`lets ${role} do it, as that user`, async () => {
      signInAs(role);
      expect((await call()).status).toBe(200);
      expect(mocks.save).toHaveBeenCalledWith("office@example.test", roles[role].id);
    });
  }
  for (const role of ["revokedClubsAdmin", "plainStaff"] as const) {
    it(`refuses ${role} with a 403 and changes nothing`, async () => {
      signInAs(role);
      expect((await call()).status).toBe(403);
      expect(mocks.save).not.toHaveBeenCalled();
    });
  }
  it("refuses no staff session with a 401 and a cross-origin request outright", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await call()).status).toBe(401);
    mocks.crossOrigin.mockReturnValue(Response.json({}, { status: 403 }));
    signInAs("clubsAdmin");
    expect((await call()).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("answers 400 for a bad body or a bad address", async () => {
    signInAs("clubsAdmin");
    expect((await call({ recipients: ["a"] })).status).toBe(400);
    mocks.save.mockRejectedValueOnce(new SubmissionNoticeError("Address 1: not an email."));
    expect((await call()).status).toBe(400);
  });
});
