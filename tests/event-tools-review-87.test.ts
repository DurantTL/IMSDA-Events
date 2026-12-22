import { beforeEach, describe, expect, it, vi } from "vitest";

/** Attendee event tools (#87): anonymization across merges, staff changes, crowd limits and copied events. Synthetic data only. */

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  exhibitor: { findFirst: vi.fn(), update: vi.fn() },
  exhibitorContact: { deleteMany: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
  eventModule: { findMany: vi.fn(), createMany: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: vi.fn(async () => true) }));

import { copyEventModules } from "@/modules/event-modules/defaults";
import { updateExhibitor } from "@/modules/exhibitor-leads/staff-repository";
import { clearExhibitorLeadsForPerson } from "@/modules/exhibitor-leads/anonymize";
import { loadPersonIdentity } from "@/modules/people/person-tree";

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.user.findUnique.mockResolvedValue({ email: "Staff@example.org" });
});

describe("anonymizing across a merge", () => {
  it("covers every record, account and email, and keeps an earlier withdrawal time", async () => {
    const merge = { primaryPersonId: "kept", secondaryPersonId: "old" };
    const tx = {
      personMerge: { findMany: vi.fn(async ({ where }: { where: { secondaryPersonId?: { in: string[] }; primaryPersonId?: { in: string[] } } }) => (
        where.secondaryPersonId ? (where.secondaryPersonId.in.includes("old") ? [merge] : []) : (where.primaryPersonId!.in.includes("kept") ? [merge] : [])
      )) },
      person: { findMany: vi.fn(async () => [{ firstName: "Avery", lastName: "Sample", normalizedEmail: "kept@example.org" }, { firstName: "Avery", lastName: "Sample", normalizedEmail: "old@example.org" }]) },
      attendeeAccount: { findMany: vi.fn(async () => [{ id: "acct-1", email: "sign-in@example.org", firstName: "Avery", lastName: "Sample", displayName: "", personLink: { personId: "old" } }]) },
      exhibitorContact: { deleteMany: vi.fn() },
      exhibitorLead: { updateMany: vi.fn() },
      $executeRaw: vi.fn(),
    };
    const now = new Date("2027-01-02T00:00:00Z");
    await clearExhibitorLeadsForPerson(tx as never, "old", now);
    expect(tx.$executeRaw.mock.calls[0]![1]).toBe("exhibitor-share:acct-1");
    expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.exhibitorLead.updateMany.mock.invocationCallOrder[0]!);
    const theirs = [{ personId: { in: ["kept", "old"] } }, { attendeeAccountId: { in: ["acct-1"] } }];
    expect(tx.exhibitorContact.deleteMany).toHaveBeenCalledWith({ where: { email: { in: ["kept@example.org", "old@example.org", "sign-in@example.org"] } } });
    expect(tx.exhibitorLead.updateMany.mock.calls[0]![0]).toEqual({ where: { OR: theirs, withdrawnAt: null }, data: { withdrawnAt: now } });
    expect(tx.exhibitorLead.updateMany.mock.calls[1]![0].where).toEqual({ OR: theirs });
    expect(tx.exhibitorLead.updateMany.mock.calls[1]![0].data).not.toHaveProperty("withdrawnAt");
  });
});

describe("whose records anonymizing clears", () => {
  it("leaves a relative on the same email alone, and takes an unlinked account only when the name matches too", async () => {
    const account = (id: string, email: string, firstName: string, linkedTo: string | null) => ({ id, email, firstName, lastName: "Sample", displayName: "", personLink: linkedTo ? { personId: linkedTo } : null });
    const tx = {
      personMerge: { findMany: vi.fn(async () => []) },
      person: { findMany: vi.fn(async () => [{ firstName: "Avery", lastName: "Sample", normalizedEmail: "family@example.org" }]) },
      attendeeAccount: { findMany: vi.fn(async () => [account("linked-relative", "family@example.org", "Avery", "relative")]) },
    };
    await expect(loadPersonIdentity(tx as never, "avery")).resolves.toEqual({ personIds: ["avery"], accountIds: [], emails: [] });
    tx.attendeeAccount.findMany.mockResolvedValue([account("unlinked-relative", "family@example.org", "Riley", null)]);
    await expect(loadPersonIdentity(tx as never, "avery")).resolves.toEqual({ personIds: ["avery"], accountIds: [], emails: [] });
    tx.attendeeAccount.findMany.mockResolvedValue([account("own", "family@example.org", " avery ", null)]);
    await expect(loadPersonIdentity(tx as never, "avery")).resolves.toEqual({ personIds: ["avery"], accountIds: ["own"], emails: ["family@example.org"] });
  });
});

describe("changing an exhibitor", () => {
  const found = (leads: number) => ({ id: "exh-1", name: "Sample Books", contacts: [{ id: "c-1", email: "one@example.org" }], _count: { leads } });

  it("refuses a rename once cards are shared, and allows the same name", async () => {
    db.exhibitor.findFirst.mockResolvedValue(found(1));
    await expect(updateExhibitor("event-1", "exh-1", "usr-1", { name: "Other Name" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.exhibitor.update).not.toHaveBeenCalled();
    await updateExhibitor("event-1", "exh-1", "usr-1", { name: "Sample Books", isActive: false });
    expect(db.exhibitor.update).toHaveBeenCalled();
  });

  it("audits which contacts changed, and whether staff added their own address, without any address", async () => {
    db.exhibitor.findFirst.mockResolvedValue(found(0));
    db.exhibitorContact.findMany.mockResolvedValue([{ id: "c-2", email: "staff@example.org" }]);
    await updateExhibitor("event-1", "exh-1", "usr-1", { contactEmails: ["staff@example.org"] });
    expect(audit.mock.calls[0]![0].metadata).toMatchObject({ addedContactIds: ["c-2"], removedContactIds: ["c-1"], actorAddedSelf: true });
    expect(JSON.stringify(audit.mock.calls)).not.toContain("@");
  });
});

describe("copying an event", () => {
  it("leaves the attendee sharing tools off", async () => {
    db.eventModule.findMany.mockResolvedValue([{ moduleKey: "exhibitor-leads" }, { moduleKey: "networking" }]);
    await expect(copyEventModules(db as never, "source", "copy")).resolves.toBe(0);
    expect(db.eventModule.createMany).not.toHaveBeenCalled();
  });
});

describe("crowd limits", () => {
  it("lets a crowd share one address while each account stays small, and keeps withdrawal separate", async () => {
    const source = (await import("node:fs")).readFileSync("modules/rate-limit/service.ts", "utf8");
    for (const tool of ["exhibitorBudgets", "networkingBudgets"]) {
      const block = source.slice(source.indexOf(`const ${tool} = {`), source.indexOf("} as const;", source.indexOf(`const ${tool} = {`)));
      expect(block).toContain("withdraw: {");
      for (const [, client, account] of block.matchAll(/client: (\d+), account: (\d+)/g)) {
        expect(Number(client)).toBeGreaterThanOrEqual(Number(account) * 10);
      }
    }
  });
});
