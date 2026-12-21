import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: the own-club read selects rows for that one club and no other. Synthetic ids only. */

vi.mock("server-only", () => ({}));
const calls: { model: string; where: Record<string, unknown> }[] = [];
const fakePrisma = new Proxy({}, {
  get: (_target, model: string) => ({
    findMany: async (args: { where: Record<string, unknown> }) => { calls.push({ model, where: args.where }); return []; },
    findFirst: async (args: { where: Record<string, unknown> }) => { calls.push({ model, where: args.where }); return { id: "club-a", name: "Synthetic Eagles" }; },
  }),
});
vi.mock("@/lib/prisma", () => ({ getPrisma: () => fakePrisma }));

import { loadOwnClubUsage } from "@/modules/club-analytics/repository";

beforeEach(() => { calls.length = 0; });

describe("loadOwnClubUsage", () => {
  it("looks the club up by its own id, then limits every read to that id", async () => {
    await loadOwnClubUsage("club-a", new Date("2026-12-15T18:00:00Z"), ["2026-27"]);
    const lookup = calls.find((call) => call.model === "organization");
    expect(JSON.stringify(lookup?.where)).toContain('"id":"club-a"');
    const reads = calls.filter((call) => call.model !== "organization");
    // Roster, two monthly report reads, forms, orders, messages, charges, health, drafts, registrations, record rows, made forms and replies.
    expect(reads.length).toBe(12);
    for (const read of reads) expect(read.where.organizationId, read.model).toEqual({ in: ["club-a"] });
  });
});
