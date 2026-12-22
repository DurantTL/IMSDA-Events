import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), getCurrentSession: vi.fn(), findActiveMembership: vi.fn(), soldByVariant: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/merchandise/registration-orders", () => ({ soldByVariant: mocks.soldByVariant }));

import { POST } from "@/app/api/events/[eventId]/merchandise/orders/[orderId]/size/route";
import { changeMerchandiseOrderSize, MerchandiseOrderActionError } from "@/modules/merchandise/order-actions";
import { merchandiseOrderActionPermissions, merchandiseSizeChangeSchema, planMerchandiseSizeChange, sizeChangeHistoryText } from "@/modules/merchandise/order-actions-domain";

const eventId = "event_1";
const orderId = "order_1";
const requestId = "6f1c8d52-3a47-4b7e-9d0a-5b1c2e3f4a5b";

type Overrides = {
  status?: string; order?: boolean; lifecycle?: string; existing?: Record<string, unknown> | null;
  target?: Record<string, unknown> | null; lines?: Array<Record<string, unknown>>;
};

function makeDb(o: Overrides = {}) {
  const line = { id: "line_1", productId: "prod_1", variantId: "var_m", productNameSnapshot: "Camp Shirt", variantLabelSnapshot: "Medium", quantity: 2, unitPriceCentsSnapshot: 2000, taxTreatmentSnapshot: "TAXABLE", feePolicySnapshot: "ABSORBED_BY_EVENT" };
  const availability = { id: "avail_l", priceCents: 2000, taxTreatment: "TAXABLE", feePolicy: "ABSORBED_BY_EVENT", inventoryPolicy: "UNLIMITED", inventoryQuantity: null, minQuantity: 1, maxQuantity: null };
  const tx = {
    merchandiseOrder: { findFirst: vi.fn().mockResolvedValue(o.order === false ? null : { id: orderId, status: o.status ?? "PENDING", lines: o.lines ?? [line] }) },
    merchandiseCardPayment: { findFirst: vi.fn().mockResolvedValue(null) },
    merchandiseOrderLine: { update: vi.fn().mockResolvedValue({}) },
    merchandiseProductVariant: { findUnique: vi.fn().mockResolvedValue({ label: "Large" }), findFirst: vi.fn().mockResolvedValue(o.target === undefined ? { id: "var_l", label: "Large", availability: [availability] } : o.target) },
    merchandiseOrderStatusChange: { findFirst: vi.fn().mockResolvedValue(o.existing ?? null), create: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    $queryRaw: vi.fn().mockImplementation((strings: TemplateStringsArray | { strings?: string[] }) => {
      const sql = Array.isArray(strings) ? strings.join("?") : "";
      if (sql.includes("lifecycleState")) return Promise.resolve([{ lifecycleState: o.lifecycle ?? "PUBLISHED" }]);
      if (sql.includes('FROM "MerchandiseOrder"')) return Promise.resolve(o.order === false ? [] : [{ id: orderId }]);
      return Promise.resolve([]);
    }),
  };
  mocks.getPrisma.mockReturnValue({ $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) });
  return tx;
}

const body = (extra: Record<string, unknown> = {}) => merchandiseSizeChangeSchema.parse({ clientRequestId: requestId, lineId: "line_1", variantId: "var_l", reason: "Asked for a larger size", ...extra });

beforeEach(() => { vi.clearAllMocks(); mocks.soldByVariant.mockResolvedValue(new Map()); });

describe("size change rules", () => {
  it("allows only a pending order; paid and comped orders keep their line", () => {
    expect(planMerchandiseSizeChange("PENDING")).toEqual({ ok: true });
    for (const status of ["PAID", "COMPED"] as const) expect(planMerchandiseSizeChange(status)).toMatchObject({ ok: false, code: "PAID_ORDER_NEEDS_EXCHANGE" });
    for (const status of ["CANCELLED", "REFUNDED"] as const) expect(planMerchandiseSizeChange(status)).toMatchObject({ ok: false, code: "ORDER_NOT_ACTIONABLE" });
  });

  it("needs a reason, a line, a size and a request id", () => {
    expect(merchandiseSizeChangeSchema.safeParse({ clientRequestId: requestId, lineId: "l", variantId: "v", reason: " " }).success).toBe(false);
    expect(merchandiseSizeChangeSchema.safeParse({ clientRequestId: "x", lineId: "l", variantId: "v", reason: "Wrong size" }).success).toBe(false);
    expect(merchandiseSizeChangeSchema.safeParse({ clientRequestId: requestId, lineId: "", variantId: "v", reason: "Wrong size" }).success).toBe(false);
  });

  it("shows the change to staff who can view orders only", () => {
    expect(merchandiseOrderActionPermissions(["CONFIGURE_EVENT", "MANAGE_REGISTRATION"]).canChangeSize).toBe(true);
    expect(merchandiseOrderActionPermissions(["MANAGE_REGISTRATION"]).canChangeSize).toBe(false);
    expect(merchandiseOrderActionPermissions(["CONFIGURE_EVENT"]).canChangeSize).toBe(false);
  });
});

describe("changeMerchandiseOrderSize", () => {
  it("moves the line, records the change with actor and reason, and audits with ids only", async () => {
    const tx = makeDb();
    const result = await changeMerchandiseOrderSize(eventId, orderId, "usr_1", body());
    expect(result).toEqual({ replayed: false, line: { id: "line_1", variantId: "var_l", variantLabel: "Large" } });
    expect(tx.merchandiseOrderLine.update).toHaveBeenCalledWith({ where: { id: "line_1" }, data: { variantId: "var_l", variantLabelSnapshot: "Large", availabilityId: "avail_l" } });
    expect(tx.merchandiseOrderStatusChange.create.mock.calls[0][0].data).toMatchObject({
      orderId, eventId, fromStatus: "PENDING", toStatus: "PENDING", actorUserId: "usr_1", action: "CHANGE_SIZE", clientRequestId: requestId, lineId: "line_1", fromVariantId: "var_m", toVariantId: "var_l",
      reason: sizeChangeHistoryText({ productName: "Camp Shirt", from: "Medium", to: "Large", reason: "Asked for a larger size" }),
    });
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: "MERCHANDISE_ORDER_SIZE_CHANGED", entityType: "MerchandiseOrder", entityId: orderId, eventId, actorUserId: "usr_1" });
    expect(audit.metadata).toMatchObject({ fromVariantId: "var_m", toVariantId: "var_l", reasonProvided: true });
    expect(JSON.stringify(audit)).not.toContain("larger size");
  });

  it("refuses a paid order and a comped order and writes nothing", async () => {
    for (const status of ["PAID", "COMPED"]) {
      const tx = makeDb({ status });
      const error = await changeMerchandiseOrderSize(eventId, orderId, "usr_1", body()).catch((caught) => caught);
      expect(error).toBeInstanceOf(MerchandiseOrderActionError);
      expect(error).toMatchObject({ code: "PAID_ORDER_NEEDS_EXCHANGE", status: 409 });
      expect(tx.merchandiseOrderLine.update).not.toHaveBeenCalled();
      expect(tx.merchandiseOrderStatusChange.create).not.toHaveBeenCalled();
      expect(tx.auditLog.create).not.toHaveBeenCalled();
    }
  });

  it("answers a retry of the same submission with the stored result and changes nothing twice", async () => {
    const tx = makeDb({
      lines: [{ id: "line_1", productId: "prod_1", variantId: "var_l", productNameSnapshot: "Camp Shirt", variantLabelSnapshot: "Large", quantity: 2, unitPriceCentsSnapshot: 2000, taxTreatmentSnapshot: "TAXABLE", feePolicySnapshot: "ABSORBED_BY_EVENT" }],
      existing: { action: "CHANGE_SIZE", lineId: "line_1", toVariantId: "var_l" },
    });
    const result = await changeMerchandiseOrderSize(eventId, orderId, "usr_1", body());
    expect(result.replayed).toBe(true);
    expect(tx.merchandiseOrderLine.update).not.toHaveBeenCalled();
    expect(tx.merchandiseOrderStatusChange.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(mocks.soldByVariant).not.toHaveBeenCalled();
  });

  it("still replays a retry after the line has since moved on, matching the stored line and size", async () => {
    const tx = makeDb({ existing: { action: "CHANGE_SIZE", lineId: "line_1", toVariantId: "var_l" } });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).resolves.toEqual({ replayed: true, line: { id: "line_1", variantId: "var_l", variantLabel: "Large" } });
    expect(tx.merchandiseOrderLine.update).not.toHaveBeenCalled();
  });

  it("refuses a request id reused for a different change", async () => {
    makeDb({ existing: { action: "COMP", lineId: null, toVariantId: null } });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    makeDb({ existing: { action: "CHANGE_SIZE", lineId: "line_2", toVariantId: "var_l" } });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    makeDb({ existing: { action: "CHANGE_SIZE", lineId: "line_1", toVariantId: "var_xl" } });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("refuses a missing order, a line that is not on the order, the same size, and a size already on the order", async () => {
    makeDb({ order: false });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "ORDER_NOT_FOUND", status: 404 });
    makeDb();
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body({ lineId: "other" }))).rejects.toMatchObject({ code: "LINE_NOT_FOUND" });
    makeDb();
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body({ variantId: "var_m" }))).rejects.toMatchObject({ code: "SIZE_UNCHANGED" });
    makeDb({ lines: [
      { id: "line_1", productId: "prod_1", variantId: "var_m", productNameSnapshot: "Camp Shirt", variantLabelSnapshot: "Medium", quantity: 1, unitPriceCentsSnapshot: 2000, taxTreatmentSnapshot: "TAXABLE", feePolicySnapshot: "ABSORBED_BY_EVENT" },
      { id: "line_2", productId: "prod_1", variantId: "var_l", productNameSnapshot: "Camp Shirt", variantLabelSnapshot: "Large", quantity: 1, unitPriceCentsSnapshot: 2000, taxTreatmentSnapshot: "TAXABLE", feePolicySnapshot: "ABSORBED_BY_EVENT" },
    ] });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "SIZE_NOT_AVAILABLE" });
  });

  it("refuses a size of another product, a disabled size and a closed event", async () => {
    makeDb({ target: null });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "SIZE_NOT_AVAILABLE" });
    makeDb({ lifecycle: "CLOSED" });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ status: 409 });
  });

  it("refuses a size on different price terms: this never changes a price", async () => {
    const tx = makeDb({ target: { id: "var_l", label: "Large", availability: [{ id: "a", priceCents: 2500, taxTreatment: "TAXABLE", feePolicy: "ABSORBED_BY_EVENT", inventoryPolicy: "UNLIMITED", inventoryQuantity: null, minQuantity: 1, maxQuantity: null }] } });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "SIZE_PRICE_DIFFERS" });
    expect(tx.merchandiseOrderLine.update).not.toHaveBeenCalled();
  });

  it("checks stock for a tracked size: the line's units must fit what is left", async () => {
    const tracked = (quantity: number) => ({ id: "var_l", label: "Large", availability: [{ id: "avail_l", priceCents: 2000, taxTreatment: "TAXABLE", feePolicy: "ABSORBED_BY_EVENT", inventoryPolicy: "TRACKED", inventoryQuantity: quantity, minQuantity: 1, maxQuantity: null }] });
    mocks.soldByVariant.mockResolvedValue(new Map([["var_l", 4]]));
    makeDb({ target: tracked(5) });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).rejects.toMatchObject({ code: "SIZE_SOLD_OUT" });
    const tx = makeDb({ target: tracked(6) });
    await expect(changeMerchandiseOrderSize(eventId, orderId, "usr_1", body())).resolves.toMatchObject({ replayed: false });
    expect(tx.merchandiseOrderLine.update).toHaveBeenCalledTimes(1);
  });

  it("locks the order, then both size rows in a fixed order, before reading stock", async () => {
    const tx = makeDb();
    await changeMerchandiseOrderSize(eventId, orderId, "usr_1", body());
    const sql = tx.$queryRaw.mock.calls.map((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join("?") : (call[0] as { strings: string[] }).strings.join("?")));
    expect(sql.findIndex((text) => text.includes('FROM "MerchandiseOrder"') && text.includes("FOR UPDATE"))).toBe(0);
    expect(sql.some((text) => text.includes("FOR UPDATE OF v"))).toBe(true);
  });
});

describe("POST route permissions", () => {
  const session = { user: { id: "usr_1", email: "staff@example.test", displayName: "Staff", globalRole: null } };
  const membership = (role: string, permissions: string[] = []) => ({ eventId, userId: "usr_1", role, status: "ACTIVE", permissions });
  const post = (payload: unknown) => POST(
    new Request(`https://events.imsda.test/api/events/${eventId}/merchandise/orders/${orderId}/size`, { method: "POST", headers: { "Content-Type": "application/json", origin: "https://events.imsda.test", host: "events.imsda.test" }, body: JSON.stringify(payload) }),
    { params: Promise.resolve({ eventId, orderId }) },
  );
  const payload = { clientRequestId: requestId, lineId: "line_1", variantId: "var_l", reason: "Asked for a larger size" };

  beforeEach(() => { mocks.getCurrentSession.mockResolvedValue(session); makeDb(); });

  it("rejects an unauthenticated caller", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await post(payload)).status).toBe(401);
  });

  it("refuses staff without configuration access and read-only staff, and writes nothing", async () => {
    for (const role of ["REGISTRATION_MANAGER", "FINANCE_MANAGER", "READ_ONLY_STAFF"]) {
      const tx = makeDb();
      mocks.findActiveMembership.mockResolvedValue(membership(role));
      expect((await post(payload)).status).toBe(403);
      expect(tx.merchandiseOrderLine.update).not.toHaveBeenCalled();
    }
  });

  it("lets registration staff with configuration access change a size, and answers a bad body with 400", async () => {
    mocks.findActiveMembership.mockResolvedValue(membership("REGISTRATION_MANAGER", ["CONFIGURE_EVENT"]));
    expect((await post(payload)).status).toBe(201);
    expect((await post({ ...payload, reason: "" })).status).toBe(400);
  });

  it("answers a paid order with 409 and a message that explains why", async () => {
    mocks.findActiveMembership.mockResolvedValue(membership("EVENT_ADMIN"));
    makeDb({ status: "PAID" });
    const response = await post(payload);
    expect(response.status).toBe(409);
    expect((await response.json()).message).toMatch(/exchange/i);
  });
});
