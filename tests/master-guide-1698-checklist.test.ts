import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Master Guide requirement checklist (#1698): the card's counts and "choose" rules, who may write it, and the audit
 * entries. Synthetic data only.
 */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    masterGuideCandidate: { findFirst: vi.fn() },
    masterGuideRequirementRecord: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn(), requireRosterAccess: vi.fn(), rateLimit: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-rosters/access", async () => {
  class RosterAccessError extends Error {
    constructor(public readonly code: string, public readonly status: number, message: string) { super(message); }
  }
  return {
    RosterAccessError,
    requireRosterAccess: mocks.requireRosterAccess,
    actorAttribution: (actor: { kind: string; accountId?: string; userId?: string; actAsId?: string }) =>
      actor.kind === "STAFF_ACTING" ? { userId: actor.userId, actAsId: actor.actAsId } : { accountId: actor.accountId },
  };
});
vi.mock("@/modules/rate-limit/service", () => ({ checkMasterGuideChecklistRateLimit: mocks.rateLimit }));

import { DELETE, PUT } from "@/app/api/attendee/clubs/[organizationId]/master-guide/[candidateId]/checklist/route";
import { MasterGuideChecklist, MasterGuideChecklistSummary } from "@/components/master-guide-checklist";
import { RosterAccessError } from "@/modules/club-rosters/access";
import { clearRequirement, recordRequirement } from "@/modules/master-guide/repository";
import { checklistProgress, masterGuideEdition, requirementLines } from "@/modules/master-guide/requirements";

const now = new Date("2026-12-22T15:00:00.000Z");
const director = { accountId: "account-director" };
const input = { itemKey: "pre.baptized-member", completedOn: "2026-12-01", initials: "AB" };
const edition = masterGuideEdition("nad-2024")!;
const keys = requirementLines(edition).map((line) => line.key);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.masterGuideCandidate.findFirst.mockResolvedValue({ id: "cand-1", personId: "person-1", status: "IN_PROGRESS", requirementEdition: "nad-2024" });
  mocks.prisma.masterGuideRequirementRecord.findUnique.mockResolvedValue(null);
  mocks.prisma.masterGuideRequirementRecord.deleteMany.mockResolvedValue({ count: 1 });
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.requireRosterAccess.mockResolvedValue({ actor: { kind: "DIRECTOR", accountId: "account-director" }, capabilities: { editProfile: true, seeBirthDates: true } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the 2024 card as data", () => {
  it("has the card's numbered requirements per section and unique item keys", () => {
    expect(edition.sections.map((section) => section.requirements.length)).toEqual([6, 6, 4, 7, 4]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("counts choose-one, choose-three, complete-each and the nested teach-five rule", () => {
    const done = (itemKeys: string[]) => checklistProgress("nad-2024", itemKeys).done;
    expect(done([])).toBe(0);
    expect(done(["pre.basic-staff.pathfinder"])).toBe(1);
    expect(done(["life.honor.backpacking", "life.honor.ecology"])).toBe(0);
    expect(done(["life.honor.backpacking", "life.honor.ecology", "life.honor.nutrition"])).toBe(1);
    expect(done(["lead.inventory.temperaments"])).toBe(0);
    expect(done(["spirit.teaching.teach-class"])).toBe(0);
    expect(done(["spirit.teach-class"])).toBe(1);
    const beliefs = ["creation", "salvation", "baptism", "sabbath"].map((key) => `spirit.teach-beliefs.${key}`);
    expect(done(beliefs)).toBe(0);
    expect(done([...beliefs, "spirit.teach-beliefs.second-coming"])).toBe(1);
    expect(checklistProgress("nad-2024", keys)).toMatchObject({ done: 27, total: 27, missing: [] });
  });
});

describe("recording a line", () => {
  it("saves date and initials and audits ids, item and date, never the initials", async () => {
    await recordRequirement("club-1", "cand-1", input, director, now);
    expect(mocks.prisma.masterGuideRequirementRecord.upsert.mock.calls[0]![0].create).toMatchObject({
      candidateId: "cand-1", edition: "nad-2024", itemKey: "pre.baptized-member", initials: "AB", recordedByAccountId: "account-director",
    });
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "MASTER_GUIDE_REQUIREMENT_RECORDED", entityId: "cand-1", metadata: { itemKey: "pre.baptized-member", completedOn: "2026-12-01" } });
    expect(JSON.stringify(entry)).not.toContain("AB\"");
  });

  it("locks the candidate row before reading its status, so an approval cannot slip in between", async () => {
    await recordRequirement("club-1", "cand-1", input, director, now);
    expect(mocks.prisma.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(mocks.prisma.masterGuideCandidate.findFirst.mock.invocationCallOrder[0]!);
  });

  it("clears a line and audits it", async () => {
    await clearRequirement("club-1", "cand-1", "pre.age", director);
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "MASTER_GUIDE_REQUIREMENT_CLEARED", metadata: { itemKey: "pre.age" } });
  });

  it.each([
    ["a future date", { ...input, completedOn: "2026-12-23" }, "INVALID_DATE"],
    ["an item not on the card", { ...input, itemKey: "made.up" }, "UNKNOWN_ITEM"],
  ])("refuses %s", async (_name, value, code) => {
    await expect(recordRequirement("club-1", "cand-1", value, director, now)).rejects.toMatchObject({ code });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses after the conference approval, with the feature off, and for another club's candidate", async () => {
    mocks.prisma.masterGuideCandidate.findFirst.mockResolvedValueOnce({ id: "cand-1", personId: "p", status: "CONFERENCE_APPROVED", requirementEdition: "nad-2024" });
    await expect(recordRequirement("club-1", "cand-1", input, director, now)).rejects.toMatchObject({ code: "WRONG_STATUS" });
    mocks.prisma.masterGuideCandidate.findFirst.mockResolvedValueOnce(null);
    await expect(clearRequirement("club-1", "cand-9", input.itemKey, director)).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValueOnce(null);
    await expect(recordRequirement("club-1", "cand-1", input, director, now)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(mocks.prisma.masterGuideRequirementRecord.upsert).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("the checklist route", () => {
  const request = (method: string, body: unknown, origin = "http://localhost:3000") =>
    new Request("http://localhost:3000/api/attendee/clubs/club-1/master-guide/cand-1/checklist", {
      method, headers: { "Content-Type": "application/json", origin, host: "localhost:3000" }, body: JSON.stringify(body),
    });
  const context = { params: Promise.resolve({ organizationId: "club-1", candidateId: "cand-1" }) };

  it("lets the director record and clear", async () => {
    expect((await PUT(request("PUT", input), context)).status).toBe(200);
    expect((await DELETE(request("DELETE", { itemKey: input.itemKey }), context)).status).toBe(200);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(2);
  });

  it("refuses a role without the roster's edit and birth-date access, and another club", async () => {
    mocks.requireRosterAccess.mockResolvedValueOnce({ actor: { kind: "REGISTRAR", accountId: "a" }, capabilities: { editProfile: false, seeBirthDates: false } });
    expect((await PUT(request("PUT", input), context)).status).toBe(403);
    mocks.requireRosterAccess.mockRejectedValueOnce(new RosterAccessError("NOT_FOUND" as never, 404, "Not found."));
    expect((await DELETE(request("DELETE", { itemKey: input.itemKey }), context)).status).toBe(404);
    expect(mocks.prisma.masterGuideRequirementRecord.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.masterGuideRequirementRecord.deleteMany).not.toHaveBeenCalled();
  });
});

describe("what the checklist shows", () => {
  const checklist = { edition: "nad-2024", records: [{ itemKey: "pre.age", completedOn: "2026-12-01", initials: "AB" }] };

  it("cites the card and year and offers recording to the club", () => {
    const out = renderToStaticMarkup(createElement(MasterGuideChecklist, { organizationId: "club-1", candidateId: "cand-1", checklist, editable: true, today: "2026-12-22" }));
    expect(out).toContain("North American Division Master Guide Requirements card, 2024 edition");
    expect(out).toContain("1 of 27 requirements done");
    expect(out).toContain("Done Dec 1, 2026");
    expect(out).toContain(">Record<");
    expect(out).toContain("Final Investiture check-off list");
  });

  it("is read-only for an approver and names what is missing", () => {
    const out = renderToStaticMarkup(createElement(MasterGuideChecklistSummary, { checklist, name: "Casey Sample" }));
    expect(out).toContain("Not recorded yet");
    expect(out).not.toContain("<button");
    expect(out).not.toContain("<input");
  });
});
