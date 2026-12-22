import { beforeEach, describe, expect, it, vi } from "vitest";

/** Exhibitor lead capture (#87): the adult rule, the matching rule, exhibitor isolation, withdrawal and the CSV. Synthetic data only. */

const db = vi.hoisted(() => ({
  event: { findUnique: vi.fn() },
  attendeeAccount: { findUnique: vi.fn(), findMany: vi.fn() },
  attendeeAccountPersonLink: { findMany: vi.fn() },
  person: { findMany: vi.fn() },
  personMerge: { findMany: vi.fn() },
  registrationAttendee: { findMany: vi.fn() },
  exhibitor: { findFirst: vi.fn(), findMany: vi.fn() },
  exhibitorLead: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));

import { decideAdultAtEvent } from "@/modules/event-adults/domain";
import { findAdultSelfAtEvent } from "@/modules/event-adults/repository";
import { exportExhibitorLeads, listExhibitorLeads, listOwnShares, loadBooth, shareContactCard, updateFollowUp, withdrawShare } from "@/modules/exhibitor-leads/account-repository";
import { leadsCsv, SHARE_REFUSED_MESSAGE } from "@/modules/exhibitor-leads/domain";

const account = { id: "acct-1", verifiedEmail: "Avery@example.org", displayName: "Avery Sample" };
const token = "t".repeat(32);
const booth = { id: "exh-1", name: "Sample Books", eventId: "event-1", event: { name: "Sample Retreat", endsAt: new Date("2030-06-03T22:00:00Z"), timezone: "America/Chicago" } };
const attendee = (over: Record<string, unknown> = {}) => ({ personId: "person-1", formResponses: { birth_date: "1990-01-01" }, profileSnapshot: {}, attendeeTypeDefinition: null, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.event.findUnique.mockResolvedValue({ startsAt: new Date("2027-06-01T15:00:00Z"), timezone: "America/Chicago", ageOfMajority: 18 });
  db.attendeeAccount.findUnique.mockResolvedValue({ firstName: "Avery", lastName: "Sample", phone: null });
  db.attendeeAccountPersonLink.findMany.mockResolvedValue([]);
  db.attendeeAccount.findMany.mockResolvedValue([{ id: "acct-1", firstName: "Avery", lastName: "Sample", displayName: "Avery Sample" }]);
  db.person.findMany.mockResolvedValue([{ id: "person-1", firstName: "Avery", lastName: "Sample", normalizedEmail: "avery@example.org" }]);
  db.personMerge.findMany.mockResolvedValue([]);
  db.registrationAttendee.findMany.mockResolvedValue([attendee()]);
  db.exhibitor.findFirst.mockResolvedValue(booth);
  db.exhibitorLead.findUnique.mockResolvedValue(null);
  db.exhibitorLead.upsert.mockResolvedValue({ id: "lead-1" });
});

describe("adult at the event", () => {
  const row = (birthDate: "ADULT" | "MINOR" | "UNKNOWN", statedAge: "ADULT" | "MINOR" | "UNKNOWN" = "UNKNOWN", type: "ADULT" | "MINOR" | "UNKNOWN" = "UNKNOWN") => ({ birthDate, statedAge, type });

  it("needs one adult signal and no minor signal", () => {
    expect(decideAdultAtEvent([])).toBe(false);
    expect(decideAdultAtEvent([row("UNKNOWN")])).toBe(false);
    expect(decideAdultAtEvent([row("ADULT")])).toBe(true);
    expect(decideAdultAtEvent([row("UNKNOWN", "UNKNOWN", "ADULT")])).toBe(true);
    expect(decideAdultAtEvent([row("ADULT", "MINOR")])).toBe(false);
    expect(decideAdultAtEvent([row("ADULT", "UNKNOWN", "MINOR")])).toBe(false);
    expect(decideAdultAtEvent([row("ADULT"), row("MINOR")])).toBe(false);
  });

  const matchedIds = () => db.registrationAttendee.findMany.mock.calls.at(-1)![0].where.personId.in as string[];

  it("uses only the linked person and its merges for a linked account, never the email", async () => {
    db.attendeeAccountPersonLink.findMany.mockResolvedValue([{ accountId: "acct-1", personId: "linked-old" }]);
    db.personMerge.findMany.mockImplementation(async ({ where }: { where: { secondaryPersonId?: { in: string[] }; primaryPersonId?: { in: string[] } } }) => {
      const merge = { primaryPersonId: "linked-root", secondaryPersonId: "linked-old" };
      if (where.secondaryPersonId) return where.secondaryPersonId.in.includes(merge.secondaryPersonId) ? [merge] : [];
      return where.primaryPersonId!.in.includes(merge.primaryPersonId) ? [merge] : [];
    });
    await findAdultSelfAtEvent(db as never, account, "event-1");
    expect(matchedIds().sort()).toEqual(["linked-old", "linked-root"]);
    expect(db.person.findMany).not.toHaveBeenCalled();
    expect(db.registrationAttendee.findMany.mock.calls[0]![0].where).toEqual({
      eventId: "event-1",
      registration: { status: { in: ["SUBMITTED", "CONFIRMED", "WAITLISTED"] } },
      person: { anonymizedAt: null },
      personId: { in: expect.any(Array) },
    });
  });

  it("needs both the verified email and the account's name for an account with no link", async () => {
    db.person.findMany.mockResolvedValue([
      { id: "person-1", firstName: " AVERY ", lastName: "sample", normalizedEmail: "avery@example.org" },
      { id: "relative", firstName: "Riley", lastName: "Sample", normalizedEmail: "avery@example.org" },
      { id: "namesake", firstName: "Avery", lastName: "Sample", normalizedEmail: "other@example.org" },
    ]);
    await findAdultSelfAtEvent(db as never, account, "event-1");
    expect(matchedIds()).toEqual(["person-1"]);
    db.person.findMany.mockResolvedValue([{ id: "relative", firstName: "Riley", lastName: "Sample", normalizedEmail: "avery@example.org" }]);
    db.registrationAttendee.findMany.mockResolvedValue([]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toBeNull();
  });

  it.each([
    ["a stated age", { profileSnapshot: { identityUpdatedBy: "STAFF_ATTENDEE_SUBSTITUTION", ageOnEventDate: 9 } }],
    ["an attendee type", { profileSnapshot: { identityUpdatedBy: "STAFF_ATTENDEE_SUBSTITUTION" }, attendeeTypeDefinition: { minimumAge: 0, maximumAge: 12 } }],
  ])("keeps a minor signal from %s on a substituted row", async (_label, over) => {
    db.registrationAttendee.findMany.mockResolvedValue([attendee({ formResponses: {} }), attendee({ formResponses: {}, ...over }), attendee()]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toBeNull();
  });

  it("reads no age from a row staff substituted to another person", async () => {
    db.registrationAttendee.findMany.mockResolvedValue([attendee({
      profileSnapshot: { identityUpdatedBy: "STAFF_ATTENDEE_SUBSTITUTION", ageOnEventDate: 40 },
      attendeeTypeDefinition: { minimumAge: 18, maximumAge: null },
    })]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toBeNull();
  });

  it("treats 18 at the event's start as adult and the day before as not", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-06-01T15:00:00Z"));
    db.registrationAttendee.findMany.mockResolvedValue([attendee({ formResponses: { birth_date: "2009-06-01" } })]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toEqual({ personId: "person-1" });
    db.registrationAttendee.findMany.mockResolvedValue([attendee({ formResponses: { birth_date: "2009-06-02" } })]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toBeNull();
    vi.useRealTimers();
  });

  it("also needs a known birth date to be an adult's today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-01T15:00:00Z"));
    db.registrationAttendee.findMany.mockResolvedValue([attendee({ formResponses: { birth_date: "2009-05-01" } })]);
    await expect(findAdultSelfAtEvent(db as never, account, "event-1")).resolves.toBeNull();
    vi.useRealTimers();
  });
});

describe("sharing", () => {
  const input = { token, confirm: true };

  it.each([
    ["not matched to anyone", []],
    ["a minor", [attendee({ formResponses: { birth_date: "2015-01-01" } })]],
    ["of unknown age", [attendee({ formResponses: {} })]],
  ])("refuses a person who is %s, with one wording, and stores nothing", async (_label, rows) => {
    db.registrationAttendee.findMany.mockResolvedValue(rows);
    await expect(shareContactCard(account, input)).rejects.toMatchObject({ code: "NOT_ELIGIBLE", message: SHARE_REFUSED_MESSAGE });
    expect(db.exhibitorLead.upsert).not.toHaveBeenCalled();
    expect(SHARE_REFUSED_MESSAGE).not.toMatch(/birth|age \d|under 18/i);
  });

  it("stores name and email only unless phone and church are sent, and audits no personal value", async () => {
    await shareContactCard(account, input);
    expect(db.exhibitorLead.upsert.mock.calls[0]![0].create).toMatchObject({ sharedName: "Avery Sample", sharedEmail: "Avery@example.org", sharedPhone: null, sharedChurch: null, personId: "person-1" });
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/Avery|example\.org/);
  });

  it("locks the account before it checks the booth, the person and their card", async () => {
    await shareContactCard(account, input);
    const locked = db.$executeRaw.mock.invocationCallOrder[0]!;
    expect(db.$executeRaw.mock.calls[0]![1]).toBe("exhibitor-share:acct-1");
    for (const read of [db.exhibitor.findFirst, db.registrationAttendee.findMany, db.attendeeAccount.findUnique]) {
      expect(read.mock.invocationCallOrder[0]!).toBeGreaterThan(locked);
    }
  });

  it("moves the consent time only when what is shared changes", async () => {
    const stored = { withdrawnAt: null, sharedName: "Avery Sample", sharedEmail: "Avery@example.org", sharedPhone: null, sharedChurch: null };
    db.exhibitorLead.findUnique.mockResolvedValue(stored);
    await shareContactCard(account, input);
    expect(db.exhibitorLead.upsert.mock.calls[0]![0].update).not.toHaveProperty("consentedAt");
    await shareContactCard(account, { ...input, church: "Sample Church" });
    expect(db.exhibitorLead.upsert.mock.calls[1]![0].update).toMatchObject({ consentedAt: expect.any(Date), sharedChurch: "Sample Church" });
  });

  it("shows the stored values for a live share", async () => {
    db.exhibitorLead.findUnique.mockResolvedValue({ id: "lead-1", withdrawnAt: null, sharedName: "Avery Earlier", sharedEmail: "earlier@example.org", sharedPhone: null, sharedChurch: null });
    await expect(loadBooth(account, token)).resolves.toMatchObject({ shared: { name: "Avery Earlier", email: "earlier@example.org" }, card: { name: "Avery Sample" } });
  });

  it("is unavailable when the module is off or the booth is off, because the lookup asks for both", async () => {
    db.exhibitor.findFirst.mockResolvedValue(null);
    await expect(shareContactCard(account, input)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(loadBooth(account, token)).resolves.toBeNull();
    expect(db.exhibitor.findFirst.mock.calls[0]![0].where).toEqual({ boothToken: token, isActive: true, linkActive: true, event: { modules: { some: { moduleKey: "exhibitor-leads" } } } });
  });

  it("still lets the person see and take back their shares when the module is off", async () => {
    db.exhibitorLead.findFirst.mockResolvedValue({ id: "lead-1", eventId: "event-1", exhibitorId: "exh-1" });
    db.exhibitorLead.findMany.mockResolvedValue([]);
    await withdrawShare(account, { leadId: "lead-1" });
    await listOwnShares(account);
    expect(db.exhibitorLead.findFirst.mock.calls[0]![0].where).toEqual({ id: "lead-1", attendeeAccountId: "acct-1", withdrawnAt: null });
    expect(db.exhibitorLead.findMany.mock.calls[0]![0].where).toEqual({ attendeeAccountId: "acct-1", withdrawnAt: null });
  });

  it("clears every stored value on withdrawal, and only for the person's own share", async () => {
    db.exhibitorLead.findFirst.mockResolvedValue({ id: "lead-1", eventId: "event-1", exhibitorId: "exh-1" });
    await withdrawShare(account, { leadId: "lead-1" });
    expect(db.exhibitorLead.findFirst.mock.calls[0]![0].where).toMatchObject({ id: "lead-1", attendeeAccountId: "acct-1" });
    expect(db.exhibitorLead.update.mock.calls[0]![0].data).toMatchObject({ sharedName: null, sharedEmail: null, sharedPhone: null, sharedChurch: null, followUpNote: null, withdrawnAt: expect.any(Date) });
    db.exhibitorLead.findFirst.mockResolvedValue(null);
    await expect(withdrawShare(account, { leadId: "someone-elses" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("exhibitor isolation", () => {
  const own = { isActive: true, contacts: { some: { email: "avery@example.org" } }, event: { modules: { some: { moduleKey: "exhibitor-leads" } } } };

  it("lists only exhibitors that name the verified email, and only live shares", async () => {
    db.exhibitor.findMany.mockResolvedValue([]);
    await listExhibitorLeads(account);
    const query = db.exhibitor.findMany.mock.calls[0]![0];
    expect(query.where).toEqual(own);
    expect(query.select.leads.where).toEqual({ withdrawnAt: null });
  });

  it("cannot update another exhibitor's lead: the write itself is scoped", async () => {
    db.exhibitorLead.updateMany.mockResolvedValue({ count: 0 });
    await expect(updateFollowUp(account, { leadId: "other-lead", status: "DONE", note: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.exhibitorLead.updateMany.mock.calls[0]![0].where).toEqual({ id: "other-lead", withdrawnAt: null, exhibitor: own });
  });

  it("refuses a download for an account on no exhibitor", async () => {
    db.exhibitor.findMany.mockResolvedValue([]);
    await expect(exportExhibitorLeads(account)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(audit).not.toHaveBeenCalled();
  });

  it("guards the CSV against spreadsheet formulas", () => {
    const csv = leadsCsv([{ exhibitor: "=1+1", event: "E", name: "+cmd", email: "a@example.org", phone: "", church: "@x", sharedOn: "Jun 1", status: "NEW", note: "-2" }]);
    for (const cell of ["\"'=1+1\"", "\"'+cmd\"", "\"'@x\"", "\"'-2\""]) expect(csv).toContain(cell);
  });
});
