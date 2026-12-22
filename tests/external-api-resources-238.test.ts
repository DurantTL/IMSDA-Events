/** #238: the outside API's reads and check-ins. Synthetic data only. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  blocks: vi.fn(),
  sections: vi.fn(),
  healthOn: false,
  healthRecord: vi.fn(),
  buckets: new Map<string, number>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));
// The real after-check-in hook and copy rules run; only the feature switch and the encryption key are stood in for.
vi.mock("@/modules/health-records/flag", () => ({ healthRecordsEnabled: () => mocks.healthOn }));
vi.mock("@/lib/secret-box", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/secret-box")>()),
  isDataEncryptionAvailable: () => true,
}));
vi.mock("@/modules/background-checks/repository", () => ({ checkInBlocksForAttendees: mocks.blocks }));
vi.mock("@/modules/events/content-repository", () => ({ listPublishedEventContentSections: mocks.sections }));
vi.mock("@/modules/rate-limit/repository", () => ({
  enforceRateLimitRules: vi.fn(async (rules: Array<{ policy: string; subjectHash: string; limit: number }>) => {
    const decisions = rules.map((rule) => {
      const key = `${rule.policy}:${rule.subjectHash}`;
      const count = (mocks.buckets.get(key) ?? 0) + 1;
      mocks.buckets.set(key, count);
      return { ...rule, count, allowed: count <= rule.limit, remaining: Math.max(rule.limit - count, 0), windowSeconds: 60, resetAfterSeconds: 30 };
    });
    return { allowed: decisions.every((entry) => entry.allowed), decisions };
  }),
}));

import { createApiKeySecret } from "@/modules/external-api/secret";
import { externalApiKeyBudget } from "@/modules/rate-limit/service";
import { GET as getEvent } from "@/app/api/v1/events/[eventId]/route";
import { GET as getRegistrations } from "@/app/api/v1/events/[eventId]/registrations/route";
import { GET as getCheckIns, POST as postCheckIn } from "@/app/api/v1/events/[eventId]/check-ins/route";

type CheckInRow = { id: string; eventId: string; registrationAttendeeId: string; idempotencyKey: string; checkedInAt: Date; undoneAt: Date | null };

const secret = createApiKeySecret();
const all = ["events:read", "registrations:read", "checkins:read", "checkins:write"];
const forbidden = { email: "private@example.test", phone: "515-555-0100", dateOfBirth: "2015-01-01", age: 11, allergies: "PEANUT", church: "Synthetic Church", guardian: "Synthetic Guardian" };
const person = (firstName: string, lastName: string) => ({ firstName, lastName, anonymizedAt: null, ...forbidden });

let key: { capabilities: string[]; expiresAt: Date; revokedAt: Date | null };
let event: Record<string, unknown> & { archivedAt: Date | null };
let attendees: Array<{ id: string; eventId: string; regId: string; countsForEvent: boolean; first: string }>;
let registrations: Array<{ id: string; eventId: string; status: string; owed: number; club?: boolean }>;
let checkIns: CheckInRow[];
let audit: Array<Record<string, unknown>>;

function attendeeRow(entry: (typeof attendees)[number]) {
  const registration = registrations.find((row) => row.id === entry.regId)!;
  const mine = checkIns.filter((row) => row.registrationAttendeeId === entry.id).sort((a, b) => b.checkedInAt.getTime() - a.checkedInAt.getTime());
  return {
    id: entry.id,
    attendeeType: "YOUTH",
    countsForEvent: entry.countsForEvent,
    profileSnapshot: { firstName: entry.first, lastName: "Example", ...forbidden },
    formResponses: forbidden,
    person: person("Other", "Name"),
    checkIns: mine,
    registration: { status: registration.status, clubRegistration: registration.club ? { id: "club_reg" } : null, totalAmount: registration.owed, event: { billingMode: "ATTENDEE_PAY" }, payments: [] },
  };
}

function client() {
  const self = {
    apiKey: {
      findUnique: vi.fn(async ({ where }: { where: { prefix: string } }) => where.prefix === secret.prefix
        ? { id: "key_1", prefix: secret.prefix, partnerName: "Synthetic Partner", secretHash: secret.secretHash, events: [{ eventId: "evt_1" }], ...key }
        : null),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    event: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === "evt_1" ? event : null)) },
    registration: {
      findMany: vi.fn(async ({ where, take }: { where: { eventId: string; status: { in: string[] }; id?: { gt: string } }; take: number }) => registrations
        .filter((row) => row.eventId === where.eventId && where.status.in.includes(row.status) && (!where.id || row.id > where.id.gt))
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, take)
        .map((row) => ({
          ...row,
          ...forbidden,
          confirmationCode: "CODE-SECRET",
          totalAmount: 99,
          createdAt: new Date("2027-04-01T00:00:00Z"),
          updatedAt: new Date("2027-04-02T00:00:00Z"),
          contactSnapshot: { firstName: "Pat", lastName: "Example", ...forbidden },
          accountHolderPerson: person("Other", "Holder"),
          attendees: attendees.filter((entry) => entry.regId === row.id && entry.countsForEvent).map(attendeeRow),
        }))),
    },
    registrationAttendee: {
      findFirst: vi.fn(async ({ where, include }: {
        where: { id?: string; personId?: string; eventId: string; registration?: { status?: { in: string[] }; clubRegistration?: unknown } };
        include?: unknown;
      }) => {
        // The health copy's own read: this person, on a club registration in one of the statuses it asks for.
        if (where.personId) {
          const person = attendees.find((entry) => `person_${entry.id}` === where.personId && entry.eventId === where.eventId);
          const registration = registrations.find((row) => row.id === person?.regId);
          if (!registration?.club || !where.registration?.status?.in.includes(registration.status)) return null;
          return { registration: { clubRegistration: { organizationId: "org_club" } }, event };
        }
        const found = attendees.find((entry) => entry.id === where.id && entry.eventId === where.eventId);
        return found && registrations.find((row) => row.id === found.regId)!.status !== "DRAFT"
          // The check-in's own read asks only for check-ins that are not undone.
          ? { ...attendeeRow(found), personId: `person_${found.id}`, ...(include ? { checkIns: attendeeRow(found).checkIns.filter((row) => !row.undoneAt) } : {}) }
          : null;
      }),
      findMany: vi.fn(async ({ where, take }: { where: { eventId: string; id?: { gt: string } }; take: number }) => attendees
        .filter((entry) => entry.eventId === where.eventId && (!where.id || entry.id > where.id.gt) && checkIns.some((row) => row.registrationAttendeeId === entry.id))
        .slice(0, take)
        .map(attendeeRow)),
    },
    checkIn: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: Omit<CheckInRow, "id" | "checkedInAt" | "undoneAt"> }) => {
        const row = { id: `ci_${checkIns.length + 1}`, checkedInAt: new Date("2027-06-04T21:00:00Z"), undoneAt: null, ...data };
        checkIns.push(row);
        return row;
      }),
    },
    healthRecordSnapshot: { findUnique: vi.fn(async () => null) },
    healthRecord: { findFirst: mocks.healthRecord },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { audit.push(data); }),
      findFirst: vi.fn(async () => null),
    },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown): Promise<unknown> => work(self)),
  };
  return self;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.buckets.clear();
  mocks.healthOn = false;
  mocks.healthRecord.mockResolvedValue(null);
  mocks.blocks.mockResolvedValue(new Map());
  mocks.sections.mockResolvedValue([{
    kind: "SCHEDULE", placement: "PUBLIC_PAGE", title: "Schedule",
    data: { rows: [{ day: "Friday", time: "7:00 PM", title: "Welcome", location: "", description: "" }] },
  }, { kind: "CONTACT", placement: "PUBLIC_PAGE", title: "Contact", data: forbidden }]);
  key = { capabilities: all, expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null };
  event = {
    id: "evt_1", slug: "synthetic", name: "Synthetic Retreat", timezone: "America/Chicago", location: "Camp", isPublished: true,
    startsAt: new Date("2027-06-04T20:00:00Z"), endsAt: new Date("2027-06-06T17:00:00Z"), archivedAt: null,
    capacity: 10, supportContact: "private@example.test",
  };
  registrations = [
    { id: "reg_1", eventId: "evt_1", status: "CONFIRMED", owed: 0 },
    { id: "reg_2", eventId: "evt_1", status: "CONFIRMED", owed: 25 },
    { id: "reg_3", eventId: "evt_1", status: "CANCELLED", owed: 0 },
    { id: "reg_4", eventId: "evt_1", status: "DRAFT", owed: 0 },
    { id: "reg_9", eventId: "evt_2", status: "CONFIRMED", owed: 0 },
  ];
  attendees = registrations.map((row) => ({ id: row.id.replace("reg", "att"), eventId: row.eventId, regId: row.id, countsForEvent: true, first: "Sam" }));
  checkIns = [];
  audit = [];
  const db = client();
  mocks.getPrisma.mockReturnValue(db);
});

const base = "https://events.imsda.test/api/v1/events";
const context = (eventId = "evt_1") => ({ params: Promise.resolve({ eventId }) });
const get = (path: string, token: string | null = secret.key) => new Request(`${base}/${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const send = (body: unknown) => new Request(`${base}/evt_1/check-ins`, {
  method: "POST",
  headers: { authorization: `Bearer ${secret.key}`, "content-type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const code = async (response: Response) => (await response.json()).error.code;
const calls = () => [
  getEvent(get("evt_1"), context()),
  getRegistrations(get("evt_1/registrations"), context()),
  getCheckIns(get("evt_1/check-ins"), context()),
  postCheckIn(send({ attendeeId: "att_1" }), context()),
];

describe("keys on every route", () => {
  it.each([
    ["revoked", () => { key.revokedAt = new Date(); }],
    ["expired", () => { key.expiresAt = new Date(Date.now() - 1); }],
  ])("refuses a %s key with one error shape", async (_label, break_) => {
    break_();
    for (const response of await Promise.all(calls())) {
      expect(response.status).toBe(401);
      const body = await response.json();
      expect(Object.keys(body.error)).toEqual(["code", "message", "requestId"]);
      expect(body.error.requestId).toBe(response.headers.get("x-correlation-id"));
    }
    expect(checkIns).toHaveLength(0);
  });

  it("refuses a missing capability and another event, real or not", async () => {
    key.capabilities = [];
    for (const response of await Promise.all(calls())) expect(response.status).toBe(403);
    key.capabilities = all;
    for (const other of ["evt_2", "evt_nope"]) {
      expect((await getRegistrations(get(`${other}/registrations`), context(other))).status).toBe(403);
    }
    expect(checkIns).toHaveLength(0);
  });

  it("limits requests per key and says so in headers", async () => {
    const first = await getEvent(get("evt_1"), context());
    expect(first.headers.get("X-RateLimit-Limit")).toBe(String(externalApiKeyBudget.limit));
    expect(first.headers.get("X-RateLimit-Remaining")).toBe(String(externalApiKeyBudget.limit - 1));
    for (let count = 1; count < externalApiKeyBudget.limit; count += 1) await getEvent(get("evt_1"), context());
    const refused = await getEvent(get("evt_1"), context());
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("30");
    expect(audit.filter((entry) => entry.action === "API_READ")).toHaveLength(1);
  });
});

describe("what is sent", () => {
  it("sends only the listed event fields and schedule blocks", async () => {
    const { data } = await (await getEvent(get("evt_1"), context())).json();
    expect(Object.keys(data)).toEqual(["id", "slug", "name", "startsAt", "endsAt", "timezone", "location", "published", "schedule"]);
    expect(data.schedule).toEqual([{ heading: "Schedule", rows: [{ day: "Friday", time: "7:00 PM", title: "Welcome", location: "", description: "" }] }]);
    event.isPublished = false;
    expect((await (await getEvent(get("evt_1"), context())).json()).data.schedule).toEqual([]);
  });

  it("sends only the listed sign-up fields, never drafts or another event's", async () => {
    const response = await getRegistrations(get("evt_1/registrations"), context());
    const text = await response.text();
    for (const value of [...Object.values(forbidden).map(String).filter((entry) => entry.length > 2), "CODE-SECRET", "99"]) expect(text).not.toContain(value);
    const { data } = JSON.parse(text);
    expect(data.map((row: { id: string }) => row.id)).toEqual(["reg_1", "reg_2", "reg_3"]);
    expect(Object.keys(data[0])).toEqual(["id", "status", "createdAt", "updatedAt", "registrantName", "attendees"]);
    expect(data[0].registrantName).toEqual({ firstName: "Pat", lastName: "Example" });
    expect(data[0].attendees).toEqual([{ id: "att_1", firstName: "Sam", lastName: "Example", attendeeType: "YOUTH", status: "CONFIRMED" }]);
  });

  it("pages with a cursor and refuses bad or oversized queries", async () => {
    const one = await (await getRegistrations(get("evt_1/registrations?limit=2"), context())).json();
    expect(one.data).toHaveLength(2);
    const two = await (await getRegistrations(get(`evt_1/registrations?limit=2&cursor=${one.nextCursor}`), context())).json();
    expect(two.data.map((row: { id: string }) => row.id)).toEqual(["reg_3"]);
    expect(two.nextCursor).toBeNull();
    for (const query of ["limit=0", "limit=101", "limit=x", "cursor=%21%21", "include=email"]) {
      expect((await getRegistrations(get(`evt_1/registrations?${query}`), context())).status, query).toBe(400);
    }
  });
});

describe("check-ins", () => {
  it("records one, repeats without a second record, and names the key as the actor", async () => {
    const first = await postCheckIn(send({ attendeeId: "att_1" }), context());
    expect(first.status).toBe(201);
    const again = await postCheckIn(send({ attendeeId: "att_1" }), context());
    expect(again.status).toBe(200);
    expect((await again.json()).data.alreadyCheckedIn).toBe(true);
    expect(checkIns).toHaveLength(1);
    const entry = audit.filter((row) => row.action === "ATTENDEE_CHECKED_IN");
    expect(entry).toHaveLength(1);
    expect(entry[0]).toMatchObject({ actorUserId: null, metadata: { channel: "API", apiKey: { id: "key_1", prefix: secret.prefix } } });
    const { data } = await (await getCheckIns(get("evt_1/check-ins"), context())).json();
    expect(data).toEqual([{ attendeeId: "att_1", state: "CHECKED_IN", checkedInAt: "2027-06-04T21:00:00.000Z" }]);
  });

  it("answers another event's attendee exactly like a missing one", async () => {
    const answers = [];
    for (const attendeeId of ["att_9", "att_nope", "att_4"]) {
      const response = await postCheckIn(send({ attendeeId }), context());
      const { error } = await response.json();
      answers.push([response.status, error.code, error.message]);
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]![0]).toBe(404);
  });

  it("refuses with one generic answer wherever the desk would stop or warn", async () => {
    const messages = new Set<string>();
    const refused = async (attendeeId: string) => {
      const response = await postCheckIn(send({ attendeeId }), context());
      expect(response.status).toBe(409);
      const { error } = await response.json();
      expect(error.code).toBe("CHECK_IN_NEEDS_DESK");
      messages.add(error.message);
    };
    await refused("att_2"); // money owed
    await refused("att_3"); // cancelled
    mocks.blocks.mockResolvedValue(new Map([["att_1", "MISSING"]]));
    await refused("att_1"); // screening hold
    mocks.blocks.mockResolvedValue(new Map());
    attendees[0]!.countsForEvent = false;
    await refused("att_1"); // counted elsewhere
    attendees[0]!.countsForEvent = true;
    expect(checkIns).toHaveLength(0);
    checkIns.push({ id: "old", eventId: "evt_1", registrationAttendeeId: "att_1", idempotencyKey: "k", checkedInAt: new Date(), undoneAt: new Date() });
    await refused("att_1"); // staff undid it
    expect(checkIns).toHaveLength(1);
    expect(messages.size).toBe(1);
  });

  it("treats a club member as the desk does, and the desk's after-check-in step covers them", async () => {
    mocks.healthOn = true;
    registrations[0]!.club = true;
    registrations[1]!.club = true;
    expect((await postCheckIn(send({ attendeeId: "att_2" }), context())).status).toBe(409); // still owes money
    expect(mocks.healthRecord).not.toHaveBeenCalled();
    const response = await postCheckIn(send({ attendeeId: "att_1" }), context());
    expect(response.status).toBe(201);
    // Reaching the record lookup means the real rules found this person eligible for a copy.
    expect(mocks.healthRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { organizationId: "org_club", rosterMember: { personId: "person_att_1" } },
    }));
    expect(Object.keys((await response.json()).data).sort()).toEqual(["alreadyCheckedIn", "attendeeId", "checkedInAt", "state"]);
  });

  it("answers a bad key with the usual envelope when the failed-key limit cannot be read", async () => {
    const { enforceRateLimitRules } = await import("@/modules/rate-limit/repository");
    const normal = vi.mocked(enforceRateLimitRules).getMockImplementation()!;
    vi.mocked(enforceRateLimitRules).mockImplementation(async (rules, ...rest) => {
      if (rules.some((rule) => rule.policy === "external-api.failed-auth.client")) throw new Error("synthetic outage");
      return normal(rules, ...rest);
    });
    try {
      const response = await getEvent(get("evt_1", createApiKeySecret().key), context());
      expect(response.status).toBe(503);
      expect(await code(response)).toBe("API_UNAVAILABLE");
    } finally {
      vi.mocked(enforceRateLimitRules).mockImplementation(normal);
    }
  });

  it("checks its own rules inside the check-in's transaction", async () => {
    const db = client();
    mocks.getPrisma.mockReturnValue(db);
    db.$transaction.mockImplementationOnce(async (work) => {
      // Money becomes owed after the first read and before the record is written.
      registrations[0]!.owed = 10;
      return work(db);
    });
    expect(await code(await postCheckIn(send({ attendeeId: "att_1" }), context()))).toBe("CHECK_IN_NEEDS_DESK");
    expect(checkIns).toHaveLength(0);
  });

  it("refuses an id that is not shaped like one", async () => {
    for (const attendeeId of ["att 1", "../att_1", "a".repeat(101)]) {
      expect((await postCheckIn(send({ attendeeId }), context())).status, attendeeId).toBe(400);
    }
  });

  it("records what a refused key tried, and slows one address after many bad keys", async () => {
    const bad = () => getEvent(get("x".repeat(200), createApiKeySecret().key), context("x".repeat(200)));
    for (let count = 0; count < 30; count += 1) expect((await bad()).status).toBe(401);
    const slowed = await bad();
    expect(slowed.status).toBe(429);
    expect(slowed.headers.get("Retry-After")).toBe("30");
    expect((await getEvent(get("evt_1"), context())).status).toBe(200);
    expect(audit.find((entry) => entry.action === "API_AUTH_FAILED")?.metadata).toMatchObject({
      requiredCapability: "events:read",
      attemptedEventId: "x".repeat(64),
    });
  });

  it("refuses an archived event and a body with anything extra", async () => {
    event.archivedAt = new Date();
    expect(await code(await postCheckIn(send({ attendeeId: "att_1" }), context()))).toBe("EVENT_ARCHIVED");
    event.archivedAt = null;
    for (const body of [{ attendeeId: "att_1", sterlingOverrideReason: "please" }, {}, "nope", { attendeeId: "a".repeat(2000) }]) {
      expect((await postCheckIn(send(body), context())).status).toBe(400);
    }
    expect(checkIns).toHaveLength(0);
  });
});
