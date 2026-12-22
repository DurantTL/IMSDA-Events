import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  moduleOn: vi.fn(),
  ready: vi.fn(),
  findAttendee: vi.fn(),
  appleSigner: vi.fn(),
  publicPass: vi.fn(),
  accountPass: vi.fn(),
  attendee: vi.fn(),
  stepPending: vi.fn(),
  session: vi.fn(),
  rateLimit: vi.fn(),
  saveGoogle: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ registrationAttendee: { findUnique: mocks.findAttendee } }) }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.moduleOn }));
vi.mock("@/modules/system-admin/platform-settings", () => ({ getPlatformSettings: async () => ({ organizationName: "Sample Conference" }) }));
vi.mock("@/modules/wallet/settings", () => ({
  readyWalletProviders: mocks.ready,
  readAppleSigner: mocks.appleSigner,
  readGoogleSigner: async () => null,
  getWalletSettingsView: async () => ({ apple: {}, google: {} }),
  saveGoogleAccount: mocks.saveGoogle,
  saveAppleCertificate: vi.fn(),
  startAppleCertificateRequest: vi.fn(),
  removeWalletProvider: vi.fn(),
  WalletSettingsError: class extends Error {},
}));
vi.mock("@/modules/wallet/apple-pass", () => ({ buildApplePass: () => Buffer.from("pass") }));
vi.mock("@/modules/checkin/attendee-pass-repository", () => ({ createAuthorizedAttendeePass: mocks.publicPass, createAccountAttendeePass: mocks.accountPass }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: mocks.stepPending }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkPublicManageRateLimit: mocks.rateLimit }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));

import { POST } from "@/app/api/admin/platform-settings/wallet/route";
import { GET as accountGet } from "@/app/api/attendee/registrations/[registrationId]/attendee-passes/[attendeeId]/wallet/[provider]/route";
import { GET as publicGet } from "@/app/api/public/manage/[token]/attendee-passes/[attendeeId]/wallet/[provider]/route";

const pass = { token: "imsda-pass.v1.sample", expiresAt: new Date("2027-06-08T00:00:00Z") };
const request = () => new Request("http://localhost/x");
const fromLink = (provider = "apple") => publicGet(request(), { params: Promise.resolve({ token: "t", attendeeId: "a1", provider }) });
const fromAccount = () => accountGet(request(), { params: Promise.resolve({ registrationId: "r1", attendeeId: "a1", provider: "apple" }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduleOn.mockResolvedValue(true);
  mocks.ready.mockResolvedValue(["APPLE"]);
  mocks.appleSigner.mockResolvedValue({});
  mocks.findAttendee.mockResolvedValue({
    id: "a1",
    profileSnapshot: null,
    person: { firstName: "Sample", lastName: "Person" },
    event: { id: "e1", name: "Sample event", location: null, startsAt: new Date("2027-06-02"), endsAt: new Date("2027-06-06"), timezone: "America/Chicago" },
  });
  mocks.publicPass.mockResolvedValue(pass);
  mocks.accountPass.mockResolvedValue(pass);
  mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "a@example.test" }, via: "attendee" });
  mocks.stepPending.mockResolvedValue(false);
  mocks.rateLimit.mockResolvedValue({ allowed: true });
});

describe("wallet pass downloads (#267)", () => {
  it("issues a private pass file when the event and provider are on", async () => {
    for (const response of [await fromLink(), await fromAccount()]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/vnd.apple.pkpass");
      expect(response.headers.get("Cache-Control")).toContain("no-store");
    }
  });

  it("gives nothing when the event has it off, the provider is not set up, or the provider is unknown", async () => {
    mocks.moduleOn.mockResolvedValue(false);
    expect((await fromLink()).status).toBe(404);
    mocks.moduleOn.mockResolvedValue(true);
    mocks.ready.mockResolvedValue([]);
    expect((await fromAccount()).status).toBe(404);
    expect((await fromLink("other")).status).toBe(404);
  });

  it("gives nothing for an attendee the link or account does not cover", async () => {
    mocks.publicPass.mockResolvedValue(null);
    mocks.accountPass.mockResolvedValue(null);
    expect((await fromLink()).status).toBe(404);
    expect((await fromAccount()).status).toBe(404);
    expect(mocks.findAttendee).not.toHaveBeenCalled();
  });

  it("rate limits the private link", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false });
    expect((await fromLink()).status).toBe(429);
    expect(mocks.publicPass).not.toHaveBeenCalled();
  });

  it("needs the attendee's own finished sign-in on the account route", async () => {
    mocks.attendee.mockResolvedValue({ account: null, via: null });
    expect((await fromAccount()).status).toBe(401);
    mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "a@example.test" }, via: "staff" });
    expect((await fromAccount()).status).toBe(403);
    mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "a@example.test" }, via: "attendee" });
    mocks.stepPending.mockResolvedValue(true);
    expect((await fromAccount()).status).toBe(403);
    expect(mocks.accountPass).not.toHaveBeenCalled();
  });
});

describe("wallet accounts (#267)", () => {
  const post = () => POST(new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ action: "google", issuerId: "1234567", serviceAccountJson: "{}" }) }));

  it("lets only a system administrator change them", async () => {
    mocks.session.mockResolvedValue({ user: null });
    expect((await post()).status).toBe(403);
    mocks.session.mockResolvedValue({ user: { id: "u1", globalRole: "USER" } });
    expect((await post()).status).toBe(403);
    expect(mocks.saveGoogle).not.toHaveBeenCalled();
    mocks.session.mockResolvedValue({ user: { id: "u1", globalRole: "SYSTEM_ADMIN" } });
    expect((await post()).status).toBe(200);
    expect(mocks.saveGoogle).toHaveBeenCalledWith("1234567", "{}", "u1");
  });
});
