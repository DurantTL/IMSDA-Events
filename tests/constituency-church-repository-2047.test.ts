import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Church submission storage and the secretary's review (#2047, slice 4) against an in-memory stand-in for the tables: a church
 * reaches its form only through a live link, sees and changes only its own waiting names, a submission is not on the delegate list
 * until accepted, a match is never merged unless the office says so, and no audit entry carries a name or an email. Synthetic data.
 */
type Row = Record<string, unknown> & { id: string };
const store = vi.hoisted(() => ({
  churches: [] as Row[],
  submissions: [] as Row[],
  delegates: [] as Row[],
  audits: [] as Array<Record<string, unknown>>,
  majorFractionFrom: null as number | null,
  moduleOn: true,
  nextId: 1,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => store.moduleOn }));
vi.mock("@/lib/prisma", () => {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (key === "eventId_normalizedChurch") return row.eventId === (expected as Record<string, unknown>).eventId && row.normalizedChurch === (expected as Record<string, unknown>).normalizedChurch;
      if (expected !== null && typeof expected === "object" && !(expected instanceof Date)) {
        const condition = expected as Record<string, unknown>;
        if ("not" in condition) return row[key] !== condition.not;
        if ("in" in condition) return (condition.in as unknown[]).includes(row[key]);
        return true;
      }
      return (row[key] ?? null) === expected;
    });
  const table = (rows: () => Row[], extras: (row: Row) => Record<string, unknown> = () => ({})) => ({
    findMany: async ({ where = {}, take }: { where?: Record<string, unknown>; take?: number }) => rows().filter((row) => matches(row, where)).slice(0, take ?? 1e9).map((row) => ({ ...row, ...extras(row) })),
    findFirst: async ({ where = {} }: { where?: Record<string, unknown> }) => { const row = rows().find((candidate) => matches(candidate, where)); return row ? { ...row, ...extras(row) } : null; },
    findUnique: async ({ where }: { where: Record<string, unknown> }) => { const row = rows().find((candidate) => matches(candidate, where)); return row ? { ...row, ...extras(row) } : null; },
    count: async ({ where = {} }: { where?: Record<string, unknown> }) => rows().filter((row) => matches(row, where)).length,
  });
  const make = (list: Row[], prefix: string, data: Record<string, unknown>) => {
    const row = { id: `${prefix}-${store.nextId++}`, ...data } as Row;
    list.push(row);
    return row;
  };
  const update = (list: Row[], where: Record<string, unknown>, data: Record<string, unknown>) => {
    const row = list.find((candidate) => matches(candidate, where))!;
    Object.assign(row, data);
    return row;
  };
  const tx = {
    event: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "event-1" ? { id: "event-1" } : null) },
    organization: { findMany: async () => [] },
    constituencySessionSettings: { findUnique: async () => ({ majorFractionFrom: store.majorFractionFrom }) },
    constituencyChurch: {
      ...table(() => store.churches, () => ({ event: { name: "Constituency Session 2027" } })),
      create: async ({ data }: { data: Record<string, unknown> }) => make(store.churches, "church", { memberCount: null, linkTokenHash: null, linkExpiresAt: null, ...data }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => update(store.churches, where, data),
    },
    constituencyChurchSubmission: {
      ...table(() => store.submissions, (row) => ({ church: store.churches.find((church) => church.id === row.churchId) })),
      create: async ({ data }: { data: Record<string, unknown> }) => make(store.submissions, "sub", { status: "SUBMITTED", resolution: null, delegateId: null, submittedAt: new Date("2026-12-12T15:00:00Z"), reviewedAt: null, ...data }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => update(store.submissions, where, data),
      delete: async ({ where }: { where: { id: string } }) => { store.submissions.splice(store.submissions.findIndex((row) => row.id === where.id), 1); },
    },
    constituencyDelegate: {
      ...table(() => store.delegates),
      create: async ({ data }: { data: Record<string, unknown> }) => make(store.delegates, "d", { alternateForId: null, ...data }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => update(store.delegates, where, data),
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { store.audits.push(data); return data; } },
  };
  return { getPrisma: () => ({ ...tx, $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) }) };
});

import { hashOpaqueToken } from "@/modules/access/tokens";
import {
  issueChurchLink,
  listChurchOverview,
  listChurchOwnSubmissions,
  listReview,
  removeForChurch,
  resolveChurchLink,
  reviewSubmission,
  saveChurchMembers,
  submitForChurch,
  turnOffChurchLink,
  updateForChurch,
} from "@/modules/constituency-session/church-repository";

const NOW = new Date("2026-12-12T15:00:00Z");
const person = (over: Record<string, unknown> = {}) => ({ firstName: "Avery", lastName: "Sample", delegateType: "REGULAR" as const, email: "", ...over });
const listedDelegate = (over: Record<string, unknown> = {}) => ({ id: "list-1", eventId: "event-1", firstName: "Avery", lastName: "Sample", normalizedName: "avery sample", churchName: "Maple Grove", normalizedChurch: "maple grove", area: "Area 3", delegateType: "REGULAR", email: null, ...over });

async function churchWithLink(name = "Maple Grove") {
  const { token } = await issueChurchLink("event-1", "admin-1", name, NOW);
  return token;
}

beforeEach(() => {
  store.majorFractionFrom = null;
  store.churches.length = 0;
  store.submissions.length = 0;
  store.delegates.length = 0;
  store.audits.length = 0;
  store.moduleOn = true;
  store.nextId = 1;
});

describe("the church's private link", () => {
  it("stores only a hash of the token, and the token opens exactly that church", async () => {
    const { token, expiresAt } = await issueChurchLink("event-1", "admin-1", "Maple Grove", NOW);
    expect(JSON.stringify(store.churches)).not.toContain(token);
    expect(store.churches[0].linkTokenHash).toBe(hashOpaqueToken(token));
    expect(expiresAt.getTime()).toBe(NOW.getTime() + 60 * 24 * 60 * 60 * 1000);
    expect(await resolveChurchLink(token, NOW)).toMatchObject({ churchName: "Maple Grove", eventId: "event-1" });
  });

  it("answers null alike for an unknown token, an expired link, a replaced link, a turned-off link and a module that is off", async () => {
    const token = await churchWithLink();
    expect(await resolveChurchLink("not-a-token", NOW)).toBeNull();
    expect(await resolveChurchLink("", NOW)).toBeNull();
    expect(await resolveChurchLink(token, new Date(NOW.getTime() + 61 * 24 * 60 * 60 * 1000))).toBeNull();
    store.moduleOn = false;
    expect(await resolveChurchLink(token, NOW)).toBeNull();
    store.moduleOn = true;
    const replacement = await issueChurchLink("event-1", "admin-1", "Maple Grove", NOW);
    expect(await resolveChurchLink(token, NOW)).toBeNull();
    expect(await resolveChurchLink(replacement.token, NOW)).not.toBeNull();
    await turnOffChurchLink("event-1", "admin-1", "maple  grove");
    expect(await resolveChurchLink(replacement.token, NOW)).toBeNull();
  });

  it("makes one setup per church, whatever the case and spacing of its name", async () => {
    await saveChurchMembers("event-1", "admin-1", { churchName: "Maple Grove", memberCount: 80 });
    await issueChurchLink("event-1", "admin-1", "MAPLE  grove", NOW);
    expect(store.churches).toHaveLength(1);
    expect(store.churches[0].memberCount).toBe(80);
  });

  it("refuses to make a link for an event that does not exist", async () => {
    await expect(issueChurchLink("event-9", "admin-1", "Maple Grove", NOW)).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
  });
});

describe("what a church can do through its link", () => {
  it("adds a name that waits, and it is not on the delegate list", async () => {
    const token = await churchWithLink();
    await submitForChurch(token, { ...person(), email: "avery@example.test" }, NOW);
    expect(store.submissions).toHaveLength(1);
    expect(store.submissions[0]).toMatchObject({ status: "SUBMITTED", delegateId: null, churchId: store.churches[0].id });
    expect(store.delegates).toHaveLength(0);
  });

  it("refuses the same person twice, by name or email, but lets a declined name be sent again", async () => {
    const token = await churchWithLink();
    await submitForChurch(token, { ...person(), email: "avery@example.test" }, NOW);
    await expect(submitForChurch(token, person({ email: "" }), NOW)).rejects.toMatchObject({ code: "DUPLICATE_PERSON" });
    await expect(submitForChurch(token, person({ firstName: "Av", email: "avery@example.test" }), NOW)).rejects.toMatchObject({ code: "DUPLICATE_PERSON" });
    store.submissions[0].status = "DECLINED";
    await expect(submitForChurch(token, person(), NOW)).resolves.toBeDefined();
  });

  it("changes and takes back its own waiting names, and nothing once the office has settled them", async () => {
    const token = await churchWithLink();
    const { id } = await submitForChurch(token, person(), NOW);
    await updateForChurch(token, id, person({ firstName: "Avery", lastName: "Samples" }), NOW);
    expect(store.submissions[0].lastName).toBe("Samples");
    store.submissions[0].status = "ACCEPTED";
    await expect(updateForChurch(token, id, person(), NOW)).rejects.toMatchObject({ code: "ALREADY_SETTLED" });
    await expect(removeForChurch(token, id, NOW)).rejects.toMatchObject({ code: "ALREADY_SETTLED" });
    store.submissions[0].status = "SUBMITTED";
    await removeForChurch(token, id, NOW);
    expect(store.submissions).toHaveLength(0);
  });

  it("never reaches another church's names", async () => {
    const mapleToken = await churchWithLink("Maple Grove");
    const elmToken = await churchWithLink("Elm Street");
    const { id } = await submitForChurch(mapleToken, person(), NOW);
    await expect(updateForChurch(elmToken, id, person(), NOW)).rejects.toMatchObject({ code: "SUBMISSION_NOT_FOUND" });
    await expect(removeForChurch(elmToken, id, NOW)).rejects.toMatchObject({ code: "SUBMISSION_NOT_FOUND" });
    expect(await listChurchOwnSubmissions(store.churches[1].id as string)).toEqual([]);
  });

  it("refuses every write on a link that is not live", async () => {
    const token = await churchWithLink();
    await turnOffChurchLink("event-1", "admin-1", "Maple Grove");
    await expect(submitForChurch(token, person(), NOW)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE", status: 404 });
  });

  it("stops at the most one link allows", async () => {
    const token = await churchWithLink();
    for (let index = 0; index < 80; index += 1) await submitForChurch(token, person({ firstName: `Name${index}`, lastName: `Sample${index}` }), NOW);
    await expect(submitForChurch(token, person({ firstName: "One", lastName: "More" }), NOW)).rejects.toMatchObject({ code: "TOO_MANY_SUBMISSIONS" });
  });

  it("writes audit entries with ids and counts and never a name or an email", async () => {
    const token = await churchWithLink();
    const { id } = await submitForChurch(token, { ...person(), email: "avery@example.test" }, NOW);
    await updateForChurch(token, id, person({ firstName: "Averi", email: "averi@example.test" }), NOW);
    await removeForChurch(token, id, NOW);
    const text = JSON.stringify(store.audits);
    for (const secret of ["Avery", "Averi", "Sample", "avery@example.test", "averi@example.test", "Maple Grove"]) expect(text).not.toContain(secret);
    expect(store.audits.map((audit) => audit.action)).toEqual(expect.arrayContaining(["CONSTITUENCY_CHURCH_SUBMITTED", "CONSTITUENCY_CHURCH_SUBMISSION_CHANGED", "CONSTITUENCY_CHURCH_SUBMISSION_REMOVED"]));
  });
});

describe("the secretary's review", () => {
  async function waiting(over: Record<string, unknown> = {}) {
    // A fresh link each time: replacing a church's link is allowed and keeps its setup row.
    const { token } = await issueChurchLink("event-1", "admin-1", "Maple Grove", NOW);
    return submitForChurch(token, person(over), NOW);
  }

  it("adds a name that matches no one as a new delegate of that church, in the church's area", async () => {
    store.delegates.push(listedDelegate({ id: "list-9", firstName: "Casey", lastName: "Other", normalizedName: "casey other" }));
    const { id } = await waiting({ firstName: "Blake", lastName: "Newcomer" });
    const result = await reviewSubmission("event-1", id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW);
    expect(result.status).toBe("ACCEPTED");
    const added = store.delegates.find((row) => row.id === result.delegateId)!;
    expect(added).toMatchObject({ firstName: "Blake", lastName: "Newcomer", churchName: "Maple Grove", delegateType: "REGULAR", area: "Area 3" });
    expect(store.submissions[0]).toMatchObject({ status: "ACCEPTED", resolution: "ADDED", delegateId: added.id, reviewedByUserId: "admin-1" });
  });

  it("puts a match in front of the office and changes nothing by itself", async () => {
    store.delegates.push(listedDelegate({ email: "avery@example.test" }));
    await waiting({ email: "avery@example.test" });
    const review = await listReview("event-1");
    expect(review.waiting).toHaveLength(1);
    expect(review.waiting[0].matches).toEqual([expect.objectContaining({ delegateId: "list-1", reason: "Same name and email address." })]);
    expect(store.delegates).toHaveLength(1);
    expect(store.delegates[0]).toMatchObject({ firstName: "Avery", email: "avery@example.test" });
    expect(store.submissions[0].status).toBe("SUBMITTED");
  });

  it("refuses to add a matching person without the office saying it is a different person, and refuses a made-up match", async () => {
    store.delegates.push(listedDelegate({ email: "avery@example.test" }));
    const { id } = await waiting({ email: "avery@example.test" });
    await expect(reviewSubmission("event-1", id, "admin-1", { decision: "KEEP_LIST_ROW", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "DECISION_NOT_ALLOWED" });
    await expect(reviewSubmission("event-1", id, "admin-1", { decision: "KEEP_LIST_ROW", matchedDelegateId: "list-9" }, NOW)).rejects.toMatchObject({ code: "DECISION_NOT_ALLOWED" });
    // Adding anyway would reuse an email that is already on the list: refused, not quietly dropped.
    await expect(reviewSubmission("event-1", id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "EMAIL_IN_USE" });
    expect(store.delegates).toHaveLength(1);
    expect(store.submissions[0].status).toBe("SUBMITTED");
  });

  it("keeps the list's row untouched on 'same person: keep'", async () => {
    store.delegates.push(listedDelegate({ lastName: "Sample", email: null }));
    const { id } = await waiting();
    const result = await reviewSubmission("event-1", id, "admin-1", { decision: "KEEP_LIST_ROW", matchedDelegateId: "list-1" }, NOW);
    expect(result).toEqual({ status: "ACCEPTED", delegateId: "list-1" });
    expect(store.delegates).toHaveLength(1);
    expect(store.delegates[0]).toMatchObject({ firstName: "Avery", delegateType: "REGULAR", email: null });
    expect(store.submissions[0]).toMatchObject({ resolution: "KEPT_LIST_ROW", delegateId: "list-1" });
  });

  it("on 'same person: update', changes only the name's spelling and the email, never the role, church or area", async () => {
    store.delegates.push(listedDelegate({ delegateType: "AT_LARGE" }));
    const { id } = await waiting({ firstName: "Avery", lastName: "Sample", email: "avery@example.test" });
    await reviewSubmission("event-1", id, "admin-1", { decision: "UPDATE_LIST_ROW", matchedDelegateId: "list-1" }, NOW);
    expect(store.delegates).toHaveLength(1);
    expect(store.delegates[0]).toMatchObject({ email: "avery@example.test", delegateType: "AT_LARGE", churchName: "Maple Grove", area: "Area 3" });
    expect(store.submissions[0].resolution).toBe("UPDATED_LIST_ROW");
  });

  it("adds a matched name as a different person when the office says so and both rows have different emails", async () => {
    store.delegates.push(listedDelegate({ email: "avery@example.test" }));
    const { id } = await waiting({ email: "avery.two@example.test" });
    const result = await reviewSubmission("event-1", id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW);
    expect(store.delegates).toHaveLength(2);
    expect(result.delegateId).not.toBe("list-1");
  });

  it("refuses to add a different person with the same name and church when either row has no email, as the list's own form does", async () => {
    store.delegates.push(listedDelegate({ email: null }));
    const withEmail = await waiting({ email: "avery.two@example.test" });
    await expect(reviewSubmission("event-1", withEmail.id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "NAME_IN_USE", status: 409 });
    await expect(reviewSubmission("event-1", withEmail.id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW)).rejects.toThrow(/already on the list without an email/);
    store.delegates[0].email = "avery@example.test";
    store.submissions.length = 0;
    const withoutEmail = await waiting({ email: "" });
    await expect(reviewSubmission("event-1", withoutEmail.id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "NAME_IN_USE" });
    expect(store.delegates).toHaveLength(1);
    expect(store.submissions[0].status).toBe("SUBMITTED");
  });

  it("refuses 'same person: update' when the new spelling is the name of another row of the church that has no email", async () => {
    store.delegates.push(listedDelegate({ id: "list-1", firstName: "Avry", normalizedName: "avry sample", email: "avry@example.test" }));
    store.delegates.push(listedDelegate({ id: "list-2", firstName: "Avery", normalizedName: "avery sample", email: null }));
    const { id } = await waiting({ firstName: "Avery", lastName: "Sample", email: "avry@example.test" });
    await expect(reviewSubmission("event-1", id, "admin-1", { decision: "UPDATE_LIST_ROW", matchedDelegateId: "list-1" }, NOW)).rejects.toMatchObject({ code: "NAME_IN_USE" });
    expect(store.delegates[0]).toMatchObject({ firstName: "Avry" });
    expect(store.submissions[0].status).toBe("SUBMITTED");
  });

  it("declines without touching the list, and a settled submission cannot be settled again", async () => {
    const { id } = await waiting();
    expect((await reviewSubmission("event-1", id, "admin-1", { decision: "DECLINE", matchedDelegateId: null }, NOW)).status).toBe("DECLINED");
    expect(store.delegates).toHaveLength(0);
    await expect(reviewSubmission("event-1", id, "admin-1", { decision: "ADD_NEW", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "ALREADY_SETTLED" });
    await expect(reviewSubmission("event-2", id, "admin-1", { decision: "DECLINE", matchedDelegateId: null }, NOW)).rejects.toMatchObject({ code: "SUBMISSION_NOT_FOUND" });
  });

  it("records the decision in the audit log with ids only", async () => {
    store.delegates.push(listedDelegate({ email: "avery@example.test" }));
    const { id } = await waiting({ email: "avery@example.test" });
    await reviewSubmission("event-1", id, "admin-1", { decision: "KEEP_LIST_ROW", matchedDelegateId: "list-1" }, NOW);
    const audit = store.audits.find((entry) => entry.action === "CONSTITUENCY_CHURCH_SUBMISSION_ACCEPTED")!;
    expect(audit).toMatchObject({ actorUserId: "admin-1", metadata: { submissionId: id, decision: "KEEP_LIST_ROW", delegateId: "list-1", hadMatch: true } });
    for (const secret of ["Avery", "Sample", "avery@example.test", "Maple Grove"]) expect(JSON.stringify(store.audits)).not.toContain(secret);
  });
});

describe("church setup and allotment", () => {
  it("counts the list's regular delegates and waiting ones, without counting a waiting regular who is already listed", async () => {
    await saveChurchMembers("event-1", "admin-1", { churchName: "Maple Grove", memberCount: 30 });
    store.delegates.push(listedDelegate(), listedDelegate({ id: "list-2", firstName: "Blake", normalizedName: "blake sample" }));
    const token = await churchWithLink();
    await submitForChurch(token, person(), NOW);
    await submitForChurch(token, person({ firstName: "Casey", lastName: "Newcomer" }), NOW);
    await submitForChurch(token, person({ firstName: "Dana", lastName: "Alternate", delegateType: "ALTERNATE" }), NOW);
    const [row] = await listChurchOverview("event-1");
    expect(row).toMatchObject({ churchName: "Maple Grove", memberCount: 30, listRegular: 2, waitingRegular: 1, waiting: 3, link: { active: true } });
    expect(row.allotment).toMatchObject({ allotted: 2, regular: 3, over: true });
    const review = await listReview("event-1");
    expect(review.waiting.every((entry) => entry.allotment.over)).toBe(true);
  });

  it("adds a delegate for a leftover only once the conference sets the rule", async () => {
    await saveChurchMembers("event-1", "admin-1", { churchName: "Maple Grove", memberCount: 38 });
    store.delegates.push(listedDelegate());
    const token = await churchWithLink();
    await submitForChurch(token, person({ firstName: "Casey", lastName: "Newcomer" }), NOW);
    expect((await listChurchOverview("event-1"))[0].allotment).toMatchObject({ allotted: 2, regular: 2 });
    expect((await resolveChurchLink(token, NOW))?.majorFractionFrom).toBeNull();
    store.majorFractionFrom = 13;
    expect((await listChurchOverview("event-1"))[0].allotment).toMatchObject({ allotted: 3 });
    expect((await listReview("event-1")).waiting[0].allotment).toMatchObject({ allotted: 3 });
    expect((await resolveChurchLink(token, NOW))?.majorFractionFrom).toBe(13);
  });

  it("shows a church with delegates on the list but no setup yet, with the allotment not worked out", async () => {
    store.delegates.push(listedDelegate());
    const [row] = await listChurchOverview("event-1");
    expect(row).toMatchObject({ churchId: null, memberCount: null, listRegular: 1 });
    expect(row.allotment.allotted).toBeNull();
    expect(row.link.active).toBe(false);
  });
});
