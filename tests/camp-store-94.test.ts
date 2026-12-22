import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  moduleOn: true,
  items: [] as Array<Record<string, unknown>>,
  movements: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  variants: [] as Array<Record<string, unknown>>,
}));
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), findActiveMembership: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Row) => { db.audits.push(entry); } }));
vi.mock("@/lib/prisma", () => {
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => (typeof value === "object" && value !== null ? true : row[key] === value));
  const client = {
    eventModule: { findUnique: async () => (db.moduleOn ? { id: "m1" } : null) },
    campStoreItem: {
      findFirst: async ({ where }: { where: Row }) => db.items.find((row) => matches(row, where)) ?? null,
      findMany: async ({ where }: { where: Row }) => db.items.filter((row) => matches(row, where)),
      create: async ({ data }: { data: Row }) => {
        const row = { id: `item-${db.items.length + 1}`, onHand: 0, isArchived: false, merchandiseVariantId: null, sku: null, lowStockLevel: null, ...data };
        db.items.push(row);
        return row;
      },
      createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
        const fresh = data.filter((entry) => !(skipDuplicates && db.items.some((row) => row.eventId === entry.eventId && row.merchandiseVariantId === entry.merchandiseVariantId)));
        for (const entry of fresh) db.items.push({ id: `item-${db.items.length + 1}`, onHand: 0, isArchived: false, lowStockLevel: null, ...entry });
        return { count: fresh.length };
      },
      // A new object, as the database returns: the row read before the update keeps its old values.
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const index = db.items.findIndex((row) => row.id === where.id);
        return (db.items[index] = { ...db.items[index], ...data });
      },
    },
    campStoreStockMovement: {
      findUnique: async ({ where }: { where: { eventId_clientRequestId: Row } }) => db.movements.find((row) => matches(row, where.eventId_clientRequestId)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const row = { id: `move-${db.movements.length + 1}`, createdAt: new Date("2026-06-01T12:00:00Z"), ...data };
        db.movements.push(row);
        return row;
      },
      findMany: async ({ where }: { where: Row }) => db.movements.filter((row) => matches(row, where)),
    },
    merchandiseProduct: { findMany: async () => [] },
    merchandiseProductVariant: {
      findMany: async ({ where }: { where: { id: { in: string[] }; product: { eventId: string } } }) =>
        db.variants.filter((variant) => where.id.in.includes(variant.id as string) && (variant.product as Row).eventId === where.product.eventId),
    },
    user: { findMany: async () => [{ id: "u1", displayName: "Staff Sample" }] },
    $queryRaw: async () => [],
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { GET as listStore, POST as addItem } from "@/app/api/events/[eventId]/camp-store/route";
import { PATCH as editItem } from "@/app/api/events/[eventId]/camp-store/[itemId]/route";
import { GET as getHistory, POST as addMovement } from "@/app/api/events/[eventId]/camp-store/[itemId]/movements/route";
import { POST as importItems } from "@/app/api/events/[eventId]/camp-store/import/route";
import { GET as exportCsv } from "@/app/api/events/[eventId]/camp-store/export/route";
import { isLowStock, stockCsv, stockStatusLabel } from "@/modules/camp-store/domain";
import type { MembershipLookup } from "@/modules/access/authorization";

const as = (role: string | null) => mocks.findActiveMembership.mockImplementation((async () => (role ? { eventId: "event-1", userId: "u1", role, status: "ACTIVE", permissions: [] } : null)) as unknown as MembershipLookup);
const eventCtx = { params: Promise.resolve({ eventId: "event-1" }) };
const itemCtx = (itemId: string, eventId = "event-1") => ({ params: Promise.resolve({ eventId, itemId }) });
const get = () => new Request("https://events.imsda.test/x");
const send = (body: unknown, method = "POST") => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const item = { name: "Camp mug", category: "Souvenirs", priceCents: 850, taxable: false, sku: "", lowStockLevel: 2 };
const move = (type: string, quantity: number, clientRequestId: string, reason = "") => ({ type, quantity, clientRequestId, reason });

async function newItem() {
  const response = await addItem(send(item), eventCtx);
  return (await response.json() as { item: { id: string } }).item.id;
}

beforeEach(() => {
  db.moduleOn = true;
  db.items.length = 0;
  db.movements.length = 0;
  db.audits.length = 0;
  db.variants.length = 0;
  db.variants.push(
    { id: "variant-1", label: "L".repeat(100), sku: "S".repeat(100), product: { name: "P".repeat(160), eventId: "event-1" }, availability: [{ priceCents: 100_000_000, taxTreatment: "TAXABLE" }] },
    { id: "variant-2", label: "Small", sku: null, product: { name: "Shirt", eventId: "event-1" }, availability: [{ priceCents: 1200, taxTreatment: "TAX_EXEMPT" }] },
    { id: "variant-other", label: "Small", sku: null, product: { name: "Hat", eventId: "event-2" }, availability: [{ priceCents: 900, taxTreatment: "TAXABLE" }] },
  );
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", email: "u@example.org", displayName: "Staff Sample", globalRole: null } });
  as("EVENT_ADMIN");
});

const everyRoute = () => Promise.all([
  listStore(get(), eventCtx),
  addItem(send(item), eventCtx),
  editItem(send({ ...item, isArchived: true }, "PATCH"), itemCtx("item-1")),
  getHistory(get(), itemCtx("item-1")),
  addMovement(send(move("RECEIVED", 5, "request-0001")), itemCtx("item-1")),
  importItems(send({ variantIds: ["variant-1"] }), eventCtx),
  exportCsv(get(), eventCtx),
]);

describe("camp store permissions and module switch (#94)", () => {
  it("refuses staff without CONFIGURE_EVENT on every route and writes nothing", async () => {
    for (const role of ["REGISTRATION_MANAGER", "CHECK_IN_STAFF", null]) {
      as(role);
      expect((await everyRoute()).map((response) => response.status)).toEqual(Array(7).fill(403));
    }
    expect([db.items.length, db.movements.length, db.audits.length]).toEqual([0, 0, 0]);
  });

  it("refuses every route while the module is off, and keeps the data", async () => {
    await newItem();
    db.moduleOn = false;
    const responses = await everyRoute();
    expect(responses.map((response) => response.status)).toEqual(Array(7).fill(409));
    expect(await responses[0]!.json()).toMatchObject({ error: "OFF" });
    expect([db.items.length, db.movements.length]).toEqual([1, 0]);
  });

  it("does not reach another event's item", async () => {
    const id = await newItem();
    expect((await addMovement(send(move("RECEIVED", 1, "request-0001")), itemCtx(id, "event-2"))).status).toBe(404);
    expect((await getHistory(get(), itemCtx(id, "event-2"))).status).toBe(404);
    expect(db.movements).toHaveLength(0);
  });
});

describe("camp store stock ledger (#94)", () => {
  it("derives the count from each movement and records the evidence", async () => {
    const id = await newItem();
    for (const body of [move("RECEIVED", 10, "request-0001"), move("DAMAGED_LOST", 3, "request-0002"), move("COUNT_CORRECTION", 5, "request-0003"), move("ADJUSTMENT", -1, "request-0004", "Display sample")]) {
      expect((await addMovement(send(body), itemCtx(id))).status).toBe(201);
    }
    expect(db.items[0]!.onHand).toBe(4);
    expect(db.movements.map((row) => [row.type, row.quantityDelta, row.balanceAfter])).toEqual([["RECEIVED", 10, 10], ["DAMAGED_LOST", -3, 7], ["COUNT_CORRECTION", -2, 5], ["ADJUSTMENT", -1, 4]]);
    expect(JSON.stringify(db.audits)).not.toContain("Display sample");
  });

  it("never goes below zero", async () => {
    const id = await newItem();
    await addMovement(send(move("RECEIVED", 2, "request-0001")), itemCtx(id));
    for (const body of [move("DAMAGED_LOST", 3, "request-0002"), move("ADJUSTMENT", -3, "request-0003", "Miscount")]) {
      const response = await addMovement(send(body), itemCtx(id));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "NOT_ENOUGH_STOCK" });
    }
    expect([db.items[0]!.onHand, db.movements.length]).toEqual([2, 1]);
  });

  it("records a repeated request once, and refuses the same id used differently", async () => {
    const id = await newItem();
    const body = move("RECEIVED", 5, "request-0001");
    expect((await addMovement(send(body), itemCtx(id))).status).toBe(201);
    const again = await addMovement(send(body), itemCtx(id));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ replayed: true, item: { onHand: 5 } });
    const changed = await addMovement(send(move("RECEIVED", 6, "request-0001")), itemCtx(id));
    expect(changed.status).toBe(409);
    expect([db.items[0]!.onHand, db.movements.length]).toEqual([5, 1]);
  });

  it("requires a reason for a manual adjustment and refuses sale or return", async () => {
    const id = await newItem();
    for (const body of [move("ADJUSTMENT", 1, "request-0001"), move("SALE", 1, "request-0002"), move("RETURN", 1, "request-0003"), move("RECEIVED", 0, "request-0004")]) {
      expect((await addMovement(send(body), itemCtx(id))).status).toBe(400);
    }
    expect(db.movements).toHaveLength(0);
  });

  it("archives instead of deleting, and an archived item takes no movement", async () => {
    const id = await newItem();
    expect((await editItem(send({ isArchived: true }, "PATCH"), itemCtx(id))).status).toBe(200);
    expect((await addMovement(send(move("RECEIVED", 1, "request-0001")), itemCtx(id))).status).toBe(409);
    expect(db.items).toHaveLength(1);
    expect(db.audits.at(-1)).toMatchObject({ action: "CAMP_STORE_ITEM_ARCHIVED" });
  });

  it("keeps an archived item archived through an edit, and archiving changes nothing else", async () => {
    const id = await newItem();
    await editItem(send({ isArchived: true }, "PATCH"), itemCtx(id));
    expect((await editItem(send({ ...item, name: "Camp cup" }, "PATCH"), itemCtx(id))).status).toBe(200);
    expect(db.items[0]).toMatchObject({ name: "Camp cup", isArchived: true });
    expect((await editItem(send({ ...item, isArchived: false }, "PATCH"), itemCtx(id))).status).toBe(400);
    await editItem(send({ isArchived: false }, "PATCH"), itemCtx(id));
    expect(db.items[0]).toMatchObject({ name: "Camp cup", isArchived: false });
  });
});

describe("camp store merchandise copy (#94)", () => {
  const copy = (variantIds: string[]) => importItems(send({ variantIds }), eventCtx);

  it("copies name, size, price, tax mark and SKU into an item that can still be edited", async () => {
    const response = await copy(["variant-1", "variant-2"]);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ added: 2 });
    expect(db.items.map((row) => [row.priceCents, row.taxable, row.onHand])).toEqual([[100_000_000, true, 0], [1200, false, 0]]);
    const { id, name, category, priceCents, taxable, sku } = db.items[0]! as Row & { name: string };
    expect(name).toHaveLength(263);
    expect((await editItem(send({ name, category, priceCents, taxable, sku }, "PATCH"), itemCtx(id as string))).status).toBe(200);
  });

  it("adds a size once", async () => {
    await copy(["variant-2"]);
    expect(await (await copy(["variant-2"])).json()).toEqual({ added: 0 });
    expect(db.items).toHaveLength(1);
  });

  it("refuses another event's size", async () => {
    expect((await copy(["variant-other"])).status).toBe(404);
    expect(db.items).toHaveLength(0);
  });
});

describe("camp store list and CSV (#94)", () => {
  const view = { id: "a", name: "=HYPERLINK(1)", category: "Snacks", priceCents: 125, taxable: true, sku: null, lowStockLevel: 3, isArchived: false, onHand: 3, fromMerchandise: false };

  it("flags low stock at or under the level, never for archived or no level", () => {
    expect(isLowStock(view)).toBe(true);
    expect(isLowStock({ ...view, onHand: 4 })).toBe(false);
    expect(isLowStock({ ...view, isArchived: true })).toBe(false);
    expect(isLowStock({ ...view, lowStockLevel: null })).toBe(false);
  });

  it("says out of stock at zero, with or without a low-stock level, in the CSV too", () => {
    for (const lowStockLevel of [null, 3]) expect(stockStatusLabel({ ...view, onHand: 0, lowStockLevel })).toBe("Out of stock");
    expect(stockStatusLabel({ ...view, onHand: 0, isArchived: true })).toBe("Archived");
    expect(stockCsv([{ ...view, onHand: 0, lowStockLevel: null }])).toContain("Out of stock");
  });

  it("neutralizes a formula in the download", () => {
    const csv = stockCsv([view]);
    expect(csv).toContain("$1.25");
    expect(csv).not.toMatch(/(^|,|\n)"?=HYPERLINK/);
  });
});
