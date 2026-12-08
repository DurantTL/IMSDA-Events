import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1683: event recognitions feed a club's order list as needs. Synthetic data only. */

type Mark = { eventId: string; tagId: string; tagName: string; orderItemId: string | null; tagActive: boolean; clubId: string; personId: string; registered: boolean; removed: boolean; toolOff?: boolean };

const state = vi.hoisted(() => ({
  marks: [] as Mark[],
  roster: [] as Array<{ organizationId: string; personId: string }>,
  pending: [] as Array<{ organizationId: string; sourceId: string }>,
  syncCalls: [] as unknown[][],
  reconcileCalls: [] as unknown[][],
  markWhere: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  // No clubOrderListLine model on purpose: the sync must never read or write a director's edited quantity.
  getPrisma: () => ({
    attendeeTagAssignment: {
      findMany: async (args: { where: Record<string, unknown> & { attendee: { registration: { clubRegistration: { is: { organizationId: string } } } } } }) => {
        state.markWhere.push(args.where);
        const organizationId = args.where.attendee.registration.clubRegistration.is.organizationId;
        return state.marks
          .filter((mark) => mark.clubId === organizationId && !mark.removed && mark.registered && mark.tagActive && !mark.toolOff && mark.orderItemId !== null)
          .map((mark) => ({ eventId: mark.eventId, tagId: mark.tagId, tag: { name: mark.tagName, orderItemId: mark.orderItemId }, attendee: { personId: mark.personId, event: { startsAt: new Date("2027-03-06T15:00:00Z") } } }));
      },
    },
    clubRosterMember: {
      findMany: async (args: { where: { organizationId: string; personId: { in: string[] } } }) =>
        state.roster.filter((member) => member.organizationId === args.where.organizationId && args.where.personId.in.includes(member.personId)).map((member) => ({ personId: member.personId })),
    },
    clubOrderNeed: {
      findMany: async (args: { where: { organizationId: string; sourceType: string; status: string } }) => {
        expect(args.where.sourceType).toBe("RECOGNITION");
        expect(args.where.status).toBe("NEEDED");
        return state.pending.filter((need) => need.organizationId === args.where.organizationId).map((need) => ({ sourceId: need.sourceId }));
      },
    },
  }),
}));
vi.mock("@/modules/club-orders/repository", () => ({
  syncOrderNeeds: async (...args: unknown[]) => { state.syncCalls.push(args); return { count: (args[2] as unknown[]).length }; },
  reconcileNeededNeeds: async (...args: unknown[]) => { state.reconcileCalls.push(args); return { relinked: 0, withdrawn: (args[3] as unknown[]).length }; },
}));

import { recognitionNeedCandidates, syncRecognitionOrderNeeds } from "@/modules/recognitions/order-source";
import { recognitionNeedSourceId } from "@/modules/recognitions/domain";

const NOW = new Date("2027-03-07T12:00:00Z");
let seq = 0;
const mark = (overrides: Partial<Mark>): Mark => ({ eventId: "event-1", tagId: "verses", tagName: "Memory verses", orderItemId: "item-pin", tagActive: true, clubId: "club-a", personId: `person-${++seq}`, registered: true, removed: false, ...overrides });
const member = (organizationId: string, personId: string) => ({ organizationId, personId });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.marks = []; state.roster = []; state.pending = []; state.syncCalls = []; state.reconcileCalls = []; state.markWhere = [];
  seq = 0;
});

describe("recognition order source", () => {
  it("suggests one need per club member who earned it, counted per club", async () => {
    const a = [mark({ personId: "a1" }), mark({ personId: "a2" }), mark({ personId: "a3" })];
    const b = [mark({ personId: "b1", clubId: "club-b" })];
    state.marks = [...a, ...b];
    state.roster = [...a, ...b].map((row) => member(row.clubId, row.personId));
    const forA = await recognitionNeedCandidates("club-a", NOW);
    const forB = await recognitionNeedCandidates("club-b", NOW);
    expect(forA).toHaveLength(3);
    expect(forB).toHaveLength(1);
    expect(forA.every((candidate) => candidate.itemId === "item-pin" && candidate.sourceLabel === "Memory verses")).toBe(true);
    expect(new Set(forA.map((candidate) => candidate.sourceId)).size).toBe(3);
    expect(forA[0]?.sourceId).toBe(recognitionNeedSourceId("event-1", "verses", "a1"));
    expect(forA[0]?.sourceDate).toBe("2027-03-06");
  });

  it("makes no need for a recognition with no item mapped, or one switched off", async () => {
    state.marks = [mark({ personId: "p1", orderItemId: null }), mark({ personId: "p2", tagActive: false })];
    state.roster = [member("club-a", "p1"), member("club-a", "p2")];
    expect(await recognitionNeedCandidates("club-a", NOW)).toEqual([]);
    const result = await syncRecognitionOrderNeeds("club-a", NOW);
    expect(result.count).toBe(0);
  });

  it("makes no need, and withdraws the pending ones, when the event's Recognitions tool is switched off (B28)", async () => {
    state.marks = [mark({ personId: "p1", toolOff: true })];
    state.roster = [member("club-a", "p1")];
    state.pending = [{ organizationId: "club-a", sourceId: recognitionNeedSourceId("event-1", "verses", "p1") }];
    expect(await recognitionNeedCandidates("club-a", NOW)).toEqual([]);
    await syncRecognitionOrderNeeds("club-a", NOW);
    expect(state.reconcileCalls[0]?.[3]).toEqual([recognitionNeedSourceId("event-1", "verses", "p1")]);
    const where = state.markWhere[0] as { tag: { event: unknown } };
    expect(where.tag.event).toEqual({ modules: { some: { moduleKey: "recognitions" } } });
  });

  it("asks only for active marks of submitted or confirmed registrations, for a mapped active AdventSource item", async () => {
    state.marks = [mark({ personId: "p1" })];
    state.roster = [member("club-a", "p1")];
    await recognitionNeedCandidates("club-a", NOW);
    const where = state.markWhere[0] as { removedAt: null; tag: { orderItemId: unknown; isActive: boolean; orderItem: { is: { isActive: boolean; supplier: string } } }; attendee: { registration: { status: { in: string[] } } } };
    expect(where.removedAt).toBeNull();
    expect(where.tag.isActive).toBe(true);
    expect(where.tag.orderItemId).toEqual({ not: null });
    expect(where.tag.orderItem.is).toEqual({ isActive: true, supplier: "ADVENTSOURCE" });
    expect(where.attendee.registration.status.in).toEqual(["SUBMITTED", "CONFIRMED"]);
  });

  it("leaves out a person who is not an active member of the club", async () => {
    state.marks = [mark({ personId: "member" }), mark({ personId: "visitor" })];
    state.roster = [member("club-a", "member")];
    expect((await recognitionNeedCandidates("club-a", NOW)).map((candidate) => candidate.personId)).toEqual(["member"]);
  });

  it("counts a person once per recognition however many marks exist", async () => {
    state.marks = [mark({ personId: "p1" }), mark({ personId: "p1" })];
    state.roster = [member("club-a", "p1")];
    expect(await recognitionNeedCandidates("club-a", NOW)).toHaveLength(1);
  });

  it("withdraws a not-yet-ordered need whose mark was undone, and keeps the ones still marked", async () => {
    state.marks = [mark({ personId: "p1" }), mark({ personId: "p2", removed: true })];
    state.roster = [member("club-a", "p1"), member("club-a", "p2")];
    const keep = recognitionNeedSourceId("event-1", "verses", "p1");
    const gone = recognitionNeedSourceId("event-1", "verses", "p2");
    state.pending = [{ organizationId: "club-a", sourceId: keep }, { organizationId: "club-a", sourceId: gone }, { organizationId: "club-b", sourceId: "recognition:other" }];
    const result = await syncRecognitionOrderNeeds("club-a", NOW);
    expect(result.withdrawn).toBe(1);
    const [, sourceType, itemBySourceId, withdrawn] = state.reconcileCalls[0] as [string, string, Map<string, string>, string[]];
    expect(sourceType).toBe("RECOGNITION");
    expect(withdrawn).toEqual([gone]);
    expect([...itemBySourceId.keys()]).toEqual([keep]);
  });

  it("creates needs through the shared order layer for this club only", async () => {
    state.marks = [mark({ personId: "p1" })];
    state.roster = [member("club-a", "p1")];
    await syncRecognitionOrderNeeds("club-a", NOW);
    expect(state.syncCalls[0]?.slice(0, 2)).toEqual(["club-a", "RECOGNITION"]);
  });
});

describe("recognition order source and the director's quantities", () => {
  it("never reads or writes a director's edited quantity (the order list line)", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("modules/recognitions/order-source.ts", "utf8");
    expect(source).not.toMatch(/clubOrderListLine|setOrderListQuantity/);
    expect(source).not.toMatch(/\.delete\(|updateMany\(/);
  });
});
