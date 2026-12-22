import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  saveDayPassSettings: vi.fn(),
  createDayPassType: vi.fn(),
  updateDayPassType: vi.fn(),
  applyDayPassOrderAction: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/day-passes/repository", async () => {
  class DayPassError extends Error {
    constructor(public readonly code: string, message: string, public readonly status: number) { super(message); }
  }
  return {
    DayPassError,
    saveDayPassSettings: mocks.saveDayPassSettings,
    createDayPassType: mocks.createDayPassType,
    updateDayPassType: mocks.updateDayPassType,
    applyDayPassOrderAction: mocks.applyDayPassOrderAction,
  };
});

import { PUT as putSettings } from "@/app/api/events/[eventId]/day-passes/settings/route";
import { POST as postType } from "@/app/api/events/[eventId]/day-passes/types/route";
import { PATCH as patchType } from "@/app/api/events/[eventId]/day-passes/types/[typeId]/route";
import { POST as postAction } from "@/app/api/events/[eventId]/day-passes/orders/[orderId]/actions/route";
import {
  canClearBuyer,
  DAY_PASS_BUYER_RETENTION_DAYS,
  dayPassRetentionCutoff,
  dayPassRetentionCutoffDay,
  dayPassOrderActionSchema,
  dayPassStatusTone,
  dayWithinEvent,
  dayPassPublicOrderSchema,
  dayPassSettingsSchema,
  dayPassTypeCreateSchema,
  dayPassTypeUpdateSchema,
  displayStatus,
  dollarsToCents,
  holdExpiresAt,
  holdsPasses,
  isDayPassOnSale,
  planDayPassOrderAction,
  remainingPasses,
  todayInZone,
} from "@/modules/day-passes/domain";
import { orderFingerprint, generateConfirmationCode } from "@/modules/day-passes/codes";
import { eventModuleDefinition, scopedToggleModuleKeys, systemAdminOnlyModuleKeys } from "@/modules/event-modules/catalog";

const eventId = "event_1";
const uuid = "6f1c8d52-3a47-4b7e-9d0a-5b1c2e3f4a5b";
const origin = "https://events.example.test";

function jsonRequest(method: string, body: unknown) {
  return new Request(`${origin}/api/events/${eventId}/day-passes`, { method, headers: { "content-type": "application/json", origin, host: "events.example.test" }, body: JSON.stringify(body) });
}
const typeBody = { name: "Saturday pass", validOn: "2027-06-05", priceCents: 1500, quantityLimit: 40, unpaidHoldLimit: 10 };
const settingsBody = { holdMinutes: 60, maxUnpaidPerEmail: 4 };
const actionBody = { action: "MARK_PAID", clientRequestId: uuid, method: "CASH" };

type Call = () => Promise<Response>;
const surfaces: Array<{ name: string; call: Call; repo: () => ReturnType<typeof vi.fn> }> = [
  { name: "save hold time", call: () => putSettings(jsonRequest("PUT", settingsBody), { params: Promise.resolve({ eventId }) }), repo: () => mocks.saveDayPassSettings },
  { name: "add a pass", call: () => postType(jsonRequest("POST", typeBody), { params: Promise.resolve({ eventId }) }), repo: () => mocks.createDayPassType },
  { name: "edit a pass", call: () => patchType(jsonRequest("PATCH", { priceCents: 2000 }), { params: Promise.resolve({ eventId, typeId: "type_1" }) }), repo: () => mocks.updateDayPassType },
  { name: "mark an order paid", call: () => postAction(jsonRequest("POST", actionBody), { params: Promise.resolve({ eventId, orderId: "order_1" }) }), repo: () => mocks.applyDayPassOrderAction },
];

function signIn(role: string | null, options: { admin?: boolean; otherEvent?: boolean } = {}) {
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "user_1", email: "staff@example.test", displayName: "Staff", globalRole: options.admin ? "SYSTEM_ADMIN" : null } });
  mocks.findActiveMembership.mockImplementation(async (_userId: string, id: string) => (role && !options.otherEvent && id === eventId ? { eventId, userId: "user_1", role, status: "ACTIVE", permissions: [] } : null));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveDayPassSettings.mockResolvedValue({ holdMinutes: 60 });
  mocks.createDayPassType.mockResolvedValue({ id: "type_1" });
  mocks.updateDayPassType.mockResolvedValue({ id: "type_1" });
  mocks.applyDayPassOrderAction.mockResolvedValue({ replayed: false, order: { id: "order_1", status: "PAID", paymentLine: "Cash" } });
});

describe("day pass staff permissions (#1706)", () => {
  for (const surface of surfaces) {
    it(`${surface.name}: finance manager, event admin and a system administrator may`, async () => {
      for (const [role, admin] of [["FINANCE_MANAGER", false], ["EVENT_ADMIN", false], [null, true]] as const) {
        signIn(role, { admin });
        const response = await surface.call();
        expect(response.status, `${role ?? "system administrator"}`).toBeLessThan(300);
      }
      expect(surface.repo()).toHaveBeenCalledTimes(3);
    });

    it(`${surface.name}: registration, check-in, read-only, communications and kitchen staff, a person with no role here, and signed-out visitors may not`, async () => {
      for (const role of ["REGISTRATION_MANAGER", "CHECK_IN_STAFF", "READ_ONLY_STAFF", "COMMUNICATIONS_MANAGER", "KITCHEN_STAFF"]) {
        signIn(role);
        expect((await surface.call()).status, role).toBe(403);
      }
      // A club director, deputy or Area Coordinator holds no staff role on this event; staff of another event are the same.
      signIn("FINANCE_MANAGER", { otherEvent: true });
      expect((await surface.call()).status).toBe(403);
      mocks.getCurrentSession.mockResolvedValue({ user: null });
      expect((await surface.call()).status).toBe(401);
      expect(surface.repo()).not.toHaveBeenCalled();
    });
  }

  it("refuses a cross-origin request before anything else", async () => {
    signIn("FINANCE_MANAGER");
    const request = new Request(`${origin}/api/events/${eventId}/day-passes/settings`, { method: "PUT", headers: { "content-type": "application/json", origin: "https://elsewhere.example.test", host: "events.example.test" }, body: JSON.stringify(settingsBody) });
    const response = await putSettings(request, { params: Promise.resolve({ eventId }) });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.saveDayPassSettings).not.toHaveBeenCalled();
  });

  it("answers invalid input with 400 and writes nothing", async () => {
    signIn("FINANCE_MANAGER");
    const response = await postType(jsonRequest("POST", { ...typeBody, priceCents: 0 }), { params: Promise.resolve({ eventId }) });
    expect(response.status).toBe(400);
    expect(mocks.createDayPassType).not.toHaveBeenCalled();
  });
});

describe("day pass module registration", () => {
  it("is off by default, system-administrator-only to switch on, and has no scoped path", () => {
    const definition = eventModuleDefinition("day-passes");
    expect(definition.offByDefault).toBe(true);
    expect(definition.alwaysOn).toBe(false);
    expect(scopedToggleModuleKeys).not.toContain("day-passes");
    // Turning it on goes through the audited module switch, which only a system administrator may use.
    expect(systemAdminOnlyModuleKeys).not.toContain("day-passes");
  });
});

describe("day pass rules", () => {
  it("ships no price, quantity or hold time: every input is required", () => {
    expect(dayPassTypeCreateSchema.safeParse({}).success).toBe(false);
    expect(dayPassTypeCreateSchema.safeParse({ name: "Pass", validOn: "2027-06-05" }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({}).success).toBe(false);
  });

  it("validates a type, a price above zero and a real date", () => {
    expect(dayPassTypeCreateSchema.safeParse(typeBody).success).toBe(true);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, priceCents: 0 }).success).toBe(false);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, quantityLimit: 0 }).success).toBe(false);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, validOn: "2027-02-30" }).success).toBe(false);
    expect(dayPassTypeUpdateSchema.safeParse({}).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 4 }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 10081 }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 90 }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 90, maxUnpaidPerEmail: 0 }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 90, maxUnpaidPerEmail: 201 }).success).toBe(false);
    expect(dayPassSettingsSchema.safeParse({ holdMinutes: 90, maxUnpaidPerEmail: 4 }).success).toBe(true);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, unpaidHoldLimit: undefined }).success).toBe(false);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, unpaidHoldLimit: 41 }).success).toBe(false);
    expect(dayPassTypeCreateSchema.safeParse({ ...typeBody, unpaidHoldLimit: 0 }).success).toBe(false);
  });

  it("takes a buyer and quantities, never a name per pass", () => {
    const base = { clientRequestId: uuid, buyerName: "Pat Example", buyerEmail: "Pat@Example.test", items: [{ typeId: "t1", quantity: 3 }], website: "" };
    const parsed = dayPassPublicOrderSchema.parse(base);
    expect(parsed.buyerEmail).toBe("pat@example.test");
    expect(dayPassPublicOrderSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    expect(dayPassPublicOrderSchema.safeParse({ ...base, items: [{ typeId: "t1", quantity: 0 }] }).success).toBe(false);
    expect(dayPassPublicOrderSchema.safeParse({ ...base, items: [{ typeId: "t1", quantity: 1 }, { typeId: "t1", quantity: 1 }] }).success).toBe(false);
    expect(dayPassPublicOrderSchema.safeParse({ ...base, items: [{ typeId: "t1", quantity: 1, attendeeName: "Sam" }] }).success).toBe(false);
    expect(dayPassPublicOrderSchema.safeParse({ ...base, website: "http://spam.example.test" }).success).toBe(false);
  });

  it("holds passes only while an unpaid order's hold lasts, and never for a cancelled order", () => {
    const now = new Date("2027-06-01T12:00:00Z");
    const hold = holdExpiresAt(now, 30);
    expect(hold.toISOString()).toBe("2027-06-01T12:30:00.000Z");
    expect(holdsPasses({ status: "PENDING", holdExpiresAt: hold }, now)).toBe(true);
    expect(holdsPasses({ status: "PENDING", holdExpiresAt: hold }, hold)).toBe(false);
    expect(holdsPasses({ status: "PENDING", holdExpiresAt: hold }, new Date("2027-06-01T13:00:00Z"))).toBe(false);
    expect(holdsPasses({ status: "PAID", holdExpiresAt: hold }, new Date("2027-07-01T00:00:00Z"))).toBe(true);
    expect(holdsPasses({ status: "CANCELLED", holdExpiresAt: hold }, now)).toBe(false);
    expect(displayStatus({ status: "PENDING", holdExpiresAt: hold }, new Date("2027-06-01T13:00:00Z"))).toBe("HOLD_EXPIRED");
  });

  it("counts what is left and never goes below zero", () => {
    expect(remainingPasses(10, 4)).toBe(6);
    expect(remainingPasses(10, 12)).toBe(0);
  });

  it("allows a pass on sale until the end of its day in the event's time zone", () => {
    // 2027-06-06 03:00 UTC is still June 5 in Chicago.
    expect(todayInZone(new Date("2027-06-06T03:00:00Z"), "America/Chicago")).toBe("2027-06-05");
    expect(isDayPassOnSale({ isActive: true, validOn: "2027-06-05" }, "2027-06-05")).toBe(true);
    expect(isDayPassOnSale({ isActive: true, validOn: "2027-06-05" }, "2027-06-06")).toBe(false);
    expect(isDayPassOnSale({ isActive: false, validOn: "2027-06-05" }, "2027-06-01")).toBe(false);
  });

  it("never cancels a paid order here, and acts on an unpaid one only", () => {
    expect(planDayPassOrderAction("MARK_PAID", "PENDING")).toEqual({ ok: true, to: "PAID" });
    expect(planDayPassOrderAction("CANCEL", "PENDING")).toEqual({ ok: true, to: "CANCELLED" });
    expect(planDayPassOrderAction("CANCEL", "PAID")).toMatchObject({ ok: false, code: "PAID_ORDER_NEEDS_REFUND" });
    expect(planDayPassOrderAction("MARK_PAID", "PAID")).toMatchObject({ ok: false, code: "ORDER_NOT_ACTIONABLE" });
    expect(planDayPassOrderAction("MARK_PAID", "CANCELLED")).toMatchObject({ ok: false, code: "ORDER_NOT_ACTIONABLE" });
  });

  it("asks for a reference with a check or card payment and a reason to cancel", () => {
    expect(dayPassOrderActionSchema.safeParse({ action: "MARK_PAID", clientRequestId: uuid, method: "CASH" }).success).toBe(true);
    expect(dayPassOrderActionSchema.safeParse({ action: "MARK_PAID", clientRequestId: uuid, method: "CHECK" }).success).toBe(false);
    expect(dayPassOrderActionSchema.safeParse({ action: "MARK_PAID", clientRequestId: uuid, method: "CARD_REFERENCE", reference: "sq-1" }).success).toBe(true);
    expect(dayPassOrderActionSchema.safeParse({ action: "CANCEL", clientRequestId: uuid }).success).toBe(false);
  });

  it("clears buyer details only from an order that was never paid and no longer holds passes", () => {
    const now = new Date("2027-06-01T12:00:00Z");
    const live = new Date("2027-06-01T12:30:00Z");
    const lapsed = new Date("2027-06-01T11:30:00Z");
    expect(canClearBuyer({ status: "CANCELLED", holdExpiresAt: live, paidAt: null, buyerClearedAt: null }, now)).toBe(true);
    expect(canClearBuyer({ status: "PENDING", holdExpiresAt: lapsed, paidAt: null, buyerClearedAt: null }, now)).toBe(true);
    expect(canClearBuyer({ status: "PENDING", holdExpiresAt: live, paidAt: null, buyerClearedAt: null }, now)).toBe(false);
    expect(canClearBuyer({ status: "PAID", holdExpiresAt: lapsed, paidAt: now, buyerClearedAt: null }, now)).toBe(false);
    expect(canClearBuyer({ status: "CANCELLED", holdExpiresAt: lapsed, paidAt: now, buyerClearedAt: null }, now)).toBe(false);
    expect(canClearBuyer({ status: "CANCELLED", holdExpiresAt: lapsed, paidAt: null, buyerClearedAt: now }, now)).toBe(false);
    expect(dayPassOrderActionSchema.safeParse({ action: "CLEAR_BUYER", clientRequestId: uuid }).success).toBe(true);
  });

  it("keeps a pass day inside the event's own days in its time zone", () => {
    const starts = new Date("2027-06-02T14:00:00Z");
    const ends = new Date("2027-06-07T03:00:00Z"); // still June 6 in Chicago
    expect(dayWithinEvent("2027-06-02", starts, ends, "America/Chicago")).toBe(true);
    expect(dayWithinEvent("2027-06-06", starts, ends, "America/Chicago")).toBe(true);
    expect(dayWithinEvent("2027-06-01", starts, ends, "America/Chicago")).toBe(false);
    expect(dayWithinEvent("2027-06-07", starts, ends, "America/Chicago")).toBe(false);
  });

  it("makes buyer details due for deletion 90 days after the event ends", () => {
    expect(DAY_PASS_BUYER_RETENTION_DAYS).toBe(90);
    expect(dayPassRetentionCutoff(new Date("2027-09-10T12:00:00Z")).toISOString()).toBe("2027-06-12T12:00:00.000Z");
  });

  it("counts the 90 days as calendar dates in the event's time zone", () => {
    // 3:00 UTC on September 11 is still September 10 in Chicago.
    expect(dayPassRetentionCutoffDay(new Date("2027-09-11T03:00:00Z"), "America/Chicago")).toBe("2027-06-12");
    expect(dayPassRetentionCutoffDay(new Date("2027-09-11T12:00:00Z"), "America/Chicago")).toBe("2027-06-13");
  });

  it("gives every displayed status a chip colour", () => {
    expect(dayPassStatusTone).toEqual({ PAID: "green", PENDING: "gold", HOLD_EXPIRED: "coral", CANCELLED: "neutral" });
  });

  it("turns typed dollars into whole cents and refuses anything else", () => {
    expect(dollarsToCents("15")).toBe(1500);
    expect(dollarsToCents("15.5")).toBe(1550);
    expect(dollarsToCents("15.05")).toBe(1505);
    for (const bad of ["", "-1", "1,5", "1.234", "abc", "$5"]) expect(dollarsToCents(bad)).toBeNull();
  });

  it("makes the same fingerprint for the same basket in any order and a different one otherwise", () => {
    const a = { buyerName: "Pat", buyerEmail: "p@example.test", items: [{ typeId: "a", quantity: 1 }, { typeId: "b", quantity: 2 }] };
    const b = { ...a, items: [{ typeId: "b", quantity: 2 }, { typeId: "a", quantity: 1 }] };
    expect(orderFingerprint(a)).toBe(orderFingerprint(b));
    expect(orderFingerprint(a)).not.toBe(orderFingerprint({ ...a, items: [{ typeId: "a", quantity: 2 }, { typeId: "b", quantity: 2 }] }));
    expect(generateConfirmationCode()).toMatch(/^DP-[A-HJ-NP-Z2-9]{6}$/);
  });
});
