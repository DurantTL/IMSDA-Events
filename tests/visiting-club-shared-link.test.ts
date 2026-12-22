/* eslint-disable @typescript-eslint/no-explicit-any -- the in-memory fake database receives loosely typed Prisma arguments */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2292: one shared sign-up link per club event. Who may turn it on and off; that the link is derived and nothing usable
 * is stored; that an off, replaced or closed link opens nothing; and the limits on waiting requests. Synthetic data only.
 */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/communications/account-email", () => ({
  AccountEmailNotConfiguredError: class extends Error {},
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@imsda.test", replyTo: null }),
  isAccountEmailConfigured: () => true,
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: vi.fn() }));

import { AccessDeniedError, type AuthenticatedUser } from "@/modules/access/authorization";
import { VISITING_PENDING_PER_ACCOUNT_MAX, visitingClubRequestInputSchema } from "@/modules/visiting-clubs/domain";
import { parseVisitingRequestQuery, visitingListHref } from "@/modules/visiting-clubs/list-query";
import {
  listVisitingSharedLinks,
  setVisitingSharedLink,
  submitVisitingClubRequest,
  viewVisitingInvite,
} from "@/modules/visiting-clubs/repository";

const systemAdmin = { id: "user-admin", globalRole: "SYSTEM_ADMIN" } as AuthenticatedUser;
const stranger = { id: "user-other", globalRole: null } as AuthenticatedUser;
const NOW = new Date("2027-02-01T15:00:00Z");
const account = { id: "acct-1", verifiedEmail: "Vera.Visitor@example.test", displayName: "Vera Visitor" };
const otherAccount = { id: "acct-2", verifiedEmail: "otto@example.test", displayName: "Otto Other" };

const answers = (clubName = "Synthetic Out-of-State Eagles") => visitingClubRequestInputSchema.parse({
  clubName, clubType: "PATHFINDER", homeConference: "Synthetic Conference", homeChurch: "Synthetic Home Church", directorPhone: "(515) 555-0100", screeningConfirmed: true,
});

function fakeDatabase() {
  const events = new Map<string, any>([
    ["event-1", { id: "event-1", timezone: "America/Chicago", name: "Synthetic Camporee", startsAt: new Date("2027-04-10T15:00:00Z"), endsAt: new Date("2027-04-12T15:00:00Z"), isPublished: true, archivedAt: null, audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE" }],
  ]);
  const links: any[] = [];
  const requests: any[] = [];
  const tx: any = {
    $executeRaw: vi.fn(async () => 1),
    clubsAdministratorGrant: { findFirst: vi.fn(async () => null) },
    event: {
      findFirst: vi.fn(async ({ where }: any) => {
        const event = events.get(where.id);
        return event && event.isPublished === where.isPublished && event.archivedAt === where.archivedAt ? event : null;
      }),
      findMany: vi.fn(async ({ where }: any) => [...events.values()].filter((event) => event.isPublished && event.archivedAt === null && event.endsAt >= where.endsAt.gte)),
    },
    visitingClubSharedLink: {
      upsert: vi.fn(async ({ where, create }: any) => {
        let row = links.find((link) => link.eventId === where.eventId);
        if (!row) links.push((row = { id: `sharedlink${links.length + 1}`, version: 0, enabled: false, ...create }));
        return { id: row.id };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = links.find((link) => link.eventId === where.eventId && link.enabled === where.enabled);
        if (!row) return { count: 0 };
        row.enabled = data.enabled;
        if (data.version) row.version += data.version.increment;
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: any) => links.find((link) => link.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => links.find((link) => link.eventId === where.eventId)),
      findMany: vi.fn(async ({ where }: any) => links.filter((link) => link.enabled && where.eventId.in.includes(link.eventId))),
    },
    visitingClubRequest: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `req-${requests.length + 1}`, status: "PENDING", ...data };
        requests.push(row);
        return { id: row.id };
      }),
      findMany: vi.fn(async ({ where }: any) => requests.filter((row) => (where.submittedByAccountId === row.submittedByAccountId)
        && (where.status === undefined || row.status === where.status)
        && (where.eventId === undefined || row.eventId === where.eventId))),
    },
  };
  const prisma = { ...tx, $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) };
  return { prisma, tx, events, links, requests };
}

let db: ReturnType<typeof fakeDatabase>;

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDatabase();
  mocks.getPrisma.mockReturnValue(db.prisma);
});

const currentUrl = async () => (await listVisitingSharedLinks(systemAdmin, NOW))[0]!.url;
async function turnedOn() {
  await setVisitingSharedLink(systemAdmin, { eventId: "event-1", action: "on" }, NOW);
  return (await currentUrl())!.split("/").pop()!;
}
const view = (token: string, who = account) => viewVisitingInvite(token, who, NOW);
const send = (token: string, name?: string, who = account) => submitVisitingClubRequest(who, token, answers(name), NOW);
const auditActions = () => mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action);

describe("the shared sign-up link (#2292)", () => {
  it("is off until turned on, and only clubs administration may see or change it", async () => {
    expect(await currentUrl()).toBeNull();
    for (const action of ["on", "replace", "off"] as const) {
      await expect(setVisitingSharedLink(stranger, { eventId: "event-1", action }, NOW)).rejects.toBeInstanceOf(AccessDeniedError);
    }
    await expect(listVisitingSharedLinks(stranger, NOW)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(db.links).toHaveLength(0);
  });

  it("lists each event with its start date, to tell same-named events apart", async () => {
    expect((await listVisitingSharedLinks(systemAdmin, NOW))[0]).toMatchObject({ eventName: "Synthetic Camporee", startsOn: "Apr 10, 2027" });
  });

  it("can be copied again, stores nothing usable, and audits ids only", async () => {
    const token = await turnedOn();
    expect(await currentUrl()).toBe(`https://events.imsda.test/account/visiting-club/${token}`);
    expect(JSON.stringify(db.links)).not.toContain(token.split(".")[1]);
    await setVisitingSharedLink(systemAdmin, { eventId: "event-1", action: "on" }, NOW);
    expect((await currentUrl())!.endsWith(token)).toBe(true);
    expect(auditActions()).toEqual(["VISITING_CLUB_SHARED_LINK_TURNED_ON"]);
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata).toEqual({ sharedLinkId: "sharedlink1", eventId: "event-1" });
  });

  it("opens nothing once replaced, turned off, turned on again, altered or the event closes", async () => {
    const first = await turnedOn();
    expect((await view(first)).status).toBe("READY");
    expect((await view(`${first.slice(0, -2)}${first.endsWith("AA") ? "BB" : "AA"}`)).status).toBe("UNAVAILABLE");
    await setVisitingSharedLink(systemAdmin, { eventId: "event-1", action: "replace" }, NOW);
    const second = (await currentUrl())!.split("/").pop()!;
    expect(second).not.toBe(first);
    expect((await view(first)).status).toBe("UNAVAILABLE");
    await expect(send(first)).rejects.toMatchObject({ code: "LINK_NOT_FOUND" });
    await setVisitingSharedLink(systemAdmin, { eventId: "event-1", action: "off" }, NOW);
    expect((await view(second)).status).toBe("UNAVAILABLE");
    await expect(send(second)).rejects.toMatchObject({ code: "LINK_NOT_FOUND" });
    await expect(setVisitingSharedLink(systemAdmin, { eventId: "event-1", action: "replace" }, NOW)).rejects.toMatchObject({ code: "LINK_OFF" });
    const third = await turnedOn();
    expect((await view(second)).status).toBe("UNAVAILABLE");
    db.events.get("event-1").archivedAt = NOW;
    expect((await view(third)).status).toBe("UNAVAILABLE");
    await expect(send(third)).rejects.toMatchObject({ code: "LINK_NOT_FOUND" });
    db.events.get("event-1").archivedAt = null;
    expect((await viewVisitingInvite(third, account, new Date("2027-05-01T00:00:00Z"))).status).toBe("UNAVAILABLE");
    expect(db.requests).toHaveLength(0);
  });

  it("makes the same waiting request for any signed-in account, from the account's own name and address", async () => {
    const token = await turnedOn();
    await send(token);
    await send(token, undefined, otherAccount);
    expect(db.requests).toHaveLength(2);
    expect(db.requests[0]).toMatchObject({ eventId: "event-1", sharedLinkId: "sharedlink1", submittedByAccountId: "acct-1", directorEmail: "vera.visitor@example.test", status: "PENDING" });
    expect(db.requests[0]).not.toHaveProperty("inviteId");
    expect(db.tx.$executeRaw).toHaveBeenCalled();
    const own = await view(token);
    expect(own).toMatchObject({ status: "READY", asked: [{ clubName: "Synthetic Out-of-State Eagles", status: "PENDING" }] });
  });

  it("allows one waiting request per account and club name, and a small number per account", async () => {
    const token = await turnedOn();
    await send(token, "Synthetic Eagles");
    await expect(send(token, "  synthetic   EAGLES ")).rejects.toMatchObject({ code: "DUPLICATE_REQUEST" });
    for (let index = 1; index < VISITING_PENDING_PER_ACCOUNT_MAX; index += 1) await send(token, `Synthetic Club ${index}`);
    await expect(send(token, "Synthetic Club Extra")).rejects.toMatchObject({ code: "TOO_MANY_WAITING" });
    db.requests[0].status = "DECLINED";
    await expect(send(token, "Synthetic Eagles")).resolves.toHaveProperty("id");
  });
});

describe("the requests list address (#2292)", () => {
  it("accepts only known values and keeps defaults out of the address", () => {
    const query = parseVisitingRequestQuery({ q: "  eagles ", state: "nonsense", sort: "drop", page: "-2" });
    expect(query).toEqual({ search: "eagles", state: "ALL", sort: { key: "status", dir: "asc" }, page: 1 });
    expect(visitingListHref(query)).toBe("/admin/clubs/applications?status=visiting&q=eagles");
    expect(visitingListHref(parseVisitingRequestQuery({ state: "PENDING", sort: "club", dir: "desc", page: "3" }))).toBe("/admin/clubs/applications?status=visiting&state=PENDING&sort=club&dir=desc&page=3");
  });
});
