import { describe, expect, it, vi } from "vitest";

/** #1683: the shared order layer only ever changes a NEEDED recognition request; an ordered, received or awarded one is never touched. */

const calls = vi.hoisted(() => ({ update: [] as unknown[], delete: [] as unknown[], find: [] as unknown[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [],
    clubOrderNeed: {
      findMany: async (args: unknown) => { calls.find.push(args); return [{ id: "need-1", sourceId: "recognition:e:r:p1", itemId: "old-item" }]; },
      updateMany: async (args: unknown) => { calls.update.push(args); return { count: 1 }; },
      deleteMany: async (args: unknown) => { calls.delete.push(args); return { count: 1 }; },
    },
  };
  return { getPrisma: () => ({ $transaction: async (run: (t: typeof tx) => unknown) => run(tx) }) };
});

import { reconcileNeededNeeds } from "@/modules/club-orders/repository";

describe("reconcileNeededNeeds for recognitions", () => {
  it("relinks and withdraws only NEEDED needs of the recognition source, so an ordered request is left alone", async () => {
    const result = await reconcileNeededNeeds("club-a", "RECOGNITION", new Map([["recognition:e:r:p1", "new-item"]]), ["recognition:e:r:p2"]);
    expect(result).toEqual({ relinked: 1, withdrawn: 1 });
    expect(calls.find[0]).toMatchObject({ where: { organizationId: "club-a", sourceType: "RECOGNITION", status: "NEEDED" } });
    expect(calls.update[0]).toMatchObject({ where: { organizationId: "club-a", status: "NEEDED" }, data: { itemId: "new-item" } });
    expect(calls.delete[0]).toMatchObject({ where: { organizationId: "club-a", sourceType: "RECOGNITION", status: "NEEDED", sourceId: { in: ["recognition:e:r:p2"] } } });
  });
});
