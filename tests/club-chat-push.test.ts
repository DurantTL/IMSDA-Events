import { createECDH, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club group notifications: who is alerted, what is sent and what is refused. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() });
  const db = { platformSettings: model(), clubChatMembership: model(), clubChatPushSubscription: model(), $transaction: vi.fn() };
  return { teen: vi.fn(), db, eligibility: vi.fn(), accepted: vi.fn(), signInStep: vi.fn(), audit: vi.fn(), after: vi.fn(), seal: vi.fn(), session: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/lib/secret-box", () => ({ sealSecret: mocks.seal, openSecret: (value: string) => value.slice("sealed:".length) }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility }));
vi.mock("@/modules/club-chat/agreement", () => ({ hasAcceptedAgreement: mocks.accepted }));
vi.mock("@/modules/club-chat/teens", () => ({ isTeenAccountId: mocks.teen }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.signInStep }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));

import webpush from "web-push";
import { PATCH } from "@/app/api/admin/platform-settings/club-chat/route";
import { removeClubChatPushForPerson } from "@/modules/club-chat/push-removal";
import { pushActionSchema } from "@/modules/club-chat/domain";
import { performPushAction, queueClubChatAlerts, sendClubChatAlerts } from "@/modules/club-chat/push";
import { isAllowedPushEndpoint } from "@/modules/club-chat/push-endpoints";
import { setClubChatPushEnabled } from "@/modules/club-chat/push-settings";

const now = new Date("2027-05-01T12:00:00Z");
const keys = webpush.generateVAPIDKeys();
const receiver = createECDH("prime256v1");
const p256dh = receiver.generateKeys("base64url");
const auth = randomBytes(16).toString("base64url");
const endpoint = "https://fcm.googleapis.com/fcm/send/synthetic";
const device = (extra: Record<string, unknown> = {}, session: Record<string, unknown> = {}) => ({
  id: "d1", sessionId: "s1", endpoint, p256dh, auth, ...extra,
  session: { revokedAt: null, expiresAt: new Date("2027-05-10T00:00:00Z"), lastSeenAt: new Date("2027-05-01T11:00:00Z"), ...session },
});
const member = { id: "cm2", accountId: "a2", personId: "p2", accountEmail: "alex@example.test", group: { ministry: "PATHFINDER" } };
const message = { groupId: "g1", authorAccountId: "a1", fromAdmin: false, minorsNoticed: false };
const reply = (status = 201) => vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: true, clubChatPushEnabled: true, clubChatPushPublicKey: keys.publicKey, sealedClubChatPushPrivateKey: `sealed:${keys.privateKey}` });
  db.clubChatMembership.findMany.mockResolvedValue([member]);
  db.clubChatMembership.updateMany.mockResolvedValue({ count: 1 });
  db.clubChatPushSubscription.findMany.mockResolvedValue([device()]);
  db.clubChatPushSubscription.updateMany.mockResolvedValue({ count: 1 });
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.accepted.mockResolvedValue(true);
  mocks.signInStep.mockResolvedValue("OK");
  mocks.seal.mockImplementation((value: string) => `sealed:${value}`);
});

describe("push addresses", () => {
  it("accepts only https on the known push services", () => {
    for (const ok of [endpoint, "https://web.push.apple.com/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://wns2-by3p.notify.windows.com/w/?token=abc"]) {
      expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x", "https://fcm.googleapis.com.example.test/x", "https://notify.windows.com.example.test/x", "https://127.0.0.1/x", "https://localhost/x", "https://example.test/push.apple.com", "not a url"]) {
      expect(isAllowedPushEndpoint(bad), bad).toBe(false);
    }
  });

  it("refuses to store any other address", async () => {
    await expect(performPushAction("a1", "s1", { action: "SUBSCRIBE", endpoint: "https://example.test/x", p256dh, auth })).rejects.toThrow("not supported");
    expect(mocks.db.clubChatPushSubscription.upsert).not.toHaveBeenCalled();
    expect(pushActionSchema.safeParse({ action: "SUBSCRIBE", endpoint, p256dh: "short", auth }).success).toBe(false);
  });

  it("keeps at most ten devices for an account", async () => {
    mocks.db.clubChatPushSubscription.findMany.mockResolvedValue([{ id: "old" }]);
    await performPushAction("a1", "s1", { action: "SUBSCRIBE", endpoint, p256dh, auth });
    expect(mocks.db.clubChatPushSubscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 9 }));
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["old"] } } });
  });

  it("moves a device to a new sign-in only for its own account and only if the old one was not signed out", async () => {
    expect(await performPushAction("a1", "s2", { action: "CHECK", endpoint })).toEqual({ on: true });
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { endpoint, accountId: { not: "a1" } } });
    expect(mocks.db.clubChatPushSubscription.updateMany).toHaveBeenCalledWith({ where: { endpoint, accountId: "a1", session: { revokedAt: null } }, data: { sessionId: "s2" } });
  });
});

describe("sending", () => {
  it("never alerts someone under 18 about a message posted without the under-18 notice", async () => {
    mocks.teen.mockResolvedValue(true);
    const fetchImpl = reply();
    await sendClubChatAlerts(message, { now, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    await sendClubChatAlerts({ ...message, minorsNoticed: true }, { now, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("sends an encrypted alert that carries only the group id and follows no redirect", async () => {
    const encrypt = vi.spyOn(webpush, "generateRequestDetails");
    const fetchImpl = reply();
    await sendClubChatAlerts(message, { now, fetchImpl });
    expect(encrypt.mock.calls[0]![1]).toBe(JSON.stringify({ groupId: "g1" }));
    expect(fetchImpl).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST", redirect: "manual" }));
    // Nothing outside the encrypted body names the group.
    const headers = fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(Object.keys(headers).map((name) => name.toLowerCase()).sort()).toEqual(["authorization", "content-encoding", "content-type", "ttl", "urgency"]);
    expect(JSON.stringify(headers)).not.toContain('"g1"');
    encrypt.mockRestore();
  });

  it("asks only for members who want it, are not muted, are not the author and were not just alerted", async () => {
    await sendClubChatAlerts(message, { now, fetchImpl: reply() });
    const where = mocks.db.clubChatMembership.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ groupId: "g1", accountId: { not: "a1" }, mutedAt: null, removedAt: null, leftAt: null, notify: { in: ["ALL"] } });
    expect(where.OR).toEqual([{ lastAlertAt: null }, { lastAlertAt: { lte: new Date("2027-05-01T11:55:00Z") } }]);
    await sendClubChatAlerts({ ...message, fromAdmin: true }, { now, fetchImpl: reply() });
    expect(mocks.db.clubChatMembership.findMany.mock.calls[1]![0].where.notify).toEqual({ in: ["ALL", "ANNOUNCEMENTS"] });
  });

  it.each([
    ["the switch is off", () => mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: true, clubChatPushEnabled: false })],
    ["club groups are off", () => mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: false, clubChatPushEnabled: true })],
    ["the member is no longer eligible", () => mocks.eligibility.mockResolvedValue({ eligible: false, reason: "SCREENING" })],
    ["the agreement is not accepted", () => mocks.accepted.mockResolvedValue(false)],
    ["the sign-in step is not finished", () => mocks.signInStep.mockResolvedValue("ENTER_CODE")],
    ["the sign-in expired", () => mocks.db.clubChatPushSubscription.findMany.mockResolvedValue([device({}, { expiresAt: new Date("2027-04-30T00:00:00Z") })])],
    ["the sign-in sat idle", () => mocks.db.clubChatPushSubscription.findMany.mockResolvedValue([device({}, { lastSeenAt: new Date("2027-04-01T00:00:00Z") })])],
    ["another message just claimed the alert", () => mocks.db.clubChatMembership.updateMany.mockResolvedValue({ count: 0 })],
  ])("sends nothing when %s", async (_name, arrange) => {
    arrange();
    const fetchImpl = reply();
    await sendClubChatAlerts(message, { now, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("forgets signed-out devices and accounts that can never use club groups", async () => {
    mocks.db.clubChatPushSubscription.findMany.mockResolvedValue([device({}, { revokedAt: now })]);
    await sendClubChatAlerts(message, { now, fetchImpl: reply() });
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["d1"] } } });
    mocks.eligibility.mockResolvedValue({ eligible: false, reason: "UNVERIFIED" });
    await sendClubChatAlerts(message, { now, fetchImpl: reply() });
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { accountId: "a2" } });
  });

  it.each([404, 410])("drops a device the service reports gone (%i)", async (status) => {
    await sendClubChatAlerts(message, { now, fetchImpl: reply(status) });
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { id: "d1" } });
  });

  it("keeps the device and never throws when sending fails", async () => {
    await sendClubChatAlerts(message, { now, fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")) });
    mocks.db.clubChatMembership.findMany.mockRejectedValue(new Error("down"));
    await expect(sendClubChatAlerts(message, { now })).resolves.toBeUndefined();
    expect(mocks.db.clubChatPushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it("does no work before the response: posting only queues it", () => {
    queueClubChatAlerts(message);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.db.platformSettings.findUnique).not.toHaveBeenCalled();
  });
});

describe("personal-data removal", () => {
  it("forgets the devices of both records of a merged pair", async () => {
    const tx = {
      personMerge: { findMany: vi.fn(async ({ where }: { where: { primaryPersonId?: { in: string[] }; secondaryPersonId?: { in: string[] } } }) => {
        const pair = { primaryPersonId: "p1", secondaryPersonId: "p2" };
        return where.primaryPersonId?.in.includes("p1") || where.secondaryPersonId?.in.includes("p2") ? [pair] : [];
      }) },
      person: { findMany: vi.fn(async () => [{ firstName: "Dana", lastName: "Sample", normalizedEmail: "dana@example.test" }]) },
      attendeeAccount: { findMany: vi.fn(async () => [{ id: "a1", email: "dana@example.test", firstName: "Dana", lastName: "Sample", displayName: "Dana Sample", personLink: { personId: "p2" } }]) },
      clubChatPushSubscription: { deleteMany: vi.fn() },
    };
    await removeClubChatPushForPerson(tx as never, "p1");
    const where = tx.clubChatPushSubscription.deleteMany.mock.calls[0]![0].where;
    expect(where.OR[0]).toEqual({ accountId: { in: ["a1"] } });
    expect([...where.OR[1].account.clubChatMemberships.some.personId.in].sort()).toEqual(["p1", "p2"]);
  });
});

describe("the switch", () => {
  it("tells the administrator plainly when the server has no encryption key", async () => {
    mocks.db.platformSettings.findUnique.mockResolvedValue(null);
    mocks.seal.mockImplementation(() => { throw new Error("no key"); });
    mocks.session.mockResolvedValue({ user: { id: "u1", globalRole: "SYSTEM_ADMIN" } });
    const response = await PATCH(new Request("https://events.test/api", { method: "PATCH", body: JSON.stringify({ pushEnabled: true }) }));
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("encryption key is not set up");
    expect(mocks.db.platformSettings.upsert).not.toHaveBeenCalled();
  });

  it("makes a key pair once, seals the private half and audits no key", async () => {
    mocks.db.platformSettings.findUnique.mockResolvedValue(null);
    await setClubChatPushEnabled(true, "u1", now);
    const stored = mocks.db.platformSettings.upsert.mock.calls[0]![0].update;
    expect(stored.sealedClubChatPushPrivateKey).toMatch(/^sealed:/);
    expect(stored.clubChatPushPublicKey).toHaveLength(87);
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(stored.clubChatPushPublicKey);
    mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatPushPublicKey: "p", sealedClubChatPushPrivateKey: "s" });
    await setClubChatPushEnabled(true, "u1", now);
    expect(mocks.db.platformSettings.upsert.mock.calls[1]![0].update).not.toHaveProperty("clubChatPushPublicKey");
  });
});
