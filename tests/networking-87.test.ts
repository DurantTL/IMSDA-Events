import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Attendee networking (#87): adults only on every read and write, blocks, conflicts, withdrawal. Synthetic data only. */

const db = vi.hoisted(() => ({
  event: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  attendeeAccount: { findMany: vi.fn() },
  attendeeAccountPersonLink: { findMany: vi.fn(), findUnique: vi.fn() },
  personMerge: { findMany: vi.fn() },
  registrationAttendee: { findMany: vi.fn() },
  person: { findMany: vi.fn(), findUnique: vi.fn() },
  networkingProfile: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  networkingSpot: { findFirst: vi.fn(), findMany: vi.fn() },
  networkingMeeting: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  networkingBlock: { findMany: vi.fn(), upsert: vi.fn() },
  networkingReport: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: vi.fn(async () => true) }));

import { findAdultSelvesAtEvent } from "@/modules/event-adults/repository";
import { blockOrReport, hubNetworking, listNetworkingEvents, loadNetworking, requestMeeting, respondToMeeting, saveProfile, withdrawProfile } from "@/modules/networking/account-repository";
import { actOnReport } from "@/modules/networking/staff-repository";
import { timesOverlap } from "@/modules/networking/domain";

const account = { id: "acct-a", verifiedEmail: "avery@example.org" };
const event = { id: "event-1", name: "Sample Retreat", startsAt: new Date("2027-06-01T14:00:00Z"), endsAt: new Date("2027-06-03T22:00:00Z"), timezone: "America/Chicago", ageOfMajority: 18 };
const now = new Date("2027-05-01T00:00:00Z");
const profile = (id: string, accountId: string, name: string) => ({ id, attendeeAccountId: accountId, displayName: name, headline: "", interests: "", church: "", removedAt: null });
const mine = profile("prof-a", "acct-a", "Avery");
const theirs = profile("prof-b", "acct-b", "Blake");
const emails: Record<string, string> = { "acct-a": "avery@example.org", "acct-b": "blake@example.org" };
let ages: Record<string, string>;
const request = { eventId: "event-1", profileId: "prof-b", spotId: "spot-1", startsAt: "2027-06-02T10:00", minutes: 30 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  ages = { "avery@example.org": "1990-01-01", "blake@example.org": "1985-01-01" };
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.event.findFirst.mockResolvedValue(event);
  db.event.findUnique.mockResolvedValue(event);
  db.attendeeAccount.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, email: emails[id], firstName: emails[id]!.split("@")[0], lastName: "Sample", displayName: "" })));
  db.person.findMany.mockImplementation(async () => Object.keys(ages).map((email) => ({ id: `person-${email[0]}`, firstName: email.split("@")[0], lastName: "Sample", normalizedEmail: email })));
  db.attendeeAccountPersonLink.findMany.mockResolvedValue([]);
  db.personMerge.findMany.mockResolvedValue([]);
  db.registrationAttendee.findMany.mockImplementation(async () => Object.entries(ages).map(([email, birth]) => ({
    personId: `person-${email[0]}`, person: { normalizedEmail: email }, formResponses: { birth_date: birth }, profileSnapshot: {}, attendeeTypeDefinition: null,
  })));
  db.networkingProfile.findFirst.mockImplementation(async ({ where }: { where: { id?: string; attendeeAccountId?: string; removedAt?: unknown } }) => {
    if (where.id === "prof-b") return theirs;
    if (where.attendeeAccountId === "acct-a") return mine;
    return null;
  });
  db.networkingProfile.findMany.mockImplementation(async ({ where }: { where: { removedAt?: unknown } }) => (where.removedAt ? [] : [theirs]));
  db.networkingSpot.findFirst.mockResolvedValue({ id: "spot-1" });
  db.networkingSpot.findMany.mockResolvedValue([]);
  db.networkingMeeting.findMany.mockResolvedValue([]);
  db.networkingBlock.findMany.mockResolvedValue([]);
});

afterEach(() => { vi.useRealTimers(); });

describe("who can take part", () => {
  it("decides many accounts at once, matching only each account's own rows", async () => {
    ages["blake@example.org"] = "2015-01-01";
    const result = await findAdultSelvesAtEvent(db as never, [{ id: "acct-a", verifiedEmail: "Avery@example.org" }, { id: "acct-b", verifiedEmail: "blake@example.org" }], "event-1");
    expect([...result.keys()]).toEqual(["acct-a"]);
  });

  it.each([["a minor", "2015-01-01"], ["of unknown age", ""]])("refuses every write for a person who is %s", async (_label, birth) => {
    ages["avery@example.org"] = birth;
    const join = { eventId: "event-1", displayName: "Avery", confirm: true };
    await expect(saveProfile(account, join)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    await expect(blockOrReport(account, { action: "block", eventId: "event-1", profileId: "prof-b" })).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    db.networkingMeeting.findFirst.mockResolvedValue({ id: "m1", requesterAccountId: "acct-b", inviteeAccountId: "acct-a", status: "PENDING" });
    await expect(respondToMeeting(account, { eventId: "event-1", meetingId: "m1", action: "accept" }, now)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    expect(db.networkingProfile.upsert).not.toHaveBeenCalled();
    expect(db.networkingMeeting.create).not.toHaveBeenCalled();
    expect(db.networkingMeeting.update).not.toHaveBeenCalled();
  });

  it("reads nothing back for someone who is no longer eligible, and nothing at all for a stranger", async () => {
    ages["avery@example.org"] = "2015-01-01";
    await expect(loadNetworking(account, "event-1")).resolves.toEqual({ open: false, eventName: "Sample Retreat", hasProfile: true, removed: false, past: [] });
    await expect(hubNetworking(account, "sample-retreat")).resolves.toBeNull();
    db.networkingProfile.findFirst.mockResolvedValue(null);
    await expect(loadNetworking(account, "event-1")).resolves.toBeNull();
  });

  it("drops a person who is no longer an adult from the list and from requests", async () => {
    ages["blake@example.org"] = "2015-01-01";
    const view = await loadNetworking(account, "event-1");
    expect(view).toMatchObject({ open: true, people: { total: 0 } });
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists only the four profile lines, never an account or email", async () => {
    const view = await loadNetworking(account, "event-1");
    expect(view && view.open && "people" in view ? view.people!.items : []).toEqual([{ id: "prof-b", displayName: "Blake", headline: "", interests: "", church: "" }]);
    expect(JSON.stringify(view)).not.toMatch(/example\.org|acct-/);
  });

  it("is unavailable when the module is off, because every lookup asks for it", async () => {
    db.event.findFirst.mockResolvedValue(null);
    await expect(saveProfile(account, { eventId: "event-1", displayName: "Avery", confirm: true })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(db.event.findFirst.mock.calls[0]![0].where).toEqual({ id: "event-1", endsAt: { gte: now }, modules: { some: { moduleKey: "networking" } } });
  });

  it("does not let a removed person join again", async () => {
    db.networkingProfile.findFirst.mockResolvedValue({ id: "prof-old" });
    await expect(saveProfile(account, { eventId: "event-1", displayName: "Avery", confirm: true })).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    expect(db.networkingProfile.upsert).not.toHaveBeenCalled();
  });
});

describe("after the event has ended", () => {
  it("closes joining, the page and the event page card", async () => {
    vi.setSystemTime(new Date("2027-06-04T00:00:00Z"));
    db.event.findFirst.mockImplementation(async ({ where }: { where: { endsAt?: { gte: Date } } }) => (where.endsAt && where.endsAt.gte > event.endsAt ? null : event));
    await expect(saveProfile(account, { eventId: "event-1", displayName: "Avery", confirm: true })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(loadNetworking(account, "event-1")).resolves.toMatchObject({ open: false });
    await expect(hubNetworking(account, "sample-retreat")).resolves.toBeNull();
    expect(db.networkingProfile.upsert).not.toHaveBeenCalled();
  });
});

describe("staff removal", () => {
  /** The same person's other account was removed: the row carries their person, not this account. */
  const removedElsewhere = () => {
    db.networkingProfile.findFirst.mockImplementation(async ({ where }: { where: { OR?: Array<{ personId?: { in: string[] } }>; attendeeAccountId?: string } }) => {
      if (where.OR) return where.OR.some((item) => item.personId?.in.includes("person-a")) ? { id: "prof-old" } : null;
      return where.attendeeAccountId === "acct-a" ? mine : null;
    });
  };

  it("covers every account of that person, on reads and writes", async () => {
    removedElsewhere();
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "NOT_ELIGIBLE" });
    await expect(loadNetworking(account, "event-1")).resolves.toMatchObject({ removed: true, hasProfile: false, profile: null });
    await expect(hubNetworking(account, "sample-retreat")).resolves.toBeNull();
    db.event.findMany.mockResolvedValue([{ id: "event-1", name: "Sample Retreat" }]);
    db.networkingProfile.findMany.mockResolvedValue([{ eventId: "event-1", removedAt: null, withdrawnAt: null, event: { name: "Sample Retreat", modules: [{ id: "m" }] } }]);
    await expect(listNetworkingEvents(account, now)).resolves.toEqual([{ eventId: "event-1", eventName: "Sample Retreat", joined: false, open: false, removed: true, canOpen: true }]);
  });

  it("hides another account of a removed person from the list", async () => {
    db.networkingProfile.findMany.mockImplementation(async ({ where }: { where: { removedAt?: unknown } }) => (where.removedAt ? [{ personId: "person-b" }] : [theirs]));
    await expect(loadNetworking(account, "event-1")).resolves.toMatchObject({ people: { total: 0 } });
  });

  it("is recorded on the account when the person can't be named any more", async () => {
    db.networkingReport.findFirst.mockResolvedValue({ id: "r1", reportedAccountId: "acct-b", reportedPersonId: "" });
    db.networkingProfile.findFirst.mockResolvedValue(null);
    db.networkingProfile.findMany.mockResolvedValue([]);
    db.attendeeAccountPersonLink.findUnique.mockResolvedValue(null);
    await actOnReport("event-1", "r1", "staff-1", { action: "remove" });
    expect(db.networkingProfile.create.mock.calls[0]![0].data).toMatchObject({ attendeeAccountId: "acct-b", personId: null, removedAt: expect.any(Date) });
  });
});

describe("meetings", () => {
  it("stores the time in the event's zone, after locking both accounts in order", async () => {
    await requestMeeting(account, request, now);
    expect(db.networkingMeeting.create.mock.calls[0]![0].data).toMatchObject({ requesterAccountId: "acct-a", inviteeAccountId: "acct-b", startsAt: new Date("2027-06-02T15:00:00Z"), endsAt: new Date("2027-06-02T15:30:00Z") });
    expect(db.$executeRaw.mock.calls.map((call) => call[1])).toEqual(["networking:acct-a", "networking:acct-b"]);
  });

  it("refuses a time outside the event", async () => {
    await expect(requestMeeting(account, { ...request, startsAt: "2027-06-05T10:00" }, now)).rejects.toMatchObject({ code: "INVALID", field: "startsAt" });
  });

  it("refuses an overlap with either person's accepted meeting, but not back-to-back times", async () => {
    db.networkingMeeting.findMany.mockImplementation(async ({ where }: { where: { status?: string } }) => (where.status === "ACCEPTED" ? [{ eventId: "event-1", requesterAccountId: "acct-a", inviteeAccountId: "acct-b" }] : []));
    db.networkingProfile.findMany.mockResolvedValue([theirs]);
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "CONFLICT" });
    const at = (from: number, to: number) => ({ startsAt: new Date(from), endsAt: new Date(to) });
    expect(timesOverlap(at(0, 10), at(10, 20))).toBe(false);
    expect(timesOverlap(at(0, 11), at(10, 20))).toBe(true);
  });

  it("caps repeat requests to one person", async () => {
    db.networkingMeeting.findMany.mockImplementation(async ({ where }: { where: { requesterAccountId?: string } }) => (where.requesterAccountId ? Array(3).fill({ inviteeAccountId: "acct-b", status: "DECLINED" }) : []));
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "LIMIT" });
  });

  it("answers a request over the cap the same whether or not the other person is busy", async () => {
    db.networkingMeeting.findMany.mockImplementation(async ({ where }: { where: { status?: string; requesterAccountId?: string } }) => (
      where.status === "ACCEPTED" ? [{ eventId: "event-1", requesterAccountId: "acct-a", inviteeAccountId: "acct-b" }]
        : where.requesterAccountId ? Array(3).fill({ inviteeAccountId: "acct-b", status: "DECLINED" }) : []));
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "LIMIT" });
  });

  it("lets only the invitee accept", async () => {
    db.networkingMeeting.findFirst.mockResolvedValue({ id: "m1", requesterAccountId: "acct-a", inviteeAccountId: "acct-b", status: "PENDING" });
    await expect(respondToMeeting(account, { eventId: "event-1", meetingId: "m1", action: "accept" }, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.networkingMeeting.update).not.toHaveBeenCalled();
  });
});

describe("safety and leaving", () => {
  it("hides a blocked person both ways and cancels meetings between the two", async () => {
    await blockOrReport(account, { action: "block", eventId: "event-1", profileId: "prof-b" });
    expect(db.networkingBlock.upsert.mock.calls[0]![0].create).toEqual({ eventId: "event-1", blockerAccountId: "acct-a", blockedAccountId: "acct-b" });
    expect(db.networkingMeeting.updateMany.mock.calls[0]![0].data).toEqual({ status: "CANCELLED" });
    db.networkingBlock.findMany.mockResolvedValue([{ blockerAccountId: "acct-b", blockedAccountId: "acct-a" }]);
    expect(await loadNetworking(account, "event-1")).toMatchObject({ people: { total: 0 } });
    await expect(requestMeeting(account, request, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("shows a meeting with someone out of view as cancelled, with no name", async () => {
    db.networkingBlock.findMany.mockResolvedValue([{ blockerAccountId: "acct-b", blockedAccountId: "acct-a" }]);
    db.networkingMeeting.findMany.mockResolvedValue([{ id: "m1", requesterAccountId: "acct-a", inviteeAccountId: "acct-b", status: "ACCEPTED", startsAt: event.startsAt, spot: { name: "Lobby" } }]);
    const view = await loadNetworking(account, "event-1");
    expect(view && "meetings" in view ? view.meetings : []).toMatchObject([{ status: "CANCELLED", withName: null }]);
  });

  it("takes a report after the reporter left and the other blocked them, with no age check", async () => {
    ages["avery@example.org"] = "";
    db.networkingBlock.findMany.mockResolvedValue([{ blockerAccountId: "acct-b", blockedAccountId: "acct-a" }]);
    db.networkingProfile.findFirst.mockImplementation(async ({ where }: { where: { attendeeAccountId?: string } }) => (
      where.attendeeAccountId === "acct-a" ? { displayName: "" } : { displayName: "", personId: "person-b" }));
    db.networkingMeeting.findFirst.mockResolvedValue({ requesterAccountId: "acct-b", inviteeAccountId: "acct-a", requesterName: "Blake", inviteeName: "Avery" });
    await blockOrReport(account, { action: "report", eventId: "event-1", meetingId: "m1", reason: "Synthetic words", alsoBlock: true });
    expect(db.networkingReport.create.mock.calls[0]![0].data).toMatchObject({ reporterName: "Avery", reportedName: "Blake", reportedPersonId: "person-b" });
    expect(db.networkingBlock.upsert).toHaveBeenCalled();
    expect(db.registrationAttendee.findMany).not.toHaveBeenCalled();
  });

  it("names a report from the meeting as it reads inside the locks", async () => {
    db.networkingProfile.findFirst.mockImplementation(async () => ({ displayName: "", personId: "person-b" }));
    const meeting = { requesterAccountId: "acct-b", inviteeAccountId: "acct-a", requesterName: "Blake", inviteeName: "Avery" };
    db.networkingMeeting.findFirst.mockResolvedValueOnce(meeting).mockResolvedValueOnce({ ...meeting, requesterName: "" });
    await blockOrReport(account, { action: "report", eventId: "event-1", meetingId: "m1", reason: "Synthetic words" });
    expect(db.networkingReport.create.mock.calls[0]![0].data).toMatchObject({ reportedName: "Someone who left networking" });
  });

  it("takes no report from someone who never joined", async () => {
    db.networkingProfile.findFirst.mockImplementation(async ({ where }: { where: { id?: string } }) => (where.id ? theirs : null));
    await expect(blockOrReport(account, { action: "report", eventId: "event-1", profileId: "prof-b", reason: "Synthetic words" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.networkingReport.create).not.toHaveBeenCalled();
  });

  it("leaves with the module off and no age check, deleting the profile and cancelling meetings", async () => {
    db.event.findFirst.mockResolvedValue(null);
    ages["avery@example.org"] = "";
    await withdrawProfile(account, { eventId: "event-1" });
    expect(db.networkingProfile.update).toHaveBeenCalledWith({ where: { id: "prof-a" }, data: { displayName: "", headline: "", interests: "", church: "", withdrawnAt: now } });
    expect(db.networkingMeeting.updateMany).toHaveBeenCalled();
    expect(db.registrationAttendee.findMany).not.toHaveBeenCalled();
  });

  it("keeps the blank row of a staff removal when the person leaves", async () => {
    db.networkingProfile.findFirst.mockResolvedValue({ id: "prof-a", removedAt: new Date() });
    await withdrawProfile(account, { eventId: "event-1" });
    expect(db.networkingProfile.update).not.toHaveBeenCalled();
  });

  it("removes a reported profile's text and audits without names or words", async () => {
    db.networkingReport.findFirst.mockResolvedValue({ id: "r1", reportedAccountId: "acct-b", reportedPersonId: "person-b" });
    db.networkingProfile.updateMany.mockResolvedValue({ count: 1 });
    await actOnReport("event-1", "r1", "staff-1", { action: "remove" });
    expect(db.networkingProfile.updateMany.mock.calls[0]![0].data).toMatchObject({ displayName: "", headline: "", interests: "", church: "", removedAt: expect.any(Date) });
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/Blake|example\.org/);
  });
});
