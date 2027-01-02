import { beforeEach, describe, expect, it, vi } from "vitest";

const secondStepPending = vi.hoisted(() => vi.fn(async () => true));
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  configured: vi.fn(),
  inviteFindMany: vi.fn(),
  inviteFindUnique: vi.fn(),
  inviteFindFirst: vi.fn(),
  inviteCreate: vi.fn(),
  inviteUpdate: vi.fn(),
  inviteUpdateMany: vi.fn(),
  outboxCreate: vi.fn(),
  organizationFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  attendeeFindFirst: vi.fn(),
  clubsGrantFindFirst: vi.fn(),
  grantFindFirst: vi.fn(),
  grantCreate: vi.fn(),
  grantFindMany: vi.fn(),
  grantUpdate: vi.fn(),
  unionGrantFindFirst: vi.fn(),
  getCurrentAttendee: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
}));

const client = {
  // No youth account in these fixtures.
  youthAccount: { findUnique: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }) },
  clubInvite: {
    findMany: mocks.inviteFindMany,
    findUnique: mocks.inviteFindUnique,
    findFirst: mocks.inviteFindFirst,
    create: mocks.inviteCreate,
    update: mocks.inviteUpdate,
    updateMany: mocks.inviteUpdateMany,
  },
  organization: { findUnique: mocks.organizationFindUnique },
  user: { findUnique: mocks.userFindUnique, findFirst: mocks.userFindFirst },
  attendeeAccount: { findFirst: mocks.attendeeFindFirst },
  clubsAdministratorGrant: { findFirst: mocks.clubsGrantFindFirst },
  unionAdministratorGrant: { findFirst: mocks.unionGrantFindFirst },
  messageOutbox: { create: mocks.outboxCreate },
  // The branding the invite wording reads (#2026): the seeded site's names, set explicitly.
  platformSettings: { findUnique: async () => ({ organizationName: "Iowa-Missouri Conference of Seventh-day Adventists", shortName: "Iowa-Missouri Conference", productName: "IMAdventist" }) },
  clubDirectorGrant: { findFirst: mocks.grantFindFirst, findMany: mocks.grantFindMany, updateMany: mocks.grantUpdate, create: mocks.grantCreate },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSecondStepPending: secondStepPending }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));

import { POST as ACCEPT } from "@/app/api/attendee/club-invites/[inviteId]/accept/route";
import {
  acceptClubInvite,
  acceptOpenInvitesForAccount,
  cancelClubTeamInvite,
  clubInviteExpiry,
  clubInviteEmailContent,
  clubInviteSignUpUrl,
  signUpInviteKind,
  createClubTeamInvite,
  createPeopleClubInvite,
  listInvitesForAccount,
  listPendingClubTeamInvites,
  resendClubTeamInvite,
  sendClubInvites,
} from "@/modules/club-imports/invites";
import { areaCoordinatorInviteEmailContent } from "@/modules/organizations/area-coordinator-invites";

const now = new Date("2026-09-23T15:00:00Z");
const account = { id: "account-1", verifiedEmail: "Leader@Example.test" };
const sentInvite = {
  id: "invite-1",
  email: "leader@example.test",
  role: "DIRECTOR",
  status: "SENT",
  organizationId: "club-1",
  createdByUserId: "admin-1",
  organization: { isActive: true, type: "CLUB" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.grantUpdate.mockResolvedValue({ count: 1 });
  mocks.unionGrantFindFirst.mockResolvedValue(null);
  mocks.configured.mockReturnValue(true);
  mocks.inviteFindMany.mockResolvedValue([
    { id: "invite-1", email: "leader@example.test", name: "Pat Example", role: "DIRECTOR", organizationId: "club-1", organization: { name: "Example Pathfinders" } },
  ]);
  mocks.outboxCreate.mockResolvedValue({ id: "message-1" });
  mocks.inviteFindUnique.mockResolvedValue(sentInvite);
  mocks.userFindFirst.mockResolvedValue({ id: "admin-1" });
  mocks.attendeeFindFirst.mockResolvedValue({ id: "account-9" });
  mocks.grantFindFirst.mockResolvedValue(null);
  mocks.grantFindMany.mockResolvedValue([]);
  mocks.grantCreate.mockResolvedValue({ id: "grant-1" });
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.organizationFindUnique.mockResolvedValue({ id: "club-1", name: "Example Pathfinders", type: "CLUB", isActive: true });
  mocks.inviteFindFirst.mockResolvedValue(null);
  mocks.inviteCreate.mockResolvedValue({ id: "invite-2" });
  mocks.inviteUpdateMany.mockResolvedValue({ count: 1 });
});

describe("sending club invites (#376)", () => {
  it("sends only when account email is set up", async () => {
    mocks.configured.mockReturnValue(false);
    await expect(sendClubInvites({}, "admin-1", now)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED" });
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
    expect(mocks.inviteUpdate).not.toHaveBeenCalled();
  });

  it("queues one email per invite with no secret in it, and marks it sent", async () => {
    const result = await sendClubInvites({}, "admin-1", now);
    expect(result).toEqual({ sent: 1, messageIds: ["message-1"] });
    expect(mocks.inviteFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: "PENDING" }) }));
    const message = mocks.outboxCreate.mock.calls[0][0].data;
    expect(message).toMatchObject({ templateKey: "CLUB_INVITE", recipientEmail: "leader@example.test", eventId: null });
    // Import invites (#376) point at the working sign-up page, email prefilled, not the bare account page.
    expect(message.bodyTextSnapshot).toContain("https://events.imsda.test/account/sign-up?invite=club#email=leader%40example.test");
    expect(message.bodyTextSnapshot).not.toMatch(/token=/);
    expect(mocks.inviteUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "SENT", lastMessageId: "message-1" }) }));
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_INVITES_SENT", metadata: { count: 1, organizationIds: ["club-1"] } }));
  });

  it("refuses when nothing is waiting", async () => {
    mocks.inviteFindMany.mockResolvedValue([]);
    await expect(sendClubInvites({ organizationId: "club-1" }, "admin-1", now)).rejects.toMatchObject({ code: "NOTHING_TO_SEND" });
  });

  it("doesn't give a staff import invite the 14-day expiry (#425): it reuses this flow but had no expiry", async () => {
    await sendClubInvites({}, "admin-1", now);
    expect(mocks.inviteUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ expiresAt: null }) }));
    const message = mocks.outboxCreate.mock.calls[0][0].data;
    expect(message.bodyTextSnapshot).not.toMatch(/expires/i);
  });
});

describe("accepting a club invite", () => {
  it("gives the invited role to the account whose verified email matches", async () => {
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ organizationId: "club-1", attendeeAccountId: "account-1", role: "DIRECTOR", grantedByUserId: "admin-1" }),
      select: { id: true },
    });
    expect(mocks.inviteUpdateMany).toHaveBeenCalledWith({
      where: { id: "invite-1", status: "SENT" },
      data: expect.objectContaining({ status: "ACCEPTED", acceptedAccountId: "account-1" }),
    });
  });

  it("refuses an invite on a visiting club once its event ended more than 30 days ago", async () => {
    mocks.inviteFindUnique.mockResolvedValue({
      ...sentInvite,
      organization: { isActive: true, type: "CLUB", guestEventId: "event-1", guestEvent: { endsAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000) } },
    });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ message: "This visiting club's event ended more than 30 days ago, so its roles have ended." });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
    // Inside the window it still works.
    mocks.inviteFindUnique.mockResolvedValue({
      ...sentInvite,
      organization: { isActive: true, type: "CLUB", guestEventId: "event-1", guestEvent: { endsAt: new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000) } },
    });
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
  });

  it("accepts an invite that never expires (expiresAt: null, #425)", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, expiresAt: null });
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantCreate).toHaveBeenCalled();
  });

  it("looks missing to anyone else", async () => {
    await expect(acceptClubInvite("invite-1", { id: "account-2", verifiedEmail: "other@example.test" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_FOUND" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("can't be accepted before an administrator sends it", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, status: "PENDING" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
  });

  const holding = (role: string, createdAt = new Date("2026-09-01T00:00:00Z")) =>
    mocks.grantFindMany.mockResolvedValue([{ id: "grant-existing", role, effectiveFrom: createdAt, createdAt }]);

  it("doesn't add a second grant for someone who already has the invited role", async () => {
    holding("DIRECTOR");
    await acceptClubInvite("invite-1", account, now);
    expect(mocks.grantCreate).not.toHaveBeenCalled();
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
    expect(mocks.inviteUpdateMany).toHaveBeenCalled();
  });

  it.each([
    ["REPORTER", "REGISTRAR", "CLUB", "CLUB_ROLE_REVOKED"],
    ["REGISTRAR", "REPORTER", "CLUB", "CLUB_ROLE_REVOKED"],
    ["DEPUTY", "DIRECTOR", "PEOPLE", "CLUB_DIRECTOR_REVOKED"],
  ])("replaces %s with the invited %s, ending the old grant and auditing it", async (held, invited, source, action) => {
    holding(held);
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: invited, source });
    mocks.userFindUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    mocks.grantFindFirst.mockResolvedValue({ id: "sender-grant" });
    if (source === "CLUB") mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: invited, source, createdByUserId: null, createdByAccountId: "account-9" });
    await acceptClubInvite("invite-1", account, now);
    expect(mocks.grantUpdate).toHaveBeenCalledWith({ where: { id: "grant-existing", revokedAt: null }, data: expect.objectContaining({ revokedAt: now }) });
    expect(mocks.grantCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ role: invited }), select: { id: true } });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action, entityId: "grant-existing" }), expect.anything());
  });

  it.each([
    ["a director", "DIRECTOR", { role: "DEPUTY" }, "director"],
    ["a deputy, on a club's own invite", "DEPUTY", { role: "REPORTER", source: "CLUB", createdByUserId: null, createdByAccountId: "account-9" }, "conference staff"],
    ["a role given after the invite was sent", "REGISTRAR", { role: "REPORTER", sentAt: new Date("2026-08-01T00:00:00Z") }, "changed after"],
  ])("keeps the role of %s and says why", async (_name, held, invite, words) => {
    holding(held);
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, ...invite });
    mocks.grantFindFirst.mockResolvedValue({ id: "sender-grant" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED", message: expect.stringContaining(words) });
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("doesn't change a role on an invite whose staff sender may no longer give it", async () => {
    holding("REPORTER");
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "IMPORT" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: null });
    mocks.clubsGrantFindFirst.mockResolvedValue(null);
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
  });

  it("leaves an invite that would replace a role for the Accept button", async () => {
    holding("REPORTER");
    const invite = { ...sentInvite, role: "REGISTRAR", source: "CLUB", createdByUserId: null, createdByAccountId: "account-9" };
    mocks.inviteFindUnique.mockResolvedValue(invite);
    mocks.inviteFindMany.mockResolvedValue([{ ...invite, organization: { name: "Sample Club" } }]);
    mocks.grantFindFirst.mockResolvedValue({ id: "sender-grant" });
    await expect(acceptOpenInvitesForAccount(account, now)).resolves.toEqual([]);
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantUpdate).toHaveBeenCalled();
  });

  it("counts an invite another load of the same page accepted at the same moment", async () => {
    mocks.inviteFindMany.mockResolvedValue([{ ...sentInvite, organization: { id: "club-1", name: "Sample Club" } }]);
    mocks.inviteUpdateMany.mockResolvedValue({ count: 0 });
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1" });
    await expect(acceptOpenInvitesForAccount(account, now)).resolves.toEqual(["invite-1"]);
    expect(mocks.inviteFindFirst).toHaveBeenCalledWith({ where: { id: "invite-1", status: "ACCEPTED", acceptedAccountId: account.id }, select: { id: true } });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("counts an invite another load accepted just before this one listed them, only when asked", async () => {
    mocks.inviteFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "invite-1" }]);
    await expect(acceptOpenInvitesForAccount(account, now, { includeJustAccepted: true })).resolves.toEqual(["invite-1"]);
    expect(mocks.inviteFindMany).toHaveBeenLastCalledWith({
      where: { acceptedAccountId: account.id, status: "ACCEPTED", acceptedAt: { gte: new Date(now.getTime() - 15_000) } },
      select: { id: true },
    });
    mocks.inviteFindMany.mockReset();
    mocks.inviteFindMany.mockResolvedValue([]);
    await expect(acceptOpenInvitesForAccount(account, now)).resolves.toEqual([]);
    expect(mocks.inviteFindMany).toHaveBeenCalledTimes(1);
  });

  it("stops when the old role was ended at the same moment", async () => {
    holding("REPORTER");
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "IMPORT" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    mocks.grantUpdate.mockResolvedValueOnce({ count: 0 });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("only says the invite is closed when its sender may no longer give that role", async () => {
    holding("REPORTER");
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "DIRECTOR", source: "PEOPLE" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: null });
    mocks.clubsGrantFindFirst.mockResolvedValue(null);
    mocks.unionGrantFindFirst.mockResolvedValue({ id: "union-grant" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN", message: "That invite is no longer open." });
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
  });

  it("leaves an invite that would replace a role for the Accept button", async () => {
    holding("REPORTER");
    const invite = { ...sentInvite, role: "REGISTRAR", source: "CLUB", createdByUserId: null, createdByAccountId: "account-9" };
    mocks.inviteFindUnique.mockResolvedValue(invite);
    mocks.inviteFindMany.mockResolvedValue([{ ...invite, organization: { name: "Sample Club" } }]);
    mocks.grantFindFirst.mockResolvedValue({ id: "sender-grant" });
    await expect(acceptOpenInvitesForAccount(account, now)).resolves.toEqual([]);
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantUpdate).toHaveBeenCalled();
  });

  it("stops when the old role was ended at the same moment", async () => {
    holding("REPORTER");
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "IMPORT" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    mocks.grantUpdate.mockResolvedValueOnce({ count: 0 });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("only says the invite is closed when its sender may no longer give that role", async () => {
    holding("REPORTER");
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "DIRECTOR", source: "PEOPLE" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: null });
    mocks.clubsGrantFindFirst.mockResolvedValue(null);
    mocks.unionGrantFindFirst.mockResolvedValue({ id: "union-grant" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN", message: "That invite is no longer open." });
    expect(mocks.grantUpdate).not.toHaveBeenCalled();
  });

  it("refuses an expired invite (#425)", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, expiresAt: new Date("2026-09-01T00:00:00Z") });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_EXPIRED" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("gives a club-created invite's expiry message club-specific wording (#425)", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "CLUB", expiresAt: new Date("2026-09-01T00:00:00Z") });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_EXPIRED", message: expect.stringContaining("club director") });
  });

  it("gives a staff-import invite's expiry message its own wording (#425)", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, source: "IMPORT", expiresAt: new Date("2026-09-01T00:00:00Z") });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_EXPIRED", message: expect.stringContaining("registrar") });
  });

  it("accepts right up to its expiry", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, expiresAt: new Date("2026-09-30T00:00:00Z") });
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
  });

  it("refuses a club-created invite whose role is no longer club-assignable (#425)", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "DEPUTY", source: "CLUB" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("serializes a race between two concurrent accepts: the guarded update losing means no grant or audit (#425)", async () => {
    mocks.inviteUpdateMany.mockResolvedValue({ count: 0 });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("stays reachable for an account whose second step is pending (#744)", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { ...account, displayName: "Pat" }, via: "attendee", sessionId: "session-1" });
    const response = await ACCEPT(new Request("https://events.imsda.test/api/attendee/club-invites/invite-1/accept", {
      method: "POST", headers: { origin: "https://events.imsda.test" }, body: "{}",
    }), { params: Promise.resolve({ inviteId: "invite-1" }) });
    expect(response.status).toBe(200);
    expect(secondStepPending).not.toHaveBeenCalled();
    expect(mocks.grantCreate).toHaveBeenCalled();
  });

  it("needs the person's own sign-in", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { ...account, displayName: "Pat" }, via: "staff", sessionId: null });
    const response = await ACCEPT(new Request("https://events.imsda.test/api/attendee/club-invites/invite-1/accept", {
      method: "POST", headers: { origin: "https://events.imsda.test" }, body: "{}",
    }), { params: Promise.resolve({ inviteId: "invite-1" }) });
    expect(response.status).toBe(401);
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });
});

describe("the sign-up link a club invite's email carries (#434)", () => {
  it("is built from APP_BASE_URL and the sign-up route, with the invited address prefilled and no token", () => {
    const url = clubInviteSignUpUrl("New.Helper@Example.test");
    expect(url).toBe("https://events.imsda.test/account/sign-up#email=new.helper%40example.test");
    expect(url).not.toMatch(/[?&]token=/);
  });

  it("marks a club or Area Coordinator invite so the sign-up page speaks to the invited person, and nothing else", () => {
    expect(clubInviteSignUpUrl("leader@example.test", "club")).toBe("https://events.imsda.test/account/sign-up?invite=club#email=leader%40example.test");
    expect(clubInviteSignUpUrl("leader@example.test", "area")).toBe("https://events.imsda.test/account/sign-up?invite=area#email=leader%40example.test");
    expect(signUpInviteKind("club")).toBe("club");
    expect(signUpInviteKind("area")).toBe("area");
    for (const other of [undefined, "", "admin", ["club"], "CLUB"]) expect(signUpInviteKind(other)).toBeNull();
  });

  it("walks a new person through every step they will meet, without promising anything the site doesn't do", () => {
    const body = clubInviteEmailContent({ name: "Pat Example", email: "pat@example.test", clubName: "Example Pathfinders", role: "DIRECTOR", source: "IMPORT" }).bodyText;
    for (const step of [
      "at least 14 characters",
      "six-digit code",
      "added to the club automatically",
      "two-step sign-in",
      "takes you straight to this step",
      "Google Authenticator",
      "This phone or computer",
      "Send a new code",
      "Details needed",
      "Help on your account page",
      "Questions?",
    ]) expect(body).toContain(step);
    expect(body).not.toMatch(/expires/i);
    expect(clubInviteEmailContent({ name: "", email: "r@example.test", clubName: "Example Pathfinders", role: "REPORTER", source: "CLUB" }).bodyText).toContain("Monthly Records");
    expect(clubInviteEmailContent({ name: "", email: "r@example.test", clubName: "Example Pathfinders", role: "REGISTRAR", source: "CLUB" }).bodyText).toContain("Club events");
    for (const source of ["CLUB", "APPLICATION", "PEOPLE"] as const) {
      expect(clubInviteEmailContent({ name: "", email: "r@example.test", clubName: "Example Pathfinders", role: "DIRECTOR", source }).bodyText).toContain("This invite expires in 14 days.");
    }
  });

  it("gives an Area Coordinator the same real steps, with the Area Coordinator card and marked link", () => {
    const body = areaCoordinatorInviteEmailContent({ name: "Pat Example", email: "pat@example.test" }).bodyText;
    for (const step of [
      "https://events.imsda.test/account/sign-up?invite=area#email=pat%40example.test",
      "at least 14 characters",
      "six-digit code",
      "You're invited to be an Area Coordinator",
      "This phone or computer",
      "Club coordination",
      "This invite expires in 14 days.",
    ]) expect(body).toContain(step);
  });

  it("normalizes the address the same way an invite matches one", () => {
    // Leading/trailing space and case shouldn't produce a different link for the same address.
    expect(clubInviteSignUpUrl("  Leader@Example.test  ")).toBe(clubInviteSignUpUrl("leader@example.test"));
  });
});

describe("club team invites (#425)", () => {
  it("creates and sends an invite for someone with no account yet", async () => {
    const result = await createClubTeamInvite("club-1", { email: "New.Helper@Example.test", role: "REGISTRAR" }, { accountId: "account-1" }, now);
    expect(result).toEqual({ inviteId: "invite-2", messageId: "message-1" });
    expect(mocks.inviteCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        organizationId: "club-1",
        email: "new.helper@example.test",
        role: "REGISTRAR",
        source: "CLUB",
        createdByAccountId: "account-1",
        status: "SENT",
      }),
    }));
    const message = mocks.outboxCreate.mock.calls[0][0].data;
    expect(message).toMatchObject({ templateKey: "CLUB_INVITE", recipientEmail: "new.helper@example.test" });
    // Club-created invites (#425) get the same working sign-up link as import invites.
    expect(message.bodyTextSnapshot).toContain("https://events.imsda.test/account/sign-up?invite=club#email=new.helper%40example.test");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "CLUB_INVITE_CREATED",
      metadata: { organizationId: "club-1", role: "REGISTRAR", actorAttendeeAccountId: "account-1" },
    }), client);
  });

  it("only lets a club invite a Registrar or Reporter", async () => {
    await expect(createClubTeamInvite("club-1", { email: "x@example.test", role: "DEPUTY" as never }, { accountId: "account-1" }, now))
      .rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED" });
    expect(mocks.inviteCreate).not.toHaveBeenCalled();
  });

  it("won't open a second invite for the same email", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-open" });
    await expect(createClubTeamInvite("club-1", { email: "helper@example.test", role: "REGISTRAR" }, { accountId: "account-1" }, now))
      .rejects.toMatchObject({ code: "INVITE_ALREADY_OPEN" });
    expect(mocks.inviteFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ role: { in: ["REGISTRAR", "REPORTER"] } }),
    }));
  });

  it("doesn't let a pending staff-import invite for the same email invisibly block a club invite (#425)", async () => {
    // The duplicate check is scoped to club-assignable roles, so an IMPORT invite for
    // this email (always DIRECTOR/DEPUTY) never matches it.
    mocks.inviteFindFirst.mockResolvedValue(null);
    await expect(createClubTeamInvite("club-1", { email: "helper@example.test", role: "REGISTRAR" }, { accountId: "account-1" }, now))
      .resolves.toMatchObject({ inviteId: "invite-2" });
  });

  it("lists only sent, club-assignable invites", async () => {
    mocks.inviteFindMany.mockResolvedValue([
      { id: "invite-1", email: "a@example.test", name: "", role: "REGISTRAR", status: "SENT", sentAt: now, sentCount: 1, expiresAt: new Date("2026-10-07T15:00:00Z") },
    ]);
    const invites = await listPendingClubTeamInvites("club-1", now);
    expect(invites).toEqual([{
      id: "invite-1", email: "a@example.test", name: "", role: "REGISTRAR",
      sentAt: now.toISOString(), sentCount: 1, expiresAt: "2026-10-07T15:00:00.000Z", expired: false,
    }]);
    expect(mocks.inviteFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: "club-1", status: "SENT", role: { in: ["REGISTRAR", "REPORTER"] } },
    }));
  });

  it("resends with a fresh expiry, rate-limited", async () => {
    mocks.inviteFindFirst.mockResolvedValue({
      id: "invite-1", email: "a@example.test", name: "", role: "REGISTRAR", status: "SENT",
      sentAt: new Date(now.getTime() - 10 * 60_000),
      organization: { name: "Example Pathfinders", isActive: true },
    });
    const result = await resendClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now);
    expect(result).toEqual({ messageId: "message-1" });
    expect(mocks.inviteUpdateMany).toHaveBeenCalledWith({
      where: { id: "invite-1", status: { in: ["PENDING", "SENT"] } },
      data: expect.objectContaining({ status: "SENT", sentCount: { increment: 1 }, expiresAt: clubInviteExpiry(now) }),
    });
    expect(mocks.inviteUpdate).toHaveBeenCalledWith({ where: { id: "invite-1" }, data: { lastMessageId: "message-1" } });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_INVITE_RESENT" }), client);
  });

  it("refuses to resend too soon after the last send", async () => {
    mocks.inviteFindFirst.mockResolvedValue({
      id: "invite-1", email: "a@example.test", name: "", role: "REGISTRAR", status: "SENT",
      sentAt: new Date(now.getTime() - 60_000),
      organization: { name: "Example Pathfinders", isActive: true },
    });
    await expect(resendClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_RESEND_TOO_SOON" });
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
  });

  it("won't resend or cancel a director/deputy invite from the club side", async () => {
    mocks.inviteFindFirst.mockResolvedValue({
      id: "invite-1", email: "a@example.test", name: "", role: "DIRECTOR", status: "SENT", sentAt: null,
      organization: { name: "Example Pathfinders", isActive: true },
    });
    await expect(resendClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED" });
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1", status: "SENT", role: "DIRECTOR" });
    await expect(cancelClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_ROLE_NOT_ALLOWED" });
  });

  it("an invite id from another club isn't found (404) on resend", async () => {
    mocks.inviteFindFirst.mockResolvedValue(null);
    await expect(resendClubTeamInvite("club-1", "invite-other-club", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_FOUND" });
    expect(mocks.inviteFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "invite-other-club", organizationId: "club-1" }),
    }));
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
  });

  it("serializes a race between two concurrent resends: the guarded update losing means no email or audit (#425)", async () => {
    mocks.inviteFindFirst.mockResolvedValue({
      id: "invite-1", email: "a@example.test", name: "", role: "REGISTRAR", status: "SENT",
      sentAt: new Date(now.getTime() - 10 * 60_000),
      organization: { name: "Example Pathfinders", isActive: true },
    });
    mocks.inviteUpdateMany.mockResolvedValue({ count: 0 });
    await expect(resendClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("cancels a pending invite", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1", status: "SENT", role: "REPORTER" });
    await cancelClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now);
    expect(mocks.inviteUpdateMany).toHaveBeenCalledWith({
      where: { id: "invite-1", status: { in: ["PENDING", "SENT"] } },
      data: expect.objectContaining({ status: "CANCELLED" }),
    });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_INVITE_CANCELLED" }), client);
  });

  it("won't cancel an invite that's already accepted", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1", status: "ACCEPTED", role: "REPORTER" });
    await expect(cancelClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
  });

  it("an invite id from another club isn't found (404) on cancel", async () => {
    mocks.inviteFindFirst.mockResolvedValue(null);
    await expect(cancelClubTeamInvite("club-1", "invite-other-club", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_FOUND" });
    expect(mocks.inviteFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "invite-other-club", organizationId: "club-1" }),
    }));
    expect(mocks.inviteUpdateMany).not.toHaveBeenCalled();
  });

  it("serializes a race between a cancel and a resend: the guarded update losing means no audit (#425)", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1", status: "SENT", role: "REPORTER" });
    mocks.inviteUpdateMany.mockResolvedValue({ count: 0 });
    await expect(cancelClubTeamInvite("club-1", "invite-1", { accountId: "account-1" }, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("listing invites for an account (#425)", () => {
  it("excludes expired invites", async () => {
    await listInvitesForAccount("leader@example.test", now);
    expect(mocks.inviteFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: "SENT",
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      }),
    }));
  });
});

describe("Staff and access club invites (#1276)", () => {
  it("renews the 14-day expiry when a PEOPLE invite is sent again, with the PEOPLE wording", async () => {
    mocks.inviteFindMany.mockResolvedValue([
      { id: "invite-1", email: "leader@example.test", name: "Pat Example", role: "REGISTRAR", source: "PEOPLE", organizationId: "club-1", organization: { name: "Example Pathfinders" } },
    ]);
    await sendClubInvites({ inviteIds: ["invite-1"] }, "admin-1", now);
    expect(mocks.inviteUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "SENT", expiresAt: clubInviteExpiry(now) }) }));
    const message = mocks.outboxCreate.mock.calls[0][0].data;
    expect(message.bodyTextSnapshot).toContain("The Iowa-Missouri Conference has invited you to be registrar for Example Pathfinders on IMAdventist.");
    expect(message.bodyTextSnapshot).toContain("This invite expires in 14 days.");
  });

  it("creates a SENT invite without queueing mail when account email isn't set up", async () => {
    mocks.configured.mockReturnValue(false);
    const created = await createPeopleClubInvite({ ...client, clubInvite: client.clubInvite } as never, { organizationId: "club-1", clubName: "Example Pathfinders", email: "Leader@Example.test", name: "Pat", role: "DIRECTOR", actorUserId: "admin-1" }, now);
    expect(created).toEqual({ inviteId: "invite-2", messageId: null });
    expect(mocks.inviteCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ email: "leader@example.test", source: "PEOPLE", status: "SENT", sentCount: 0, expiresAt: clubInviteExpiry(now) }) }));
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
  });

  it("refuses a second open invite for the same email, club and role", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ id: "invite-1" });
    await expect(createPeopleClubInvite(client as never, { organizationId: "club-1", clubName: "Example Pathfinders", email: "leader@example.test", name: "", role: "DIRECTOR", actorUserId: "admin-1" }, now)).rejects.toMatchObject({ code: "INVITE_ALREADY_OPEN" });
    expect(mocks.inviteCreate).not.toHaveBeenCalled();
  });

  it("accepts a PEOPLE invite only while its sender is still a system administrator or active Clubs Administrator", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, source: "PEOPLE", expiresAt: new Date("2026-10-01T00:00:00Z") });
    mocks.userFindUnique.mockResolvedValue({ globalRole: null });
    mocks.clubsGrantFindFirst.mockResolvedValue(null);
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
    mocks.clubsGrantFindFirst.mockResolvedValue({ id: "grant-1" });
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantCreate).toHaveBeenCalledTimes(1);
  });

  it("accepts a club-sent invite only while its sender still leads that club", async () => {
    const clubInvite = { ...sentInvite, role: "REGISTRAR", source: "CLUB", createdByUserId: null, createdByAccountId: "account-9", expiresAt: new Date("2026-10-01T00:00:00Z") };
    mocks.inviteFindUnique.mockResolvedValue(clubInvite);
    // The sender's role was removed after the invite went out.
    mocks.grantFindFirst.mockResolvedValue(null);
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
    expect(mocks.grantFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: "club-1", attendeeAccountId: "account-9", revokedAt: null, role: { in: ["DIRECTOR", "DEPUTY"] } }),
    }));
    // The sender still holds a director role: the first lookup finds it, the second finds no existing grant for the invitee.
    mocks.grantFindFirst.mockReset();
    mocks.grantFindFirst.mockResolvedValueOnce({ id: "sender-grant" }).mockResolvedValueOnce(null);
    await expect(acceptClubInvite("invite-1", account, now)).resolves.toEqual({ organizationId: "club-1" });
    expect(mocks.grantCreate).toHaveBeenCalledTimes(1);
  });

  it("refuses a club-sent invite whose sender account has been disabled", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "CLUB", createdByUserId: null, createdByAccountId: "account-9" });
    mocks.attendeeFindFirst.mockResolvedValue(null);
    mocks.grantFindFirst.mockResolvedValue({ id: "sender-grant" });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("refuses a PEOPLE invite whose staff sender has been deactivated", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, source: "PEOPLE" });
    mocks.userFindUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    mocks.userFindFirst.mockResolvedValue(null);
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("re-checks a staff member who sent a club invite while acting as director", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, role: "REGISTRAR", source: "CLUB", createdByUserId: "admin-1", createdByAccountId: null });
    mocks.userFindUnique.mockResolvedValue({ globalRole: null });
    mocks.clubsGrantFindFirst.mockResolvedValue(null);
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_NOT_OPEN" });
    expect(mocks.grantCreate).not.toHaveBeenCalled();
  });

  it("treats an expired PEOPLE invite as expired", async () => {
    mocks.inviteFindUnique.mockResolvedValue({ ...sentInvite, source: "PEOPLE", expiresAt: new Date("2026-09-01T00:00:00Z") });
    await expect(acceptClubInvite("invite-1", account, now)).rejects.toMatchObject({ code: "INVITE_EXPIRED" });
  });
});
