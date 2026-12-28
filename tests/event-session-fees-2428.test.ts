/** Session fees (#2428): the rules that need no database. The posting paths are proven by `npm run test:event-sessions`. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(async (_tx: unknown, input: { amountCents: number }) => input.amountCents),
  client: { current: null as unknown },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: async (work: (client: unknown) => unknown) => work(mocks.client.current) }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/registrations/adjustments", () => ({ postSessionFeeAdjustment: mocks.post }));

import { adjustmentCharges } from "@/modules/cancellation-policy/adjustment-charge";
import { feeCentsFromText, feeText, sessionInputSchema } from "@/modules/event-sessions/domain";
import { applyRefundToSessionFees, holdBackSessionCredit, plannedSessionFeeCredit, reconcileSessionFees } from "@/modules/event-sessions/fees";
import { staffRemoveSignup } from "@/modules/event-sessions/signups";

const tx = (status: string, lines: Array<[string | null, number]>, signups: Array<[string, number]>) => ({
  registration: { findFirst: vi.fn(async () => ({ status })) },
  registrationAdjustment: { findMany: vi.fn(async () => lines.map(([registrationAttendeeId, amountCents]) => ({ registrationAttendeeId, amountCents }))) },
  eventSessionSignup: { findMany: vi.fn(async () => signups.map(([attendeeId, feeCents]) => ({ attendeeId, feeCents }))) },
}) as never;

const run = (client: never) => reconcileSessionFees(client, { eventId: "e", registrationId: "r", actorUserId: null });
const posted = () => mocks.post.mock.calls.map(([, input]) => [(input as unknown as { attendeeId: string | null }).attendeeId, input.amountCents]);

beforeEach(() => {
  mocks.post.mockClear();
});

describe("reconcileSessionFees", () => {
  it("posts only the difference between the sign-ups and the lines, charges first", async () => {
    await expect(run(tx("CONFIRMED", [["a", 500], ["b", 700]], [["a", 500], ["a", 250], ["c", 100]]))).resolves.toBe(-350);
    expect(posted()).toEqual([["a", 250], ["c", 100], ["b", -700]]);
  });

  it("posts nothing when they already match", async () => {
    await run(tx("SUBMITTED", [["a", 500], ["a", -500], ["a", 300]], [["a", 300]]));
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("credits the lines of a removed person, which no longer name anyone", async () => {
    await run(tx("SUBMITTED", [[null, 500]], []));
    expect(posted()).toEqual([[null, -500]]);
  });

  it("leaves a waitlisted or draft registration as it is", async () => {
    for (const status of ["WAITLISTED", "DRAFT"]) await run(tx(status, [["a", 500]], []));
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("quotes an amendment's credit, including one that stopped at $0 earlier", async () => {
    const quote = (lines: Array<[string | null, number]>, signups: Array<[string, number]>, status = "CONFIRMED") =>
      plannedSessionFeeCredit(tx(status, lines, signups), { eventId: "e", registrationId: "r", removedAttendeeIds: [], registrationStatus: status });
    await expect(quote([["a", 500], ["a", -200]], [])).resolves.toBe(-300);
    await expect(quote([["a", 500]], [["a", 500]])).resolves.toBe(0);
    await expect(quote([["a", 500]], [], "CANCELLED")).resolves.toBe(0);
  });
});

describe("refunds on a cancelled registration", () => {
  type Line = [attendee: string, amountCents: number, reason?: string, day?: number];
  const off = "Session fee taken off after a refund";
  /** `refunded` dollars of a registration paid in full (total $100 before refund lines) unless `netPaid` says otherwise. */
  const cancelled = (lines: Line[], refunded: number, reinstatedDay?: number, status = "CANCELLED", netPaid = 100 - refunded) => {
    const aggregate = vi.fn(async () => ({ _sum: { amount: refunded } }));
    const client = {
      $executeRaw: vi.fn(),
      registration: { findFirst: vi.fn(async () => ({ status, totalAmount: 100 + lines.filter(([, , reason]) => reason === off).reduce((sum, [, cents]) => sum + cents, 0) / 100 })) },
      payment: { aggregate: vi.fn(async () => ({ _sum: { amount: netPaid + refunded } })) },
      registrationAdjustment: {
        count: vi.fn(async () => lines.length),
        findMany: vi.fn(async () => lines.map(([registrationAttendeeId, amountCents, reason = "Session fee", day = 1]) => ({
          registrationAttendeeId, amountCents, reason, createdAt: new Date(Date.UTC(2027, 0, day)),
        }))),
      },
      eventSessionSignup: { findMany: vi.fn(async () => []) },
      auditLog: { findFirst: vi.fn(async () => reinstatedDay ? { createdAt: new Date(Date.UTC(2027, 0, reinstatedDay)) } : null) },
      refund: { aggregate },
    };
    return { client: client as never, aggregate };
  };

  it("keeps the fee when nothing was refunded", async () => {
    await run(cancelled([["a", 500]], 0).client);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("takes a partial refund off the fee, and no more than the fees", async () => {
    await run(cancelled([["a", 500]], 3).client);
    expect(posted()).toEqual([["a", -300]]);
    mocks.post.mockClear();
    await run(cancelled([["a", 500], ["b", 500]], 80).client);
    expect(posted()).toEqual([["a", -500], ["b", -500]]);
  });

  it("takes nothing off for a refund that only paid back an earlier credit", async () => {
    await run(cancelled([["a", 500]], 15, undefined, "CANCELLED", 100).client);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("posts only the difference on a repeat or a second refund", async () => {
    await run(cancelled([["a", 500], ["a", -300, off]], 3).client);
    expect(mocks.post).not.toHaveBeenCalled();
    await run(cancelled([["a", 500], ["a", -300, off]], 7).client);
    expect(posted()).toEqual([["a", -200]]);
  });

  it("puts the fee back when a refund stops counting", async () => {
    await run(cancelled([["a", 500], ["a", -500, off]], 0).client);
    expect(posted()).toEqual([["a", 500]]);
  });

  it("counts only succeeded refunds of succeeded payments, since the last reinstatement", async () => {
    const { client, aggregate } = cancelled([["a", 500], ["a", -500, off, 2], ["a", -0, "Session fee taken off", 4], ["a", 500, "Session fee", 5]], 0, 3);
    await run(client);
    expect(mocks.post).not.toHaveBeenCalled();
    expect(aggregate).toHaveBeenCalledWith(expect.objectContaining({
      where: { eventId: "e", status: "SUCCEEDED", payment: { registrationId: "r", status: "SUCCEEDED" }, createdAt: { gt: new Date(Date.UTC(2027, 0, 3)) } },
    }));
  });

  it("leaves an active registration alone when a refund is recorded", async () => {
    await applyRefundToSessionFees(cancelled([["a", 500]], 5, undefined, "CONFIRMED").client, { eventId: "e", registrationId: "r", actorUserId: null });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("putting back an absorbed credit before a reduction", () => {
  const client = (totalAmount: number, lines: Array<[number, string]>) => ({
    registrationAdjustment: { findMany: vi.fn(async () => lines.map(([amountCents, reason]) => ({ amountCents, reason }))) },
    registration: { findFirst: vi.fn(async () => ({ totalAmount })) },
  }) as never;
  const held = (totalAmount: number, reductionCents: number, lines: Array<[number, string]>) =>
    holdBackSessionCredit(client(totalAmount, lines), { eventId: "e", registrationId: "r", actorUserId: null, reductionCents });
  const absorbed: Array<[number, string]> = [[500, "Session fee"], [-500, "Session fee taken off"]];

  it("posts only the shortfall, and no more than the credit absorbed", async () => {
    await expect(held(3, 800, absorbed)).resolves.toBe(500);
    await expect(held(6, 800, absorbed)).resolves.toBe(200);
    await expect(held(2, 800, absorbed)).resolves.toBe(0);
    await expect(held(10, 800, absorbed)).resolves.toBe(0);
    await expect(held(3, 800, [[500, "Session fee"]])).resolves.toBe(0);
    await expect(held(3, 800, [...absorbed, [500, "Session fee credit held back"]])).resolves.toBe(0);
  });
});

describe("removing a sign-up a club transfer is moving", () => {
  it("reads it again once its registration is held, and settles the registration it is on now", async () => {
    const row = (registrationId: string) => ({ id: "s", registrationId, occurrenceId: "o", attendeeId: "a", feeCents: 500 });
    const findFirst = vi.fn().mockResolvedValueOnce(row("old")).mockResolvedValue(row("new"));
    const hold = vi.fn();
    const registration = vi.fn(async () => ({ status: "CONFIRMED" }));
    mocks.client.current = {
      $executeRaw: hold,
      eventSessionSignup: { findFirst, deleteMany: vi.fn(async () => ({ count: 1 })), findMany: vi.fn(async () => []) },
      registration: { findFirst: registration },
      registrationAdjustment: { findMany: vi.fn(async () => [{ registrationAttendeeId: "a", amountCents: 500 }]) },
    };
    await staffRemoveSignup("e", "o", "s", "user");
    expect(hold.mock.calls.map((call) => call[1])).toEqual(["old", "new"]);
    expect(registration).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "new", eventId: "e" } }));
    expect(posted()).toEqual([["a", -500]]);
  });
});

describe("the fee itself", () => {
  it("reads dollars as cents and refuses anything else", () => {
    expect(["", "5", "7.5", "$7.50"].map(feeCentsFromText)).toEqual([0, 500, 750, 750]);
    for (const typed of ["-1", "7.505", "five"]) expect(feeCentsFromText(typed)).toBeNaN();
    expect([feeText(0), feeText(750)]).toEqual(["Free", "$7.50"]);
  });

  it("is optional on the session form and never negative or fractional", () => {
    const base = { title: "Synthetic" };
    expect(sessionInputSchema.parse(base).feeCents).toBeUndefined();
    for (const feeCents of [-1, 0.5, Number.NaN]) expect(sessionInputSchema.safeParse({ ...base, feeCents }).success).toBe(false);
  });
});

describe("cancellation calculation", () => {
  const line = (id: string, amountCents: number, registrationAttendeeId = "a") => ({ id, kind: "SESSION_FEE", amountCents, registrationAttendeeId });

  it("nets session fee lines per person and drops what was taken off again", () => {
    expect(adjustmentCharges([line("1", 500), line("2", -500), line("3", 300), line("4", 900, "b"), line("5", -900, "b")], ["a", "b"])).toEqual([
      expect.objectContaining({ id: "session-fee:a", label: "Session fee", amountCents: 300, category: "ADJUSTMENT", attendeeId: "a" }),
    ]);
  });
});
