import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Family reminders for the club calendar (#1999): off by default, never retroactive, once per item and date, only the
 * parents and guardians the club's message tool already reaches, never anonymized people, and re-checked at delivery.
 * An in-memory stand-in for the database; the clock is pinned (America/Chicago) and all data is synthetic.
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  clubs: [] as Row[],
  features: [] as Row[],
  settings: [] as Row[],
  items: [] as Row[],
  logs: [] as Row[],
  outbox: [] as Row[],
  audit: [] as Row[],
  delivered: [] as string[][],
  audiences: new Map<string, Array<{ email: string; name: string }>>(),
  audienceCalls: [] as Array<{ organizationId: string; audience: unknown; options: unknown }>,
  emailConfigured: true,
  nextId: 1,
}));

const hasFeature = (organizationId: unknown) => state.features.some((row) => row.organizationId === organizationId);

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logError: () => undefined }));
vi.mock("@/lib/prisma", () => {
  const client = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const before = { logs: [...state.logs], outbox: [...state.outbox], audit: [...state.audit] };
      try { return await run(client); } catch (error) { Object.assign(state, before); throw error; }
    },
    organization: { findFirst: async ({ where }: { where: { id: string } }) => state.clubs.find((club) => club.id === where.id && club.isActive === true) ?? null },
    clubOptionalFeature: { findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) => (hasFeature(where.organizationId_featureKey.organizationId) ? { id: "feature" } : null) },
    clubCalendarReminderSetting: {
      findMany: async ({ where }: { where: Row }) => {
        // Reminders on, the family switch on, an active conference club with the calendar feature on: exactly what is asked for.
        expect(where).toMatchObject({ enabled: true, includeFamilies: true });
        expect(where.organization).toMatchObject({ type: "CLUB", isActive: true, clubOptionalFeatures: { some: { featureKey: "club-calendar" } } });
        return state.settings.filter((row) => row.enabled === true && row.includeFamilies === true).flatMap((row) => {
          const club = state.clubs.find((candidate) => candidate.id === row.organizationId);
          return club && club.isActive === true && hasFeature(row.organizationId) ? [{ ...row, organization: { name: club.name } }] : [];
        });
      },
      findUnique: async ({ where }: { where: { organizationId: string } }) => state.settings.find((row) => row.organizationId === where.organizationId) ?? null,
    },
    clubCalendarItem: {
      findMany: async ({ where }: { where: { organizationId: { in: string[] }; date: { gte: string; lte: string } } }) =>
        state.items.filter((row) => where.organizationId.in.includes(row.organizationId as string) && (row.date as string) >= where.date.gte && (row.date as string) <= where.date.lte),
      findUnique: async ({ where }: { where: { id: string } }) => state.items.find((row) => row.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { id: string; organizationId: string } }) => state.items.find((row) => row.id === where.id && row.organizationId === where.organizationId) ?? null,
    },
    clubCalendarFamilyReminderLog: {
      findMany: async ({ where }: { where: { itemId: { in: string[] } } }) => state.logs.filter((row) => where.itemId.in.includes(row.itemId as string)),
      createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
        let count = 0;
        for (const row of data) {
          const duplicate = state.logs.some((log) => log.itemId === row.itemId && log.itemDate === row.itemDate);
          if (duplicate && !skipDuplicates) throw new Error("Unique constraint failed");
          if (!duplicate) { state.logs.push({ id: `log-${state.nextId++}`, ...row }); count += 1; }
        }
        return { count };
      },
    },
    messageOutbox: {
      findMany: async ({ where }: { where: { idempotencyKey: { in: string[] }; status?: { not: string } } }) => state.outbox.filter((row) => where.idempotencyKey.in.includes(row.idempotencyKey as string) && (!where.status || row.status !== where.status.not)).map((row) => ({ recipientEmail: row.recipientEmail })),
      create: async ({ data }: { data: Row }) => {
        if (state.outbox.some((row) => row.idempotencyKey === data.idempotencyKey)) throw new Error("Unique constraint failed on idempotencyKey");
        const row = { id: `message-${state.nextId++}`, ...data };
        state.outbox.push(row);
        return { id: row.id };
      },
    },
  };
  return { getPrisma: () => client };
});
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Row) => { state.audit.push(entry); } }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async (options: { messageIds: string[] }) => { state.delivered.push(options.messageIds); return { sentIds: options.messageIds, rescheduledIds: [] }; } }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => state.emailConfigured,
  getAccountEmailSender: () => ({ name: "Test Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Test Events" }) }));
vi.mock("@/modules/club-messages/audience", () => ({
  resolveClubMessageAudience: async (_client: unknown, organizationId: string, audience: unknown, _now: Date, options: unknown) => {
    state.audienceCalls.push({ organizationId, audience, options });
    return { recipients: state.audiences.get(organizationId) ?? [] };
  },
}));

import { CLUB_CALENDAR_FAMILY_OBSOLETE_NOTE, clubFamilyReminderCheck, sendDueClubFamilyReminders } from "@/modules/club-calendar/family-reminders";

const wed = new Date("2027-03-10T14:30:00.000Z"); // 8:30 a.m. CST on Wednesday 2027-03-10
const since = new Date("2027-01-04T15:00:00.000Z");
const parents = [{ email: "pat@example.test", name: "Pat Parent" }, { email: "sam@example.test", name: "Sam Guardian" }];

function seed(over: { setting?: Row; item?: Row; clubOver?: Row; feature?: boolean } = {}) {
  state.clubs.push({ id: "club-1", name: "Test Pathfinders", isActive: true, type: "CLUB", ...over.clubOver });
  if (over.feature !== false) state.features.push({ organizationId: "club-1", featureKey: "club-calendar" });
  state.settings.push({ organizationId: "club-1", enabled: true, daysBefore: 2, includeFamilies: true, familiesActiveSince: since, ...over.setting });
  state.items.push({ id: "item-1", organizationId: "club-1", kind: "MEETING", title: "Weekly meeting", date: "2027-03-12", startTime: "18:30", endTime: "20:00", location: "Fellowship hall", notes: "Private note", ...over.item });
  state.audiences.set("club-1", parents);
}

beforeEach(() => {
  for (const key of ["clubs", "features", "settings", "items", "logs", "outbox", "audit", "delivered", "audienceCalls"] as const) (state[key] as unknown[]).length = 0;
  state.audiences.clear();
  state.emailConfigured = true;
  state.nextId = 1;
});

describe("the family reminder sweep", () => {
  it("queues one email per parent or guardian when the item comes due, and says what it sent in counts only", async () => {
    seed();
    const result = await sendDueClubFamilyReminders({ now: wed });
    expect(result).toEqual({ clubs: 1, reminded: 1, noRecipient: 0, failed: 0, delivered: 2 });
    expect(state.outbox.map((row) => row.recipientEmail)).toEqual(["pat@example.test", "sam@example.test"]);
    const message = state.outbox[0]!;
    expect(message).toMatchObject({ templateKey: "CLUB_CALENDAR_REMINDER", eventId: null, status: "PENDING", metadata: { organizationId: "club-1", itemId: "item-1", itemDate: "2027-03-12", familyRecipient: true } });
    expect(message.subjectSnapshot).toBe("Test Pathfinders: Meeting on Friday, March 12, 2027: Weekly meeting");
    expect(message.bodyTextSnapshot).toContain("Time: 6:30 PM to 8:00 PM (Central time)");
    expect(String(message.bodyTextSnapshot)).not.toMatch(/Private note|https?:/);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ action: "CLUB_CALENDAR_FAMILY_REMINDER_SENT", metadata: { organizationId: "club-1", itemId: "item-1", recipients: 2 } });
    expect(JSON.stringify(state.audit)).not.toMatch(/@|Weekly meeting|Private note/);
  });

  it("asks for the message tool's parents only (no roster adults), honouring calendar opt-outs and leaving anonymized people out", async () => {
    seed();
    await sendDueClubFamilyReminders({ now: wed });
    expect(state.audienceCalls).toEqual([{
      organizationId: "club-1",
      audience: { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] },
      options: { calendar: true, excludeAnonymized: true },
    }]);
  });

  it("is off by default: nothing for a club with no family switch, with reminders off, or with the calendar off", async () => {
    seed({ setting: { includeFamilies: false } });
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ clubs: 0, reminded: 0 });
    state.settings.length = 0;
    state.settings.push({ organizationId: "club-1", enabled: false, daysBefore: 2, includeFamilies: true, familiesActiveSince: since });
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ clubs: 0, reminded: 0 });
    state.settings.length = 0;
    state.settings.push({ organizationId: "club-1", enabled: true, daysBefore: 2, includeFamilies: true, familiesActiveSince: since });
    state.features.length = 0;
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ clubs: 0, reminded: 0 });
    expect(state.outbox).toEqual([]);
    expect(state.audienceCalls).toEqual([]);
  });

  it("never sends without a recorded switch-on moment", async () => {
    seed({ setting: { familiesActiveSince: null } });
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ clubs: 0, reminded: 0 });
    expect(state.outbox).toEqual([]);
  });

  it("sends nothing retroactively: an item already due when the switch was turned on is skipped", async () => {
    // The item on Friday the 12th is due from 8 a.m. on Wednesday the 10th. Switched on at 10 a.m. Wednesday: too late for it.
    seed({ setting: { familiesActiveSince: new Date("2027-03-10T16:00:00.000Z") } });
    const result = await sendDueClubFamilyReminders({ now: wed });
    expect(result.reminded).toBe(0);
    expect(state.outbox).toEqual([]);
    expect(state.logs).toEqual([]);
    // Switched on the evening before, it goes.
    state.settings[0]!.familiesActiveSince = new Date("2027-03-09T23:00:00.000Z");
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
  });

  it("waits for 8 a.m. Central, and for the club's days-before window", async () => {
    seed();
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-10T13:59:00.000Z") })).reminded).toBe(0); // 7:59 a.m.
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-09T20:00:00.000Z") })).reminded).toBe(0); // three days before
    expect(state.outbox).toEqual([]);
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
  });

  it("reminds once per item and date: a second run, even a later one, queues nothing, and a moved item is a new claim", async () => {
    seed();
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(0);
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-11T15:00:00.000Z") })).reminded).toBe(0);
    expect(state.outbox).toHaveLength(2);
    state.items[0]!.date = "2027-03-13";
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-11T15:00:00.000Z") })).reminded).toBe(1);
    expect(state.outbox).toHaveLength(4);
    expect(new Set(state.outbox.map((row) => row.idempotencyKey)).size).toBe(4);
  });

  it("leaves an item with nobody to email unclaimed, so it can be sent once someone is on the roster", async () => {
    seed();
    state.audiences.set("club-1", []);
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ reminded: 0, noRecipient: 1 });
    expect(state.logs).toEqual([]);
    state.audiences.set("club-1", parents);
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
  });

  it("leaves out an address already queued for the leaders' reminder for that item, so nobody gets two", async () => {
    seed();
    state.outbox.push({ id: "leader-1", recipientEmail: "pat@example.test", idempotencyKey: "club-calendar-reminder:item-1:2027-03-12:pat@example.test" });
    const result = await sendDueClubFamilyReminders({ now: wed });
    expect(result.reminded).toBe(1);
    expect(state.outbox.filter((row) => row.templateKey).map((row) => row.recipientEmail)).toEqual(["sam@example.test"]);
    expect(state.logs[0]).toMatchObject({ recipients: 1 });
    // A leader's reminder for a different item does not count.
    state.outbox.length = 0; state.logs.length = 0;
    state.outbox.push({ id: "leader-2", recipientEmail: "pat@example.test", idempotencyKey: "club-calendar-reminder:other-item:2027-03-12:pat@example.test" });
    await sendDueClubFamilyReminders({ now: wed });
    expect(state.outbox.filter((row) => row.templateKey)).toHaveLength(2);
  });

  it("still emails a family address whose leader reminder was cancelled unsent", async () => {
    seed();
    state.outbox.push({ id: "leader-1", recipientEmail: "pat@example.test", status: "CANCELLED", idempotencyKey: "club-calendar-reminder:item-1:2027-03-12:pat@example.test" });
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
    expect(state.outbox.filter((row) => row.templateKey).map((row) => row.recipientEmail).sort()).toEqual(["pat@example.test", "sam@example.test"]);
  });

  it("leaves an item unclaimed when every family address already had the leaders' reminder", async () => {
    seed();
    for (const person of parents) state.outbox.push({ id: `l-${person.email}`, recipientEmail: person.email, idempotencyKey: `club-calendar-reminder:item-1:2027-03-12:${person.email}` });
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(0);
    expect(state.logs).toEqual([]);
  });

  it("does not burst when 'days before' was raised: an item whose new time had passed keeps its earlier time, later items use the new days", async () => {
    // Raised from 2 to 5 at 10 a.m. Wednesday the 10th (families live since January).
    seed({ setting: { daysBefore: 5, familiesPreviousDays: 2, familiesDaysChangedAt: new Date("2027-03-10T16:00:00.000Z") } });
    state.items.push(
      { id: "item-2", organizationId: "club-1", kind: "OUTING", title: "Hike", date: "2027-03-15", startTime: null, endTime: null, location: null, notes: null },
      { id: "item-3", organizationId: "club-1", kind: "OUTING", title: "Camp", date: "2027-03-20", startTime: null, endTime: null, location: null, notes: null },
    );
    const sentFor = () => [...new Set(state.outbox.map((row) => (row.metadata as { itemId: string }).itemId))].sort();
    // The 10th, 11 a.m.: the 12th keeps its old lead (due today, not lost); the 15th would be due now under 5 days, but that time had
    // already passed when it was raised, so it keeps 2 days (due the 13th) rather than bursting; the 20th is due on the 15th.
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-10T17:00:00.000Z") })).reminded).toBe(1);
    expect(sentFor()).toEqual(["item-1"]);
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-12T15:00:00.000Z") })).reminded).toBe(0);
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-13T15:00:00.000Z") })).reminded).toBe(1);
    expect(sentFor()).toEqual(["item-1", "item-2"]);
    expect((await sendDueClubFamilyReminders({ now: new Date("2027-03-15T15:00:00.000Z") })).reminded).toBe(1);
    expect(sentFor()).toEqual(["item-1", "item-2", "item-3"]);
  });

  it("does nothing when email is not configured", async () => {
    seed();
    state.emailConfigured = false;
    expect(await sendDueClubFamilyReminders({ now: wed })).toMatchObject({ clubs: 0, reminded: 0 });
  });

  it("rolls the claim back when an email cannot be queued, so the next sweep retries", async () => {
    seed();
    state.audiences.set("club-1", [parents[0]!, parents[0]!]); // the same address twice would be a duplicate outbox key
    const result = await sendDueClubFamilyReminders({ now: wed });
    expect(result).toMatchObject({ reminded: 0, failed: 1 });
    expect(state.logs).toEqual([]);
    expect(state.outbox).toEqual([]);
    state.audiences.set("club-1", parents);
    expect((await sendDueClubFamilyReminders({ now: wed })).reminded).toBe(1);
  });
});

describe("the re-check at delivery", () => {
  const message = (over: Row = {}) => ({ recipientEmail: "Pat@Example.test", metadata: { organizationId: "club-1", itemId: "item-1", itemDate: "2027-03-12", familyRecipient: true, ...over } });

  beforeEach(() => { seed(); });

  const run = (msg = message(), now = wed) => {
    // The stand-in client the mock module returns is the default one.
    return import("@/lib/prisma").then(({ getPrisma }) => clubFamilyReminderCheck(msg, now, getPrisma() as never));
  };

  it("lets a reminder through while everything still holds, whatever the address's case", async () => {
    expect(await run()).toBeNull();
  });

  it.each([
    ["the family switch was turned off", () => { state.settings[0]!.includeFamilies = false; }],
    ["reminders were turned off", () => { state.settings[0]!.enabled = false; }],
    ["the calendar was switched off", () => { state.features.length = 0; }],
    ["the item was deleted", () => { state.items.length = 0; }],
    ["the item moved to another date", () => { state.items[0]!.date = "2027-03-19"; }],
    ["the club closed", () => { state.clubs[0]!.isActive = false; }],
    ["the address is no longer a parent or guardian (left, opted out, suppressed or anonymized)", () => { state.audiences.set("club-1", [{ email: "sam@example.test", name: "Sam" }]); }],
  ])("cancels it when %s", async (_name, change) => {
    change();
    expect(await run()).toEqual({ kind: "OBSOLETE", note: CLUB_CALENDAR_FAMILY_OBSOLETE_NOTE });
  });

  it("cancels one that has passed, or whose stamped ids are missing", async () => {
    expect(await run(message(), new Date("2027-03-13T15:00:00.000Z"))).toMatchObject({ kind: "OBSOLETE" });
    expect(await run(message({ itemId: undefined }))).toMatchObject({ kind: "OBSOLETE" });
  });

  it("re-reads the audience with the same opt-out and anonymized rules as the sweep", async () => {
    await run();
    expect(state.audienceCalls.at(-1)).toMatchObject({ options: { calendar: true, excludeAnonymized: true } });
  });
});
