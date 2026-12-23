import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  prisma: {} as Record<string, unknown>,
  audit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => mocks.env }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));

import { cleanOfficers, eadventistReaders, planOfficerSync, type EadventistReaders, type OfficerRecord } from "@/modules/organizations/eadventist-sync";
import { fetchEadventistList, saveEadventistList } from "@/modules/organizations/eadventist-sync-repository";

const officer = (over: Partial<OfficerRecord> = {}): OfficerRecord => ({ eadventistId: "9001", position: "Clerk", name: "Sample Clerk", email: "clerk@example.org", mobile: null, ...over });
const organizations = [{ id: "org-1", name: "Sample Church", eadventistId: "9001" }];

describe("officer plan (#246)", () => {
  it("adds, updates, removes and leaves unchanged by church, position and name", () => {
    const stored = [
      { id: "a", organizationId: "org-1", position: "Clerk", name: "Sample Clerk", email: "old@example.org", mobile: null },
      { id: "b", organizationId: "org-1", position: "Treasurer", name: "Gone Person", email: null, mobile: null },
      { id: "c", organizationId: "org-1", position: "Elder", name: "Same Person", email: null, mobile: null },
    ];
    const plan = planOfficerSync(
      [officer(), officer({ position: "Elder", name: "Same Person", email: null }), officer({ position: "Deacon", name: "New Person" }), officer({ eadventistId: "404" })],
      organizations,
      stored,
    );
    expect(plan.counts).toEqual({ new: 1, updated: 1, removed: 1, unchanged: 1, unmatched: 1 });
    expect(plan.changes.map((change) => `${change.action} ${change.officerId}`).sort()).toEqual(["NEW null", "REMOVED b", "UPDATED a"]);
  });

  it("drops rows with no church, position or name, and does not add one officer twice", () => {
    expect(cleanOfficers([officer({ name: " " }), officer({ position: "" }), officer({ eadventistId: "" })])).toEqual([]);
    expect(planOfficerSync([officer(), officer()], organizations, []).counts.new).toBe(1);
  });
});

describe("fetching (#246)", () => {
  const ready = { EADVENTIST_SYNC_ENABLED: true, EADVENTIST_EMAIL: "sync@example.org", EADVENTIST_PASSWORD: "Sample-pass-1", EADVENTIST_MASK: "ANZZ" };
  const readers: EadventistReaders = { ORGANIZATIONS: null, OFFICERS: (body) => body as OfficerRecord[] };

  function database(recent = 0) {
    const row = { create: vi.fn(async () => ({ id: "f1" })), update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => recent) };
    row.count.mockImplementation((async (args: { where: { status?: unknown } }) => (args.where.status ? 0 : recent)) as never);
    const client = { eadventistFetch: row, $executeRaw: vi.fn() };
    mocks.prisma = { ...client, $transaction: async (work: unknown) => (typeof work === "function" ? work(client) : Promise.all(work as Promise<unknown>[])) };
    return row;
  }

  it("has no readers until the field names are known", () => {
    expect(eadventistReaders).toEqual({ ORGANIZATIONS: null, OFFICERS: null });
  });

  it("asks nothing when off, unset or without a reader", async () => {
    const fetchImpl = vi.fn();
    const row = database();
    for (const env of [{}, { ...ready, EADVENTIST_MASK: "" }, { ...ready, EADVENTIST_SYNC_ENABLED: false }]) {
      mocks.env = env;
      await expect(fetchEadventistList("OFFICERS", "u1", { readers, fetchImpl })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    }
    mocks.env = ready;
    await expect(fetchEadventistList("ORGANIZATIONS", "u1", { readers, fetchImpl })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(row.create).not.toHaveBeenCalled();
  });

  it("stops at four requests an hour", async () => {
    mocks.env = ready;
    database(4);
    const fetchImpl = vi.fn();
    await expect(fetchEadventistList("OFFICERS", "u1", { readers, fetchImpl })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("holds the list for review without touching the directory or auditing names", async () => {
    mocks.env = ready;
    mocks.audit.mockClear();
    const row = database();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([officer()])));
    await fetchEadventistList("OFFICERS", "u1", { readers, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://www.eadventist.net/web_services/v2/connect_officers?mask=ANZZ",
      expect.objectContaining({ redirect: "manual" }),
    );
    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "READY", payload: { officers: [officer()], dropped: 0 } } }));
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("example.org");
  });

  it("refuses an empty, refused or unreadable answer and records the failure", async () => {
    mocks.env = ready;
    for (const response of [new Response("[]"), new Response("person@example.org", { status: 401 }), new Response("<html>")]) {
      const row = database();
      const failure = await fetchEadventistList("OFFICERS", "u1", { readers, fetchImpl: vi.fn(async () => response) }).catch((error: Error) => error);
      expect(failure).toMatchObject({ code: "FETCH_FAILED" });
      expect((failure as Error).message).not.toContain("example.org");
      expect(row.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
    }
  });

  it("will not save a list that is no longer waiting", async () => {
    const row = database();
    mocks.prisma = { ...mocks.prisma, eadventistFetch: { ...row, findUnique: vi.fn(async () => ({ list: "OFFICERS", status: "SAVED", payload: null })) } };
    await expect(saveEadventistList("f1", "u1", "v")).rejects.toMatchObject({ code: "GONE" });
  });
});
