import { describe, expect, it, vi } from "vitest";
import { checkInRequestSchema, queueItemForCheckIn, savedCheckInBody } from "@/modules/checkin/domain";

/** A check-in saved on a device, sent after the same person's arrival was undone. Synthetic data only. */

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/background-checks/repository", () => ({ checkInBlocksForAttendees: async () => new Map() }));

import { checkInAttendee } from "@/modules/checkin/repository";

const key = "11111111-1111-4111-8111-111111111111";
const undoneAt = new Date("2026-06-02T15:00:00.000Z");

function database({ replay = null as unknown, active = false } = {}) {
  const create = vi.fn(async () => ({ id: "check-2", undoneAt: null, checkedInAt: new Date() }));
  const tx = {
    checkIn: {
      findUnique: vi.fn(async () => replay),
      findFirst: vi.fn(async (args: { where: { undoneAt: { gt: Date } } }) => (undoneAt > args.where.undoneAt.gt ? { id: "check-1" } : null)),
      create,
    },
    registrationAttendee: {
      findFirst: vi.fn(async () => ({
        registration: { status: "CONFIRMED" },
        countsForEvent: true,
        checkIns: active ? [{ id: "check-3", checkedInAt: undoneAt, undoneAt: null }] : [],
      })),
    },
    auditLog: { create: vi.fn(async () => ({})), findFirst: vi.fn(async () => null) },
  };
  mocks.getPrisma.mockReturnValue({ $transaction: (run: (client: typeof tx) => unknown) => run(tx) });
  return { create };
}

const minutes = (count: number) => new Date(undoneAt.getTime() + count * 60_000);

describe("sending a saved check-in", () => {
  it("is refused when the arrival was undone after it was made, and creates nothing", async () => {
    const db = database();
    await expect(checkInAttendee("event-1", "att-1", "user-1", key, { madeAt: minutes(-5) }))
      .rejects.toMatchObject({ code: "CHECK_IN_UNDONE_SINCE" });
    expect(db.create).not.toHaveBeenCalled();
  });

  it("goes through when the undo came first, or when no time is sent", async () => {
    for (const options of [{ madeAt: minutes(5) }, {}]) {
      const db = database();
      await expect(checkInAttendee("event-1", "att-1", "user-1", key, options)).resolves.toMatchObject({ disposition: "CREATED" });
      expect(db.create).toHaveBeenCalledTimes(1);
    }
  });

  it("still answers a replayed key and an arrival already recorded", async () => {
    database({ replay: { registrationAttendeeId: "att-1", undoneAt: null, checkedInAt: undoneAt } });
    await expect(checkInAttendee("event-1", "att-1", "user-1", key, { madeAt: minutes(-5) })).resolves.toMatchObject({ disposition: "IDEMPOTENT_REPLAY" });
    database({ active: true });
    await expect(checkInAttendee("event-1", "att-1", "user-1", key, { madeAt: minutes(-5) })).resolves.toMatchObject({ disposition: "ALREADY_CHECKED_IN" });
  });
});

describe("the saved check-in request", () => {
  const item = queueItemForCheckIn("att-1", key, new Date("2026-06-02T14:00:00.000Z"));

  it("carries an age on a later send only, never a negative one", () => {
    const now = Date.parse("2026-06-02T14:10:00.000Z");
    expect(savedCheckInBody(item, true, now)).toEqual({ idempotencyKey: key });
    expect(savedCheckInBody(item, false, now)).toEqual({ idempotencyKey: key, savedAgoMs: 600_000 });
    expect(savedCheckInBody(item, false, Date.parse("2026-06-02T13:00:00.000Z"))).toEqual({ idempotencyKey: key, savedAgoMs: 0 });
  });

  it("accepts a body with or without the age", () => {
    expect(checkInRequestSchema.safeParse({ idempotencyKey: key }).success).toBe(true);
    expect(checkInRequestSchema.safeParse({ idempotencyKey: key, savedAgoMs: 1_000 }).success).toBe(true);
    expect(checkInRequestSchema.safeParse({ idempotencyKey: key, savedAgoMs: -1 }).success).toBe(false);
  });
});
