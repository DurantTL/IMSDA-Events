import { readFileSync } from "node:fs";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const calls = new Map<string, ReturnType<typeof vi.fn>>();
  /** `db("model.method")` is the mock behind `prisma.model.method`. */
  const db = (name: string) => calls.get(name) ?? calls.set(name, vi.fn()).get(name)!;
  const client: Record<string, unknown> = new Proxy({}, {
    get: (_target, model: string) => {
      if (model === "then") return undefined;
      if (model === "$transaction") return (run: (tx: unknown) => unknown) => run(client);
      if (model.startsWith("$")) return vi.fn();
      return new Proxy({}, { get: (_m, method: string) => db(`${model}.${method}`) });
    },
  });
  return {
    db,
    client,
    audit: vi.fn(),
    birth: vi.fn(),
    queueParent: vi.fn(),
    beginSignUp: vi.fn(),
    attendee: vi.fn(),
    accept: vi.fn(),
    listInvites: vi.fn(),
    hold: vi.fn(),
    recipientLimit: vi.fn(),
    resend: vi.fn(),
  };
});

// Attendee group override reasons (#89) are proven by `npm run test:attendee-groups`.
vi.mock("@/modules/attendee-groups/person-records", () => ({ clearOverrideReasonsForPerson: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({}) }));
vi.mock("next/server", () => ({ after: vi.fn(), connection: async () => {} }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/club-rosters/birth-dates", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  openBirthDateOrNull: mocks.birth,
  sealBirthDate: (value: string) => `sealed:${value}`,
}));
vi.mock("@/modules/rate-limit/service", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  checkAttendeeSignUpRateLimit: async () => ({ allowed: true }),
  checkYouthParentEmailRateLimit: mocks.recipientLimit,
}));
vi.mock("@/modules/rate-limit/domain", async (load) => ({ ...(await load<Record<string, unknown>>()), applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/security/turnstile", () => ({ requireTurnstile: async () => null, TURNSTILE_ACTIONS: { attendeeSignUp: "attendee-sign-up" } }));
vi.mock("@/modules/access/passwords", async (load) => ({ ...(await load<Record<string, unknown>>()), validateChosenPassword: async () => null }));
vi.mock("@/modules/youth-accounts/email", () => ({ queueYouthParentEmail: mocks.queueParent }));
vi.mock("@/modules/access/admin-roles", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  resolveClubsActor: async () => ({ viaClubsAdministrator: false }),
}));
vi.mock("@/modules/attendee-accounts/account-service", () => ({
  beginAttendeeSignUp: mocks.beginSignUp,
  normalizeAttendeeEmail: (value: string) => value.trim().toLowerCase(),
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({
  requireAttendeeSignInStep: vi.fn(),
  requireAttendeeSecondStep: vi.fn(),
}));
vi.mock("@/modules/profile-photos/repository", () => ({ removeProfilePhotosForPerson: vi.fn() }));
vi.mock("@/modules/profile-photos/member-photos", () => ({ removeMemberPhotosForPerson: vi.fn() }));
vi.mock("@/modules/event-photos/erasure", () => ({ markEventPhotosForRemoval: vi.fn(), removeMarkedEventPhotos: vi.fn() }));
vi.mock("@/modules/form-uploads/repository", () => ({ removeFormUploadsForPerson: vi.fn() }));
vi.mock("@/modules/youth-accounts/hold", () => ({ getYouthHold: mocks.hold }));
vi.mock("@/components/public-site-bar", () => ({ PublicSiteBar: () => null }));
vi.mock("@/components/attendee-sign-out-button", () => ({ AttendeeSignOutButton: () => null }));
vi.mock("@/components/youth-waiting-actions", () => ({ YouthWaitingActions: () => null }));

import VisitingClubLinkPage from "@/app/(public)/account/(portal)/visiting-club/[token]/page";
import InstructorClassesPage from "@/app/(public)/account/(portal)/instructor/page";
import YouthWaitingPage from "@/app/(public)/account/youth-waiting/page";
import { acceptClubInvite } from "@/modules/club-imports/invites";
import { acceptInstructorInvite } from "@/modules/honors/instructor-repository";
import { readLeaderDirectory } from "@/modules/leader-directory/repository";
import { acceptAreaCoordinatorInvite } from "@/modules/organizations/area-coordinator-invites";
import { applyAreaCoordinatorChange } from "@/modules/organizations/area-coordinators";
import { createDirectorGrant, grantClubTeamRole } from "@/modules/organizations/director-grants-repository";
import { anonymizePerson } from "@/modules/people/anonymization";
import { syncYouthAccountBirthDate } from "@/modules/youth-accounts/birth-date-sync";
import {
  eligibleYouthWhere, getYouthAccountPanel,
  removeUnapprovedYouthAccount,
  restartYouthApproval,
  switchOffYouthAccountAsDirector,
} from "@/modules/youth-accounts/director";
import { POST as signUpRoute } from "@/app/api/attendee/youth/sign-up/route";
import { decideVisitingClubRequest } from "@/modules/visiting-clubs/repository";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { isYouthAccountHeld } from "@/modules/youth-accounts/gate";
import { resendParentEmail } from "@/modules/youth-accounts/parent";
import { assertParentEmailDiffers, beginYouthSignUp } from "@/modules/youth-accounts/signup";

const NOW = new Date("2027-03-01T18:00:00Z");
const decided = new Date("2027-02-01T00:00:00Z");
const db = mocks.db;
const director = { accountId: "director-1" };
const teen = { id: "acct-1", verifiedEmail: "teen@example.test", displayName: "Sample Teen", minorYouth: true };
const sealedRow = { sealedBirthDate: "sealed" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.resetAllMocks();
  db("platformSettings.findUnique").mockResolvedValue({ youthAccountsEnabled: true });
  mocks.birth.mockReturnValue("2012-05-17");
});

function ownAccount(overrides: Record<string, unknown> = {}) {
  db("youthAccount.findUnique").mockResolvedValue({
    id: "youth-1", accountId: "acct-1", personId: "person-1", sealedBirthDate: "sealed", parentEmail: "parent@example.test",
    approvedAt: null, declinedAt: null, switchedOffAt: null, person: { firstName: "Sample", lastName: "Teen" },
    account: { displayName: "Sample Teen", id: "acct-1", email: "teen@example.test" }, organization: null, ...overrides,
  });
  db("clubRosterMember.findFirst").mockResolvedValue({ organization: { name: "Sample Club" } });
}

describe("the hold survives a deleted club", () => {
  it("keeps the youth row, with no club, when the club goes", () => {
    const sql = readFileSync("prisma/migrations/20270331000000_youth_accounts/migration.sql", "utf8");
    expect(sql).toMatch(/"YouthAccount_organizationId_fkey"[^;]+ON DELETE SET NULL/);
  });

  it("still holds an undecided account", async () => {
    await expect(isYouthAccountHeld({ ...sealedRow, approvedAt: null, declinedAt: null, switchedOffAt: null })).resolves.toBe(true);
  });
});

describe("a minor is given no role", () => {
  beforeEach(() => db("youthAccount.findUnique").mockResolvedValue(sealedRow));

  it("by a club invite", async () => {
    db("clubInvite.findUnique").mockResolvedValue({
      id: "i", email: teen.verifiedEmail, role: "REGISTRAR", status: "SENT", source: "IMPORT", expiresAt: null,
      organizationId: "club-1", organization: { isActive: true, type: "CLUB", guestEventId: null, guestEvent: null },
    });
    await expect(acceptClubInvite("i", teen)).rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED" });
    expect(db("clubDirectorGrant.create")).not.toHaveBeenCalled();
  });

  it("by an Area Coordinator invite or grant", async () => {
    db("areaCoordinatorInvite.findUnique").mockResolvedValue({ id: "i", email: teen.verifiedEmail, status: "SENT", expiresAt: null, createdByUserId: "u", ministries: [] });
    await expect(acceptAreaCoordinatorInvite("i", teen)).rejects.toThrow("adults");
    db("attendeeAccount.findUnique").mockResolvedValue({ id: teen.id });
    await expect(applyAreaCoordinatorChange(mocks.client as never, teen.id, true, "u", NOW)).rejects.toThrow("adults");
    expect(db("areaCoordinatorGrant.upsert")).not.toHaveBeenCalled();
  });

  it("by an instructor invite", async () => {
    db("honorInstructor.findUnique").mockResolvedValue({ id: "h", eventId: "e", email: teen.verifiedEmail, acceptedAt: null, revokedAt: null, event: { endsAt: new Date("2027-04-01T00:00:00Z") } });
    await expect(acceptInstructorInvite("h", teen)).rejects.toThrow("adults");
    expect(db("honorInstructor.update")).not.toHaveBeenCalled();
  });

  it("by either director grant", async () => {
    db("organization.findUnique").mockResolvedValue({ id: "club-1", name: "Sample Club", type: "CLUB", isActive: true, guestEventId: null, guestEvent: null });
    db("organization.findFirst").mockResolvedValue({ id: "club-1", name: "Sample Club", type: "CLUB", isActive: true, guestEventId: null, guestEvent: null });
    db("attendeeAccount.findUnique").mockResolvedValue({ id: teen.id, email: teen.verifiedEmail, status: "ACTIVE", emailVerifiedAt: NOW, disabledAt: null });
    await expect(createDirectorGrant("club-1", { email: teen.verifiedEmail, role: "DIRECTOR", reason: "Test" } as never, "u")).rejects.toThrow("adults");
    await expect(grantClubTeamRole("club-1", { email: teen.verifiedEmail, role: "REGISTRAR" } as never, director)).rejects.toThrow();
    expect(db("clubDirectorGrant.create")).not.toHaveBeenCalled();
  });

  it("with the same wording as a missing account, to a club leader", async () => {
    db("organization.findUnique").mockResolvedValue({ id: "club-1", name: "Sample Club", type: "CLUB", isActive: true, guestEventId: null, guestEvent: null });
    db("attendeeAccount.findUnique").mockResolvedValue({ id: teen.id, email: teen.verifiedEmail, status: "ACTIVE", emailVerifiedAt: NOW, disabledAt: null });
    await expect(grantClubTeamRole("club-1", { email: teen.verifiedEmail, role: "REGISTRAR" } as never, director)).rejects.toThrow("No active, verified account uses that email.");
  });

  it("by approving a visiting club request", async () => {
    db("visitingClubRequest.findUnique").mockResolvedValue({ id: "r", status: "PENDING", eventId: "e", submittedByAccountId: teen.id, event: { name: "Sample" } });
    db("event.findFirst").mockResolvedValue({ id: "e", endsAt: new Date("2027-04-01T00:00:00Z") });
    db("attendeeAccount.findUnique").mockResolvedValue({ id: teen.id, disabledAt: null });
    await expect(decideVisitingClubRequest({ id: "u", globalRole: "SYSTEM_ADMIN" }, "r", { decision: "approve" })).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
    expect(db("clubDirectorGrant.create")).not.toHaveBeenCalled();
  });

  it("and is left out of the leader directory", async () => {
    db("youthAccount.findMany").mockResolvedValue([{ accountId: teen.id, ...sealedRow }]);
    db("clubDirectorGrant.findMany").mockResolvedValue([]);
    await readLeaderDirectory({ q: "", role: "" });
    expect(db("clubDirectorGrant.findMany").mock.calls[0][0].where.attendeeAccount.id).toEqual({ notIn: [teen.id] });
  });
});

describe("parent address comparison", () => {
  it.each([
    ["teen+mom@example.test", "teen@example.test"],
    ["t.e.e.n@gmail.com", "teen@googlemail.com"],
  ])("treats %s as %s", (parent, youth) => {
    expect(canonicalEmail(parent)).toBe(canonicalEmail(youth));
    expect(() => assertParentEmailDiffers(youth, parent)).toThrow("different");
  });

  it("keeps dots apart outside Gmail", () => {
    expect(canonicalEmail("a.b@example.test")).not.toBe(canonicalEmail("ab@example.test"));
  });

  it.each([
    ["mom@example.test", false],
    ["someone@example.test", true],
  ])("shows the director %s and flags a mismatch: %s", async (parentEmail, mismatch) => {
    db("clubRosterMember.findMany").mockResolvedValue([{
      id: "m", personId: "person-1", sealedBirthDate: "sealed", attendeeType: "YOUTH", isTlt: true, organization: { clubKind: "PATHFINDER" },
      person: { firstName: "Sample", lastName: "Teen" }, parents: [{ email: "Mom@example.test" }], guardians: [],
    }]);
    db("youthAccountCode.findMany").mockResolvedValue([]);
    db("youthAccount.findMany").mockResolvedValue([{ id: "youth-1", personId: "person-1", sealedBirthDate: "sealed", parentEmail, approvedAt: null, declinedAt: null, switchedOffAt: null, account: { status: "ACTIVE" } }]);
    const rows = await getYouthAccountPanel("club-1");
    expect(rows?.[0]?.account).toMatchObject({ parentEmail, parentEmailMismatch: mismatch });
    expect(db("youthAccount.findMany").mock.calls[0][0].where).toEqual({ personId: { in: ["person-1"] } });
  });
});

describe("Pathfinders who are not TLTs", () => {
  const youth = (clubKind: string) => ({
    id: "m", personId: "person-1", sealedBirthDate: "sealed", attendeeType: "YOUTH", isTlt: false, reportedAge: null, organization: { clubKind },
    person: { firstName: "Sample", lastName: "Teen" }, parents: [], guardians: [],
  });
  const panel = async (clubKind: string, birthDate: string) => {
    mocks.birth.mockReturnValue(birthDate);
    db("clubRosterMember.findMany").mockResolvedValue([youth(clubKind)]);
    db("youthAccountCode.findMany").mockResolvedValue([]);
    db("youthAccount.findMany").mockResolvedValue([]);
    return getYouthAccountPanel("club-1");
  };

  it("lists a Pathfinder aged 13 to 17 for a code", async () => {
    await expect(panel("PATHFINDER", "2012-05-17")).resolves.toMatchObject([{ rosterMemberId: "m", ageProblem: null }]);
  });

  it("leaves out one under 13, and youth of other clubs", async () => {
    await expect(panel("PATHFINDER", "2017-05-17")).resolves.toEqual([]);
    await expect(panel("ADVENTURER", "2012-05-17")).resolves.toEqual([]);
  });

  it("skips a reported child's age when there is no birth date", async () => {
    mocks.birth.mockReturnValue(null);
    db("youthAccountCode.findMany").mockResolvedValue([]);
    db("youthAccount.findMany").mockResolvedValue([]);
    db("clubRosterMember.findMany").mockResolvedValue([{ ...youth("PATHFINDER"), reportedAge: 9 }]);
    await expect(getYouthAccountPanel("club-1")).resolves.toEqual([]);
    db("clubRosterMember.findMany").mockResolvedValue([{ ...youth("PATHFINDER"), reportedAge: 14 }]);
    await expect(getYouthAccountPanel("club-1")).resolves.toHaveLength(1);
  });

  it("asks the roster for TLTs and Pathfinder club youth only", () => {
    expect(eligibleYouthWhere("club-1", new Date("2027-03-01T18:00:00Z"))).toMatchObject({
      attendeeType: "YOUTH",
      OR: [{ isTlt: true }, { organization: { is: { clubKind: "PATHFINDER" } } }],
    });
  });
});

describe("a roster birth date correction", () => {
  it("updates the account's copy and audits ids only", async () => {
    db("youthAccount.findMany").mockResolvedValue([{ id: "youth-1", ...sealedRow }]);
    await syncYouthAccountBirthDate(mocks.client as never, { personId: "person-1", birthDate: "2015-01-01", organizationId: "club-1", actor: director });
    expect(db("youthAccount.update")).toHaveBeenCalledWith({ where: { id: "youth-1" }, data: { sealedBirthDate: "sealed:2015-01-01" } });
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("2015");
  });

  it("is made by the roster save itself", () => {
    expect(readFileSync("modules/club-rosters/repository.ts", "utf8")).toContain("await syncYouthAccountBirthDate(tx,");
  });

  it("holds an approved account corrected to under 13", async () => {
    mocks.birth.mockReturnValue("2015-01-01");
    await expect(isYouthAccountHeld({ ...sealedRow, approvedAt: decided, declinedAt: null, switchedOffAt: null })).resolves.toBe(true);
  });
});

describe("what a director may do", () => {
  it("asks the parent again after a decline without activating the account", async () => {
    ownAccount({ declinedAt: decided });
    db("youthAccount.updateMany").mockResolvedValue({ count: 1 });
    mocks.queueParent.mockResolvedValue("message-2");
    await expect(restartYouthApproval("club-1", director, "youth-1")).resolves.toBe("message-2");
    expect(db("youthAccount.updateMany").mock.calls[0][0].data).toEqual({ organizationId: "club-1", approvedAt: null, declinedAt: null, switchedOffAt: null });
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({ action: "YOUTH_ACCOUNT_APPROVAL_RESTARTED" });
  });

  it("can't restart an account that isn't off", async () => {
    ownAccount({ approvedAt: decided });
    await expect(restartYouthApproval("club-1", director, "youth-1")).rejects.toMatchObject({ code: "NOT_POSSIBLE" });
  });

  it("removes a never-approved sign-up together with its way in", async () => {
    ownAccount();
    db("youthAccount.deleteMany").mockResolvedValue({ count: 1 });
    await removeUnapprovedYouthAccount("club-1", director, "youth-1");
    expect(db("youthAccount.deleteMany")).toHaveBeenCalledWith({
      where: { id: "youth-1", declinedAt: null, firstDeclinedAt: null, OR: [{ firstApprovedAt: null }, { account: { status: { not: "ACTIVE" } } }] },
    });
    expect(db("attendeeCredential.deleteMany")).toHaveBeenCalledWith({ where: { accountId: "acct-1" } });
    expect(db("attendeeSession.deleteMany")).toHaveBeenCalled();
    expect(db("attendeeAccount.update").mock.calls[0][0].data).toEqual({ status: "PENDING_VERIFICATION", emailVerifiedAt: null });
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({ action: "YOUTH_ACCOUNT_REMOVED" });
  });

  it("can't remove an approved one", async () => {
    ownAccount({ approvedAt: decided });
    db("youthAccount.deleteMany").mockResolvedValue({ count: 0 });
    await expect(removeUnapprovedYouthAccount("club-1", director, "youth-1")).rejects.toMatchObject({ code: "NOT_POSSIBLE" });
    expect(db("attendeeCredential.deleteMany")).not.toHaveBeenCalled();
  });

  it.each([
    ["switch off", () => switchOffYouthAccountAsDirector("club-2", director, "youth-1")],
    ["restart", () => restartYouthApproval("club-2", director, "youth-1")],
    ["remove", () => removeUnapprovedYouthAccount("club-2", director, "youth-1")],
  ])("can't %s someone who isn't active on their current roster", async (_label, act) => {
    ownAccount({ declinedAt: decided });
    db("clubRosterMember.findFirst").mockResolvedValue(null);
    await expect(act()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db("clubRosterMember.findFirst").mock.calls[0][0].where).toMatchObject({ organizationId: "club-2", status: "ACTIVE", personId: "person-1" });
    expect(db("youthAccount.updateMany")).not.toHaveBeenCalled();
    expect(db("youthAccount.deleteMany")).not.toHaveBeenCalled();
  });
});

describe("sign-up and resend", () => {
  it("keeps the code usable when the sign-up fails", async () => {
    db("youthAccountCode.findUnique").mockResolvedValue({ id: "code-1", organizationId: "club-1", rosterMemberId: "m", expiresAt: new Date("2027-03-05T00:00:00Z"), usedAt: null, revokedAt: null });
    db("clubRosterMember.findFirst").mockResolvedValue({ personId: "person-1", sealedBirthDate: "sealed", person: null, organization: { name: "Sample Club", isActive: true } });
    db("youthAccountCode.updateMany").mockResolvedValue({ count: 1 });
    mocks.beginSignUp.mockRejectedValue(new Error("boom"));
    await expect(beginYouthSignUp({ email: "teen@example.test", displayName: "T", password: "x", code: "c", parentEmail: "parent@example.test" })).rejects.toThrow("boom");
    expect(db("youthAccountCode.updateMany")).toHaveBeenLastCalledWith({ where: { id: "code-1", usedAt: NOW }, data: { usedAt: null } });
  });

  it("sends nothing when a decision arrived meanwhile", async () => {
    ownAccount();
    db("youthAccount.updateMany").mockResolvedValue({ count: 0 });
    await expect(resendParentEmail("youth-1", undefined)).rejects.toMatchObject({ code: "NOT_POSSIBLE" });
    expect(mocks.queueParent).not.toHaveBeenCalled();
  });

  it("has a daily cap per account and per parent mailbox", () => {
    const service = readFileSync("modules/rate-limit/service.ts", "utf8");
    expect(service).toContain('"youth-approval.resend.account-day", limit: 6, windowSeconds: oneDay');
    expect(service).toContain('"youth-approval.email.recipient", limit: 5, windowSeconds: oneDay');
    for (const route of ["youth/sign-up", "youth/parent-email", "clubs/[organizationId]/youth-accounts"]) {
      expect(readFileSync(`app/api/attendee/${route}/route.ts`, "utf8")).toContain("checkYouthParentEmailRateLimit(canonicalEmail(");
    }
  });
});

describe("the parent mailbox limit on sign-up", () => {
  const post = () => signUpRoute(new Request("http://localhost/api/attendee/youth/sign-up", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify({ email: "teen@example.test", displayName: "T", password: "correct horse battery", code: "AAAA", parentEmail: "parent@example.test" }),
  }));

  it("is not counted for a code that can't be used", async () => {
    db("youthAccountCode.findUnique").mockResolvedValue(null);
    expect((await post()).status).toBeGreaterThanOrEqual(400);
    expect(mocks.recipientLimit).not.toHaveBeenCalled();
  });

  it("is counted once the code is good", async () => {
    db("youthAccountCode.findUnique").mockResolvedValue({ id: "code-1", organizationId: "club-1", rosterMemberId: "m", expiresAt: new Date("2027-03-05T00:00:00Z"), usedAt: null, revokedAt: null });
    db("clubRosterMember.findFirst").mockResolvedValue({ personId: "person-1", sealedBirthDate: "sealed", person: null, organization: { name: "Sample Club", isActive: true } });
    mocks.recipientLimit.mockResolvedValue({ allowed: false });
    expect((await post()).status).toBe(429);
    expect(mocks.recipientLimit).toHaveBeenCalledWith("parent@example.test");
    expect(db("youthAccountCode.updateMany")).not.toHaveBeenCalled();
  });
});

describe("anonymizing the person", () => {
  it("clears the parent address and birth date and keeps the account held", async () => {
    db("user.findUnique").mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    db("person.findUnique").mockResolvedValue({ id: "person-1", anonymizedAt: decided });
    db("clubRosterMember.findMany").mockResolvedValue([]);
    db("healthSnapshotHold.findMany").mockResolvedValue([]);
    await anonymizePerson({ personId: "person-1", approvedByUserId: "u", approvalReference: "REQ-100" });
    const [clear, off] = db("youthAccount.updateMany").mock.calls.map((call) => call[0]);
    expect(clear.data).toMatchObject({ parentEmail: null, sealedBirthDate: null, tokenHash: null });
    expect(off.data.switchedOffAt).toBeInstanceOf(Date);
    mocks.birth.mockReturnValue(null);
    await expect(isYouthAccountHeld({ sealedBirthDate: null, approvedAt: decided, declinedAt: null, switchedOffAt: off.data.switchedOffAt })).resolves.toBe(true);
  });
});

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  return isValidElement(node) ? textOf((node.props as { children?: ReactNode }).children) : "";
}

describe("pages", () => {
  it.each([
    ["instructor", () => InstructorClassesPage()],
    ["visiting club", () => VisitingClubLinkPage({ params: Promise.resolve({ token: "t" }) })],
  ])("the %s page shows a minor the refusal", async (_label, page) => {
    mocks.attendee.mockResolvedValue({ account: teen, via: "attendee", sessionId: "s" });
    expect(textOf(await page())).toContain("This isn't available on a youth account.");
  });

  it("the waiting page says the director can ask the parent again", async () => {
    mocks.hold.mockResolvedValue({ state: "OFF", parentEmail: "parent@example.test" });
    expect(renderToStaticMarkup(await YouthWaitingPage())).toContain("Your club director can ask your parent to approve it again.");
  });
});
