import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The delegate repository (#2047, slice 1) against an in-memory stand-in for the delegate table: a preview saves nothing,
 * a confirm saves exactly what was previewed, a second import of the same file adds no duplicate, and no audit entry carries a
 * name or an email. Synthetic data only.
 */
const store = vi.hoisted(() => ({
  delegates: [] as Array<Record<string, unknown> & { id: string }>,
  audits: [] as Array<Record<string, unknown>>,
  churches: [] as Array<{ id: string; normalizedName: string }>,
  nextId: 1,
  writes: 0,
  statements: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (expected !== null && typeof expected === "object" && "not" in (expected as object)) return row[key] !== (expected as { not: unknown }).not;
      if (expected !== null && typeof expected === "object" && "in" in (expected as object)) return (expected as { in: unknown[] }).in.includes(row[key]);
      return (row[key] ?? null) === expected;
    });
  const withRelations = (row: Record<string, unknown> & { id: string }) => {
    const target = store.delegates.find((other) => other.id === row.alternateForId);
    return { ...row, alternateFor: target ? { firstName: target.firstName, lastName: target.lastName } : null };
  };
  const tx = {
    event: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "event-1" ? { id: "event-1" } : null) },
    organization: { findMany: async () => store.churches },
    constituencyDelegate: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => store.delegates.filter((row) => matches(row, where)).map(withRelations),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = store.delegates.find((candidate) => matches(candidate, where));
        return row ? withRelations(row) : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.writes += 1;
        const email = data.email as string | null | undefined;
        if (email && store.delegates.some((row) => row.eventId === data.eventId && row.email === email)) throw Object.assign(new Error("unique"), { code: "P2002" });
        const row = { id: `d-${store.nextId++}`, alternateForId: null, ...data };
        store.delegates.push(row);
        return { id: row.id };
      },
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        store.writes += 1;
        store.statements += 1;
        for (const item of data) store.delegates.push({ alternateForId: null, ...item } as never);
        return { count: data.length };
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        store.writes += 1;
        store.statements += 1;
        const rows = store.delegates.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        store.statements += 1;
        store.writes += 1;
        Object.assign(store.delegates.find((row) => row.id === where.id)!, data);
        return {};
      },
      delete: async ({ where }: { where: { id: string } }) => {
        store.writes += 1;
        store.delegates = store.delegates.filter((row) => row.id !== where.id);
        for (const row of store.delegates) if (row.alternateForId === where.id) row.alternateForId = null;
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { store.audits.push(data); return data; } },
  };
  return { getPrisma: () => ({ ...tx, $transaction: async (work: (client: typeof tx) => unknown) => work(tx) }) };
});

import { ConstituencyError } from "@/modules/constituency-session/access";
import { delegateFormSchema } from "@/modules/constituency-session/domain";
import {
  auditDelegateExport,
  confirmDelegateImport,
  createDelegate,
  listDelegates,
  previewDelegateImport,
  removeDelegate,
  updateDelegate,
} from "@/modules/constituency-session/repository";

const CSV = [
  "name,church,area,type,email,alternate for",
  "Avery Sample,Maple Grove,North,regular,avery@example.test,",
  "Blake Sample,Maple Grove,North,regular,,",
  "Casey Placeholder,Maple Grove,North,alternate,,Blake Sample",
  "Drew Example,Elm Street,South,at large,drew@example.test,",
  "Bad Row,,South,regular,,",
].join("\n");

const form = (overrides: Record<string, unknown> = {}) => delegateFormSchema.parse({ firstName: "Eli", lastName: "Synthetic", churchName: "Maple Grove", delegateType: "REGULAR", ...overrides });
const auditText = () => JSON.stringify(store.audits);

beforeEach(() => {
  store.delegates = [];
  store.audits = [];
  store.churches = [{ id: "org-maple", normalizedName: "maple grove" }];
  store.nextId = 1;
  store.writes = 0;
  store.statements = 0;
});

describe("the import preview (#2047)", () => {
  it("reports counts and saves nothing", async () => {
    const preview = await previewDelegateImport("event-1", CSV);
    expect(preview.counts).toEqual({ NEW: 4, UPDATED: 0, UNCHANGED: 0, PROBLEM: 1 });
    expect(preview.rows.find((row) => row.status === "PROBLEM")?.reasons).toEqual(["Needs a church."]);
    expect(store.delegates).toHaveLength(0);
    expect(store.writes).toBe(0);
    expect(store.audits).toHaveLength(0);
  });

  it("refuses an unreadable file in plain words", async () => {
    await expect(previewDelegateImport("event-1", "name,area\nA B,N\n")).rejects.toMatchObject({ code: "INVALID_IMPORT", status: 400 });
    await expect(previewDelegateImport("missing", CSV)).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
  });
});

describe("confirming an import (#2047)", () => {
  it("saves what was previewed, links churches and alternates, and audits counts only", async () => {
    const preview = await previewDelegateImport("event-1", CSV);
    const result = await confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: preview.digest });
    expect(result).toMatchObject({ created: 4, updated: 0, unchanged: 0, skipped: 1 });
    const listed = await listDelegates("event-1");
    expect(listed).toHaveLength(4);
    const casey = listed.find((row) => row.firstName === "Casey")!;
    expect(casey.alternateForName).toBe("Blake Sample");
    expect(listed.find((row) => row.firstName === "Avery")!.churchLinked).toBe(true);
    expect(listed.find((row) => row.firstName === "Drew")!.churchLinked).toBe(false);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({ action: "CONSTITUENCY_DELEGATES_IMPORTED", eventId: "event-1", actorUserId: "admin-1" });
  });

  it("does not duplicate on a second import, and says there is nothing to do", async () => {
    const first = await previewDelegateImport("event-1", CSV);
    await confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: first.digest });
    const again = await previewDelegateImport("event-1", CSV);
    expect(again.counts).toEqual({ NEW: 0, UPDATED: 0, UNCHANGED: 4, PROBLEM: 1 });
    await expect(confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: again.digest })).rejects.toMatchObject({ code: "NOTHING_TO_IMPORT" });
    expect(await listDelegates("event-1")).toHaveLength(4);
  });

  it("updates a matched delegate instead of adding one", async () => {
    const first = await previewDelegateImport("event-1", CSV);
    await confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: first.digest });
    const changed = CSV.replace("Avery Sample,Maple Grove,North,regular,avery@example.test", "Avery Sample,Maple Grove,East,at large,avery@example.test");
    const preview = await previewDelegateImport("event-1", changed);
    expect(preview.counts).toMatchObject({ NEW: 0, UPDATED: 1, UNCHANGED: 3 });
    const result = await confirmDelegateImport("event-1", "admin-1", { csv: changed, digest: preview.digest });
    expect(result).toMatchObject({ created: 0, updated: 1 });
    const avery = (await listDelegates("event-1")).find((row) => row.firstName === "Avery")!;
    expect(avery).toMatchObject({ area: "East", delegateType: "AT_LARGE" });
    expect(await listDelegates("event-1")).toHaveLength(4);
  });

  it("refuses to save when the list changed after the preview", async () => {
    const preview = await previewDelegateImport("event-1", CSV);
    await createDelegate("event-1", "admin-1", form({ firstName: "Blake", lastName: "Sample" }));
    await expect(confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: preview.digest })).rejects.toMatchObject({ code: "PREVIEW_CHANGED", status: 409 });
    expect(await listDelegates("event-1")).toHaveLength(1);
  });

  it("never writes a name or an email into an audit entry", async () => {
    const preview = await previewDelegateImport("event-1", CSV);
    await confirmDelegateImport("event-1", "admin-1", { csv: CSV, digest: preview.digest });
    const added = await createDelegate("event-1", "admin-1", form({ email: "eli@example.test" }));
    await updateDelegate("event-1", added.id, "admin-1", form({ firstName: "Elias", lastName: "Renamed", email: "eli@example.test" }));
    await removeDelegate("event-1", added.id, "admin-1");
    await auditDelegateExport("event-1", "admin-1", 4);
    expect(store.audits.map((entry) => entry.action)).toEqual([
      "CONSTITUENCY_DELEGATES_IMPORTED",
      "CONSTITUENCY_DELEGATE_ADDED",
      "CONSTITUENCY_DELEGATE_UPDATED",
      "CONSTITUENCY_DELEGATE_REMOVED",
      "CONSTITUENCY_DELEGATES_EXPORTED",
    ]);
    const text = auditText();
    for (const secret of ["Avery", "Sample", "Casey", "Placeholder", "Drew", "Example", "Eli", "Elias", "Renamed", "Synthetic", "example.test", "Maple Grove"]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("one delegate by hand (#2047)", () => {
  it("adds, edits and removes, each audited", async () => {
    const { id } = await createDelegate("event-1", "admin-1", form());
    expect((await listDelegates("event-1"))[0]).toMatchObject({ firstName: "Eli", churchLinked: true });
    await updateDelegate("event-1", id, "admin-1", form({ area: "West" }));
    expect((await listDelegates("event-1"))[0].area).toBe("West");
    await removeDelegate("event-1", id, "admin-1");
    expect(await listDelegates("event-1")).toHaveLength(0);
    expect(store.audits.map((entry) => entry.action)).toEqual(["CONSTITUENCY_DELEGATE_ADDED", "CONSTITUENCY_DELEGATE_UPDATED", "CONSTITUENCY_DELEGATE_REMOVED"]);
  });

  it("refuses the same email, and the same name and church, with a plain reason", async () => {
    await createDelegate("event-1", "admin-1", form({ email: "eli@example.test" }));
    await expect(createDelegate("event-1", "admin-1", form({ firstName: "Other", email: "ELI@example.test" }))).rejects.toMatchObject({ code: "EMAIL_IN_USE", status: 409 });
    await expect(createDelegate("event-1", "admin-1", form({ email: "" }))).rejects.toMatchObject({ code: "NAME_IN_USE" });
    expect(await listDelegates("event-1")).toHaveLength(1);
    // Two people who share a name and church are kept apart by their own emails, the same way an import keeps them apart.
    await createDelegate("event-1", "admin-1", form({ email: "second@example.test" }));
    expect(await listDelegates("event-1")).toHaveLength(2);
  });

  it("only lets an alternate stand in for a regular delegate of the same church", async () => {
    const regular = await createDelegate("event-1", "admin-1", form());
    const otherChurch = await createDelegate("event-1", "admin-1", form({ firstName: "Far", churchName: "Elm Street" }));
    await expect(createDelegate("event-1", "admin-1", form({ firstName: "Alt", delegateType: "ALTERNATE", alternateForId: otherChurch.id }))).rejects.toMatchObject({ code: "INVALID_ALTERNATE" });
    await expect(createDelegate("event-1", "admin-1", form({ firstName: "Alt", delegateType: "ALTERNATE", alternateForId: "nobody" }))).rejects.toMatchObject({ code: "INVALID_ALTERNATE" });
    const alternate = await createDelegate("event-1", "admin-1", form({ firstName: "Alt", delegateType: "ALTERNATE", alternateForId: regular.id }));
    await expect(updateDelegate("event-1", alternate.id, "admin-1", form({ firstName: "Alt", delegateType: "ALTERNATE", alternateForId: alternate.id }))).rejects.toMatchObject({ code: "INVALID_ALTERNATE" });
    expect((await listDelegates("event-1")).find((row) => row.firstName === "Alt")?.alternateForName).toBe("Eli Synthetic");
  });

  it("answers not found for a delegate that is not on this event's list", async () => {
    await expect(updateDelegate("event-1", "nope", "admin-1", form())).rejects.toBeInstanceOf(ConstituencyError);
    await expect(removeDelegate("event-1", "nope", "admin-1")).rejects.toMatchObject({ code: "DELEGATE_NOT_FOUND", status: 404 });
  });

  it("links no church when two churches share a name", async () => {
    store.churches = [{ id: "a", normalizedName: "maple grove" }, { id: "b", normalizedName: "maple grove" }];
    await createDelegate("event-1", "admin-1", form());
    expect((await listDelegates("event-1"))[0].churchLinked).toBe(false);
  });
});

describe("alternates and a changed regular delegate (#2047)", () => {
  it("clears the links to a regular delegate who stops being one, or moves church", async () => {
    const regular = await createDelegate("event-1", "admin-1", form({ firstName: "Ann", lastName: "Alpha" }));
    await createDelegate("event-1", "admin-1", form({ firstName: "Bo", lastName: "Beta", delegateType: "ALTERNATE", alternateForId: regular.id }));
    const kept = await updateDelegate("event-1", regular.id, "admin-1", form({ firstName: "Ann", lastName: "Alpha", area: "West" }));
    expect(kept.clearedAlternates).toBe(0);
    expect((await listDelegates("event-1")).find((row) => row.firstName === "Bo")?.alternateForName).toBe("Ann Alpha");
    const stood = await updateDelegate("event-1", regular.id, "admin-1", form({ firstName: "Ann", lastName: "Alpha", delegateType: "AT_LARGE" }));
    expect(stood.clearedAlternates).toBe(1);
    expect((await listDelegates("event-1")).find((row) => row.firstName === "Bo")?.alternateForId).toBeNull();

    const other = await createDelegate("event-1", "admin-1", form({ firstName: "Cy", lastName: "Gamma" }));
    await createDelegate("event-1", "admin-1", form({ firstName: "Di", lastName: "Delta", delegateType: "ALTERNATE", alternateForId: other.id }));
    const moved = await updateDelegate("event-1", other.id, "admin-1", form({ firstName: "Cy", lastName: "Gamma", churchName: "Elm Street" }));
    expect(moved.clearedAlternates).toBe(1);
    expect((await listDelegates("event-1")).find((row) => row.firstName === "Di")?.alternateForId).toBeNull();
  });

  it("clears check-in seat pairings when a regular delegate or an alternate stops fitting, and counts them", async () => {
    const regular = await createDelegate("event-1", "admin-1", form({ firstName: "Ann", lastName: "Alpha" }));
    const alt = await createDelegate("event-1", "admin-1", form({ firstName: "Bo", lastName: "Beta", delegateType: "ALTERNATE" }));
    const pair = () => { Object.assign(store.delegates.find((row) => row.id === alt.id)!, { standsInForId: regular.id }); };
    const pairing = () => store.delegates.find((row) => row.id === alt.id)!.standsInForId;
    pair();
    await updateDelegate("event-1", regular.id, "admin-1", form({ firstName: "Ann", lastName: "Alpha", area: "West" }));
    expect(pairing()).toBe(regular.id);
    await updateDelegate("event-1", regular.id, "admin-1", form({ firstName: "Ann", lastName: "Alpha", delegateType: "AT_LARGE" }));
    expect(pairing()).toBeNull();
    expect(store.audits.at(-1)).toMatchObject({ metadata: { clearedSeatPairings: 1 } });
    await updateDelegate("event-1", regular.id, "admin-1", form({ firstName: "Ann", lastName: "Alpha" }));
    pair();
    await updateDelegate("event-1", alt.id, "admin-1", form({ firstName: "Bo", lastName: "Beta", delegateType: "ALTERNATE", churchName: "Elm Street" }));
    expect(pairing()).toBeNull();
    expect(store.audits.at(-1)).toMatchObject({ metadata: { clearedSeatPairings: 1 } });
    expect(auditText()).not.toMatch(/Ann|Bo|Beta|Alpha/);
  });

  it("clears seat pairings on the import update path too", async () => {
    const first = "name,church,area,type,email,alternate for\nAnn Alpha,Maple Grove,N,regular,,\nBo Beta,Maple Grove,N,alternate,,Ann Alpha";
    await confirmDelegateImport("event-1", "admin-1", { csv: first, digest: (await previewDelegateImport("event-1", first)).digest });
    const ann = store.delegates.find((row) => row.firstName === "Ann")!;
    const bo = store.delegates.find((row) => row.firstName === "Bo")!;
    bo.standsInForId = ann.id;
    const changed = first.replace("Ann Alpha,Maple Grove,N,regular", "Ann Alpha,Maple Grove,N,at large");
    const result = await confirmDelegateImport("event-1", "admin-1", { csv: changed, digest: (await previewDelegateImport("event-1", changed)).digest });
    expect(result).toMatchObject({ clearedSeatPairings: 1 });
    expect(bo.standsInForId).toBeNull();
    expect(store.audits.at(-1)).toMatchObject({ metadata: { clearedSeatPairings: 1 } });
  });

  it("clears the link of an alternate whose regular delegate an import turns into something else", async () => {
    const first = "name,church,area,type,email,alternate for\nAnn Alpha,Maple Grove,N,regular,,\nBo Beta,Maple Grove,N,alternate,,Ann Alpha";
    await confirmDelegateImport("event-1", "admin-1", { csv: first, digest: (await previewDelegateImport("event-1", first)).digest });
    const changed = first.replace("Ann Alpha,Maple Grove,N,regular", "Ann Alpha,Maple Grove,N,at large");
    await confirmDelegateImport("event-1", "admin-1", { csv: changed, digest: (await previewDelegateImport("event-1", changed)).digest });
    expect((await listDelegates("event-1")).find((row) => row.firstName === "Bo")?.alternateForId).toBeNull();
  });
});

describe("a large import (#2047)", () => {
  it("saves 1,500 rows in a handful of statements, with links to rows made in the same file", async () => {
    const lines = ["name,church,area,type,email,alternate for"];
    for (let index = 0; index < 750; index += 1) lines.push(`Person${index} Regular,Maple Grove,N,regular,,`);
    for (let index = 0; index < 750; index += 1) lines.push(`Person${index} Spare,Maple Grove,N,alternate,,Person${index % 5} Regular`);
    const csv = lines.join("\n");
    const preview = await previewDelegateImport("event-1", csv);
    expect(preview.counts.NEW).toBe(1_500);
    store.statements = 0;
    await confirmDelegateImport("event-1", "admin-1", { csv, digest: preview.digest });
    expect(store.statements).toBeLessThan(20);
    const listed = await listDelegates("event-1");
    expect(listed).toHaveLength(1_500);
    expect(listed.find((row) => row.firstName === "Person7" && row.lastName === "Spare")?.alternateForName).toBe("Person2 Regular");
  });
});
