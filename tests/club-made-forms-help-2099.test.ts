import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Help access for club-made forms (#2099): who can open a club-made form's answers or CSV (nobody outside the club without
 * a live grant), giving and removing access, the end of a grant compared with the server's clock, and the audit log with
 * ids only. Synthetic data only. The clock is pinned with fake timers for Date only.
 */

type Grant = { id: string; formId: string; organizationId: string; helperKind: "AREA_COORDINATOR" | "STAFF"; helperId: string; grantedByAccountId: string; expiresAt: Date | null; revokedAt: Date | null; revokedByAccountId: string | null; createdAt: Date };

const state = vi.hoisted(() => ({
  grants: [] as Grant[],
  withFee: false,
  charges: [] as Array<Record<string, unknown>>,
  audit: [] as Array<{ actorUserId?: string; action: string; entityId?: string; summary: string; metadata: Record<string, unknown> }>,
  forms: new Map<string, { id: string; organizationId: string; status: string; name: string }>(),
  coordinators: new Map<string, { ministries: string[]; revokedAt: Date | null }>(),
  clubKinds: new Map<string, string>(),
  staff: new Set<string>(),
  nextId: 1,
}));

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  linkFindMany: vi.fn(),
  replyFindMany: vi.fn(),
  outboxFindMany: vi.fn(),
}));

type Where = Record<string, unknown>;
const matches = (grant: Grant, where: Where, now: Date): boolean => {
  for (const [key, value] of Object.entries(where)) {
    if (key === "OR") {
      if (!(value as Where[]).some((clause) => matches(grant, clause, now))) return false;
    } else if (key === "expiresAt" && typeof value === "object" && value !== null) {
      const gt = (value as { gt?: Date }).gt;
      if (gt && !(grant.expiresAt && grant.expiresAt > gt)) return false;
    } else if ((grant as unknown as Where)[key] !== value) return false;
  }
  return true;
};

const userWheres: unknown[] = [];
const client = {
  $queryRaw: mocks.queryRaw,
  $transaction: (work: (tx: unknown) => unknown) => work(client),
  clubMadeForm: {
    findFirst: async ({ where }: { where: { id: string; organizationId: string } }) => {
      const form = state.forms.get(where.id);
      if (!form || form.organizationId !== where.organizationId) return null;
      return { ...form, ...(state.withFee ? { fee: { fixedCents: 500, choices: [], payerPaysCardFee: true } } : {}), clubYear: "2026-27", note: "Bring a sleeping bag.", questions: [{ label: "Can you come?", type: "YES_NO", required: true, options: [] }, { label: "Anything to add?", type: "SHORT_TEXT", required: false, options: [] }], closedAt: null, createdAt: new Date("2026-11-01T12:00:00Z") };
    },
  },
  clubMadeFormLink: { findMany: mocks.linkFindMany },
  clubMadeFormReply: { findMany: mocks.replyFindMany },
  clubCharge: { findMany: async () => state.charges },
  messageOutbox: { findMany: mocks.outboxFindMany },
  clubMadeFormHelpGrant: {
    findFirst: async ({ where }: { where: Where }) => state.grants.find((grant) => matches(grant, where, new Date())) ?? null,
    findMany: async ({ where }: { where: Where }) => state.grants
      .filter((grant) => matches(grant, where, new Date()))
      .map((grant) => ({ ...grant, form: { name: state.forms.get(grant.formId)?.name ?? "" }, organization: { name: grant.organizationId === "club-a" ? "Riverton Pathfinders" : "Lakeside Pathfinders" } })),
    create: async ({ data }: { data: Omit<Grant, "id" | "revokedAt" | "revokedByAccountId" | "createdAt"> }) => {
      const grant: Grant = { ...data, id: `grant-${state.nextId++}`, revokedAt: null, revokedByAccountId: null, createdAt: new Date() };
      state.grants.push(grant);
      return { id: grant.id };
    },
    updateMany: async ({ where, data }: { where: Where; data: { revokedAt: Date; revokedByAccountId: string } }) => {
      const hit = state.grants.filter((grant) => matches(grant, where, new Date()));
      for (const grant of hit) Object.assign(grant, data);
      return { count: hit.length };
    },
  },
  organization: {
    findFirst: async ({ where }: { where: { id: string; clubKind?: { in: string[] } } }) => {
      const kind = state.clubKinds.get(where.id);
      return kind && (!where.clubKind || where.clubKind.in.includes(kind)) ? { id: where.id, clubKind: kind } : null;
    },
    findUnique: async ({ where }: { where: { id: string } }) => ({ name: where.id === "club-a" ? "Riverton Pathfinders" : "Lakeside Pathfinders" }),
  },
  areaCoordinatorGrant: {
    findUnique: async ({ where }: { where: { attendeeAccountId: string } }) => {
      const held = state.coordinators.get(where.attendeeAccountId);
      return held ? { revokedAt: held.revokedAt, expiresAt: null, ministries: held.ministries } : null;
    },
    findMany: async ({ where }: { where: { ministries: { has: string } } }) => [...state.coordinators].filter(([, held]) => !held.revokedAt && held.ministries.includes(where.ministries.has)).map(([id]) => ({ attendeeAccountId: id })),
  },
  attendeeAccount: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, displayName: `Account ${id}` })) },
  user: {
    findFirst: async ({ where }: { where: { id: string } }) => { userWheres.push(where); return state.staff.has(where.id) ? { id: where.id } : null; },
    findMany: async (args: { where: { id?: { in: string[] } } }) => (userWheres.push(args.where), args.where.id ? args.where.id.in.map((id) => ({ id, displayName: `Staff ${id}` })) : [...state.staff].map((id) => ({ id, displayName: `Staff ${id}`, jobTitle: null }))),
  },
  auditLog: {
    findMany: async () => state.audit.map((row, index) => ({ id: `log-${index}`, action: row.action, createdAt: new Date("2026-11-10T12:00:00Z"), metadata: row.metadata })).reverse(),
  },
};

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({
  writeAuditLog: async (entry: (typeof state.audit)[number]) => { state.audit.push(entry); },
}));

import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import type { MadeFormHelper } from "@/modules/club-made-forms/access";
import {
  buildMadeFormCsvForClub,
  buildMadeFormCsvForHelper,
  getMadeFormHelpPanel,
  grantMadeFormHelp,
  listFormsSharedWithHelper,
  openSharedMadeForm,
  removeMadeFormHelp,
} from "@/modules/club-made-forms/help-access";
import { getMadeFormTracking } from "@/modules/club-made-forms/repository";

const now = new Date("2026-11-10T15:00:00Z");
const day = 24 * 60 * 60 * 1000;

const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const deputy: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-3" } };
const otherDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-b", actor: { kind: "ATTENDEE", accountId: "acct-9" } };
const areaCoordinatorViewer: ClubFormsViewer = { kind: "AREA_COORDINATOR", actor: { kind: "ATTENDEE", accountId: "coord-1" } };
const systemAdmin: ClubFormsViewer = { kind: "STAFF", userId: "staff-admin", systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
const clubsAdministrator: ClubFormsViewer = { kind: "STAFF", userId: "staff-clubs", systemAdmin: false, clubsAdministrator: true, sensitiveAnswers: true };
const tltDirector: ClubFormsViewer = { kind: "TLT_DIRECTOR", accountId: "coord-1" };
const actingAsDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-admin", actAsId: "act-1" } };

const coordinatorOne: MadeFormHelper = { kind: "AREA_COORDINATOR", accountId: "coord-1" };
const coordinatorTwo: MadeFormHelper = { kind: "AREA_COORDINATOR", accountId: "coord-2" };
const staffHelper: MadeFormHelper = { kind: "STAFF", userId: "staff-1" };
const adminHelper: MadeFormHelper = { kind: "STAFF", userId: "staff-admin" };

const SECRET_ANSWER = "Synthetic answer text, a tent for four";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  state.grants = [];
  state.withFee = false;
  state.charges = [];
  state.audit = [];
  state.nextId = 1;
  state.forms = new Map([
    ["form-1", { id: "form-1", organizationId: "club-a", status: "OPEN", name: "Camp-out sign-up" }],
    ["form-2", { id: "form-2", organizationId: "club-a", status: "OPEN", name: "Shirt sizes" }],
    ["form-draft", { id: "form-draft", organizationId: "club-a", status: "DRAFT", name: "Not sent yet" }],
    ["form-b", { id: "form-b", organizationId: "club-b", status: "OPEN", name: "Other club's form" }],
  ]);
  state.clubKinds = new Map([["club-a", "PATHFINDER"], ["club-b", "PATHFINDER"], ["club-adv", "ADVENTURER"]]);
  state.coordinators = new Map([["coord-1", { ministries: ["PATHFINDER"], revokedAt: null }], ["coord-2", { ministries: ["PATHFINDER"], revokedAt: null }], ["coord-adv", { ministries: ["ADVENTURER"], revokedAt: null }]]);
  state.staff = new Set(["staff-1", "staff-admin", "staff-clubs"]);
  mocks.queryRaw.mockResolvedValue([]);
  mocks.linkFindMany.mockResolvedValue([
    { id: "link-1", messageId: null, rosterMemberId: "member-1", status: "USED", expiresAt: new Date("2026-12-01T00:00:00Z"), usedAt: now, revokedAt: null, createdAt: new Date("2026-11-02T00:00:00Z"), rosterMember: { person: { firstName: "Sam", lastName: "Sample" } } },
    { id: "link-2", messageId: null, rosterMemberId: "member-2", status: "OPEN", expiresAt: new Date("2026-12-01T00:00:00Z"), usedAt: null, revokedAt: null, createdAt: new Date("2026-11-02T00:00:00Z"), rosterMember: { person: { firstName: "Pat", lastName: "Pending" } } },
  ]);
  mocks.replyFindMany.mockResolvedValue([{ id: "reply-1", linkId: "link-1", answers: { q_1: "Yes", q_2: SECRET_ANSWER }, submittedAt: new Date("2026-11-05T12:00:00Z"), paidAt: null }]);
  mocks.outboxFindMany.mockResolvedValue([]);
});

afterEach(() => vi.useRealTimers());

async function give(helper: MadeFormHelper, formId = "form-1", days: number | null | undefined = 14) {
  const helperId = helper.kind === "STAFF" ? helper.userId : helper.accountId;
  return grantMadeFormHelp(director, "club-a", formId, { helperKind: helper.kind, helperId, ...(days === undefined ? {} : { days }) });
}

describe("without a grant nobody outside the club opens the answers or the CSV", () => {
  const nobody: Array<[string, MadeFormHelper]> = [
    ["an Area Coordinator of the club's ministry", coordinatorOne],
    ["conference staff", staffHelper],
    ["a system administrator", adminHelper],
  ];
  for (const [who, helper] of nobody) {
    it(`refuses ${who} the answers and the CSV, and lists nothing`, async () => {
      await expect(openSharedMadeForm(helper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
      await expect(buildMadeFormCsvForHelper(helper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
      await expect(listFormsSharedWithHelper(helper)).resolves.toEqual([]);
      expect(state.audit).toEqual([]);
    });
  }

  const outsiders: Array<[string, ClubFormsViewer]> = [
    ["another club's director", otherDirector],
    ["an Area Coordinator", areaCoordinatorViewer],
    ["a system administrator", systemAdmin],
    ["a Clubs Administrator", clubsAdministrator],
    ["the TLT director", tltDirector],
    ["staff acting as the director", actingAsDirector],
  ];
  for (const [who, viewer] of outsiders) {
    it(`refuses ${who} the club's CSV, the log and giving access`, async () => {
      await expect(buildMadeFormCsvForClub(viewer, "club-a", "form-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(getMadeFormHelpPanel(viewer, "club-a", "form-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(grantMadeFormHelp(viewer, "club-a", "form-1", { helperKind: "STAFF", helperId: "staff-1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(removeMadeFormHelp(viewer, "club-a", "form-1", "grant-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(state.grants).toEqual([]);
      expect(state.audit).toEqual([]);
    });
  }

  it("keeps a system administrator without a grant out of the answers page data too (part 1 behavior)", async () => {
    await expect(getMadeFormTracking(systemAdmin, "club-a", "form-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("giving access", () => {
  it("lets the director and a deputy give one person access, for 14 days by default", async () => {
    const granted = await give(coordinatorOne, "form-1", undefined);
    expect(granted.expiresAt).toBe(new Date(now.getTime() + 14 * day).toISOString());
    await removeMadeFormHelp(deputy, "club-a", "form-1", granted.grantId);
    const again = await grantMadeFormHelp(deputy, "club-a", "form-1", { helperKind: "STAFF", helperId: "staff-1", days: 30 });
    expect(again.expiresAt).toBe(new Date(now.getTime() + 30 * day).toISOString());
    expect(state.grants.at(-1)).toMatchObject({ grantedByAccountId: "acct-3" });
  });

  it("allows until removed, and refuses 0, 31 and part days", async () => {
    await expect(give(staffHelper, "form-1", null)).resolves.toMatchObject({ expiresAt: null });
    for (const days of [0, 31, 1.5, -2]) {
      await expect(grantMadeFormHelp(director, "club-a", "form-2", { helperKind: "STAFF", helperId: "staff-1", days })).rejects.toThrow();
    }
    expect(state.grants).toHaveLength(1);
  });

  it("only names a person who is an Area Coordinator of the club's ministry or active staff", async () => {
    const refuse = (helperKind: string, helperId: string) => expect(grantMadeFormHelp(director, "club-a", "form-1", { helperKind, helperId })).rejects.toMatchObject({ code: "MADE_FORM_HELPER_NOT_ELIGIBLE" });
    await refuse("AREA_COORDINATOR", "someone-else");
    await refuse("AREA_COORDINATOR", "coord-adv");
    await refuse("AREA_COORDINATOR", "staff-1");
    await refuse("STAFF", "coord-1");
    await refuse("STAFF", "no-such-user");
    state.coordinators.set("coord-removed", { ministries: ["PATHFINDER"], revokedAt: new Date("2026-10-01T00:00:00Z") });
    await refuse("AREA_COORDINATOR", "coord-removed");
    expect(state.grants).toEqual([]);
  });

  it("refuses a draft, another club's form, and a second helper while one is active", async () => {
    await expect(give(staffHelper, "form-draft")).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    await expect(give(staffHelper, "form-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await give(staffHelper);
    await expect(give(coordinatorOne)).rejects.toMatchObject({ code: "MADE_FORM_HELP_EXISTS" });
    expect(state.grants).toHaveLength(1);
  });

  it("lets a new helper be chosen once the first has ended", async () => {
    await give(staffHelper, "form-1", 1);
    vi.setSystemTime(new Date(now.getTime() + 2 * day));
    await expect(give(coordinatorOne)).resolves.toMatchObject({ grantId: expect.any(String) });
  });
});

describe("a helper never gets the club's money details", () => {
  const MONEY_KEYS = new Set(["fee", "feeSummary", "feeCents", "payment", "paidCents", "refundedCents", "amountCents"]);
  const moneyKeysIn = (value: unknown, path = "$"): string[] => {
    if (Array.isArray(value)) return value.flatMap((item, index) => moneyKeysIn(item, `${path}[${index}]`));
    if (value === null || typeof value !== "object") return [];
    return Object.entries(value).flatMap(([key, inner]) => [...(MONEY_KEYS.has(key) ? [`${path}.${key}`] : []), ...moneyKeysIn(inner, `${path}.${key}`)]);
  };

  it("leaves the fee, what was owed and how a reply was paid out of what the page is given", async () => {
    state.withFee = true;
    mocks.replyFindMany.mockResolvedValue([{ id: "reply-1", linkId: "link-1", answers: { q_1: "Yes", q_2: SECRET_ANSWER }, submittedAt: new Date("2026-11-05T12:00:00Z"), paidAt: null, feeCents: 500 }]);
    state.charges = [{ formReplyId: "reply-1", status: "PAID", amountCents: 500, payerPaysCardFee: true, paidCents: 500, refundedCents: 0 }];
    await give(coordinatorOne);
    const shared = await openSharedMadeForm(coordinatorOne, "form-1");
    expect(moneyKeysIn(shared)).toEqual([]);
    expect(JSON.stringify(shared)).not.toContain("$5.00");
    // What the helper view needs is still there.
    expect(shared.tracking.members.find((member) => member.reply)?.reply).toMatchObject({ id: "reply-1", paid: true, rows: [{ label: "Can you come?", value: "Yes" }, expect.anything()] });
  });
});

describe("with a grant only the named person sees only that form", () => {
  it("opens the form for the named coordinator and no other coordinator, staff member, kind or form", async () => {
    await give(coordinatorOne);
    await expect(openSharedMadeForm(coordinatorOne, "form-1")).resolves.toMatchObject({ clubName: "Riverton Pathfinders", tracking: { name: "Camp-out sign-up" } });
    await expect(openSharedMadeForm(coordinatorTwo, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(openSharedMadeForm(staffHelper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    // The same id as another kind of helper is not the same person.
    await expect(openSharedMadeForm({ kind: "STAFF", userId: "coord-1" }, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(openSharedMadeForm(coordinatorOne, "form-2")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(openSharedMadeForm(coordinatorOne, "form-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(buildMadeFormCsvForHelper(coordinatorOne, "form-2")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(listFormsSharedWithHelper(coordinatorOne)).resolves.toEqual([expect.objectContaining({ formId: "form-1", formName: "Camp-out sign-up", clubName: "Riverton Pathfinders" })]);
    await expect(listFormsSharedWithHelper(coordinatorTwo)).resolves.toEqual([]);
  });

  it("opens the form for a named staff member, and a system administrator still needs their own grant", async () => {
    await give(staffHelper);
    await expect(openSharedMadeForm(staffHelper, "form-1")).resolves.toMatchObject({ tracking: { id: "form-1" } });
    await expect(openSharedMadeForm(adminHelper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(buildMadeFormCsvForHelper(adminHelper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
  });

  it("keeps two clubs apart: a grant on one club's form never opens the other club's", async () => {
    await give(coordinatorOne);
    await grantMadeFormHelp({ ...otherDirector }, "club-b", "form-b", { helperKind: "AREA_COORDINATOR", helperId: "coord-2" });
    await expect(openSharedMadeForm(coordinatorTwo, "form-b")).resolves.toMatchObject({ clubName: "Lakeside Pathfinders" });
    await expect(openSharedMadeForm(coordinatorTwo, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(openSharedMadeForm(coordinatorOne, "form-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    // A director cannot reach into another club's form to give or remove access.
    await expect(grantMadeFormHelp(director, "club-a", "form-b", { helperKind: "STAFF", helperId: "staff-1" })).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(removeMadeFormHelp(otherDirector, "club-b", "form-b", state.grants[0].id)).rejects.toMatchObject({ code: "MADE_FORM_HELP_NOT_FOUND" });
  });

  it("stops when the person is no longer a coordinator for that club's ministry, or no longer active staff", async () => {
    await give(coordinatorOne);
    await give(staffHelper, "form-2");
    state.coordinators.set("coord-1", { ministries: ["ADVENTURER"], revokedAt: null });
    await expect(openSharedMadeForm(coordinatorOne, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(listFormsSharedWithHelper(coordinatorOne)).resolves.toEqual([]);
    state.staff.delete("staff-1");
    await expect(openSharedMadeForm(staffHelper, "form-2")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
  });
});

describe("an ended or removed grant is refused on the server", () => {
  it("refuses a grant after its end, by the server's clock, on every kind of request", async () => {
    await give(coordinatorOne, "form-1", 14);
    await expect(openSharedMadeForm(coordinatorOne, "form-1")).resolves.toBeDefined();
    // Nothing is passed in: the functions read the server's own clock, so an expired page cannot stay open.
    vi.setSystemTime(new Date(now.getTime() + 14 * day - 1));
    await expect(openSharedMadeForm(coordinatorOne, "form-1")).resolves.toBeDefined();
    vi.setSystemTime(new Date(now.getTime() + 14 * day));
    await expect(openSharedMadeForm(coordinatorOne, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(buildMadeFormCsvForHelper(coordinatorOne, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(listFormsSharedWithHelper(coordinatorOne)).resolves.toEqual([]);
    const panel = await getMadeFormHelpPanel(director, "club-a", "form-1");
    expect(panel.grants[0]).toMatchObject({ state: "ENDED" });
    expect(panel.hasActive).toBe(false);
  });

  it("refuses a removed grant at once, and keeps the removal in the log", async () => {
    const { grantId } = await give(staffHelper);
    await expect(openSharedMadeForm(staffHelper, "form-1")).resolves.toBeDefined();
    await removeMadeFormHelp(director, "club-a", "form-1", grantId);
    await expect(openSharedMadeForm(staffHelper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(buildMadeFormCsvForHelper(staffHelper, "form-1")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(removeMadeFormHelp(director, "club-a", "form-1", grantId)).rejects.toMatchObject({ code: "MADE_FORM_HELP_NOT_FOUND" });
    const panel = await getMadeFormHelpPanel(director, "club-a", "form-1");
    expect(panel.grants[0]).toMatchObject({ state: "REMOVED" });
    expect(panel.log.map((row) => row.what)).toContain("Removed access");
  });

  it("never reads an until-removed grant as ended", async () => {
    await give(staffHelper, "form-1", null);
    vi.setSystemTime(new Date(now.getTime() + 400 * day));
    await expect(openSharedMadeForm(staffHelper, "form-1")).resolves.toBeDefined();
  });
});

describe("the log holds ids only, and the director reads it", () => {
  it("writes grant, view, CSV and removal rows without answers, questions or names", async () => {
    const { grantId } = await give(coordinatorOne);
    await openSharedMadeForm(coordinatorOne, "form-1");
    await buildMadeFormCsvForHelper(coordinatorOne, "form-1");
    await buildMadeFormCsvForClub(deputy, "club-a", "form-1");
    await removeMadeFormHelp(director, "club-a", "form-1", grantId);
    expect(state.audit.map((row) => row.action)).toEqual([
      "CLUB_MADE_FORM_HELP_GRANTED", "CLUB_MADE_FORM_HELP_VIEWED", "CLUB_MADE_FORM_CSV_DOWNLOADED", "CLUB_MADE_FORM_CSV_DOWNLOADED", "CLUB_MADE_FORM_HELP_REMOVED",
    ]);
    const text = JSON.stringify(state.audit);
    for (const forbidden of [SECRET_ANSWER, "Can you come?", "Anything to add?", "Sam", "Sample", "Pat", "Camp-out", "Bring a sleeping bag"]) expect(text).not.toContain(forbidden);
    expect(state.audit.every((row) => row.entityId === "form-1")).toBe(true);
    expect(state.audit[1].metadata).toMatchObject({ byKind: "AREA_COORDINATOR", byAccountId: "coord-1", organizationId: "club-a", formId: "form-1", grantId });
    expect(state.audit[3].metadata).toMatchObject({ byKind: "CLUB_LEADER", byAccountId: "acct-3", rows: 2 });
  });

  it("records a staff helper by user id so the audit actor is that person", async () => {
    await give(staffHelper);
    await openSharedMadeForm(staffHelper, "form-1");
    expect(state.audit[1]).toMatchObject({ actorUserId: "staff-1", action: "CLUB_MADE_FORM_HELP_VIEWED" });
  });

  it("lets the club read who did what and when, newest first, with names and no answers", async () => {
    await give(staffHelper);
    await openSharedMadeForm(staffHelper, "form-1");
    await buildMadeFormCsvForHelper(staffHelper, "form-1");
    const panel = await getMadeFormHelpPanel(deputy, "club-a", "form-1");
    expect(panel.log.map((row) => row.what)).toEqual(["Downloaded the CSV", "Opened the answers", "Gave access"]);
    expect(panel.log[0]).toMatchObject({ who: "Staff staff-1", helper: null });
    expect(panel.log[2]).toMatchObject({ who: "Account acct-1", helper: "Staff staff-1" });
    expect(JSON.stringify(panel)).not.toContain(SECRET_ANSWER);
    expect(panel.coordinators.map((person) => person.id)).toEqual(["coord-1", "coord-2"]);
    expect(panel.staff.map((person) => person.id).sort()).toEqual(["staff-1", "staff-admin", "staff-clubs"]);
  });

  it("does not offer a draft form for sharing", async () => {
    const panel = await getMadeFormHelpPanel(director, "club-a", "form-draft");
    expect(panel).toMatchObject({ canGive: false, coordinators: [], staff: [] });
  });
});

describe("which conference staff a club can ask", () => {
  it("offers and accepts only system administrators and Clubs Administrators, never event-only staff", async () => {
    userWheres.length = 0;
    await getMadeFormHelpPanel(director, "club-a", "form-1");
    await grantMadeFormHelp(director, "club-a", "form-1", { helperKind: "STAFF", helperId: "staff-1" });
    expect(userWheres.length).toBeGreaterThan(0);
    for (const where of userWheres.filter((w) => !(w as { id?: { in?: unknown } }).id?.in)) {
      expect(JSON.stringify(where)).toContain('"globalRole":"SYSTEM_ADMIN"');
      expect(JSON.stringify(where)).toContain('"clubsAdministratorGrant":{"is":{"revokedAt":null}}');
    }
  });
});

describe("the CSV", () => {
  it("has one row per member and one column per question, and guards formulas", async () => {
    mocks.replyFindMany.mockResolvedValue([{ id: "reply-1", linkId: "link-1", answers: { q_1: "Yes", q_2: "=HYPERLINK(\"https://example.test\")" }, submittedAt: new Date("2026-11-05T12:00:00Z"), paidAt: new Date("2026-11-06T12:00:00Z") }]);
    const { csv } = await buildMadeFormCsvForClub(director, "club-a", "form-1");
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe('"Member","Status","Answered on","Paid","Can you come?","Anything to add?"');
    expect(lines).toContain('"Pat Pending","Waiting","","","",""');
    const answered = lines.find((line) => line.startsWith('"Sam Sample"')) ?? "";
    expect(answered).toContain('"Yes"');
    expect(answered).toContain('"\'=HYPERLINK(""https://example.test"")"');
    expect(answered).toContain('"2026-11-05","Yes"');
  });

  it("writes the answer date in conference time and the page's status words", async () => {
    mocks.replyFindMany.mockResolvedValue([{ id: "reply-1", linkId: "link-1", answers: { q_1: "Yes" }, submittedAt: new Date("2026-12-05T05:25:00Z"), paidAt: null }]);
    const { csv } = await buildMadeFormCsvForClub(director, "club-a", "form-1");
    const answered = csv.trim().split("\r\n").find((line) => line.startsWith('"Sam Sample"')) ?? "";
    expect(answered).toContain('"Answered","2026-12-04"');
  });

  it("gives a helper with a live grant the same file", async () => {
    await give(staffHelper);
    const helper = await buildMadeFormCsvForHelper(staffHelper, "form-1");
    const club = await buildMadeFormCsvForClub(director, "club-a", "form-1");
    expect(helper.csv).toBe(club.csv);
    expect(helper.csv).toContain(SECRET_ANSWER);
  });
});
