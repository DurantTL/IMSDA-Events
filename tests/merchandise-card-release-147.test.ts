import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const dependencies = vi.hoisted(() => ({ run: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logError: dependencies.logError }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ merchandiseCardPayment: { findMany: vi.fn().mockResolvedValue([{ eventId: "event_1" }, { eventId: "event_2" }]) } }) }));
vi.mock("@/modules/payments/serializable", () => ({ runSerializableTransaction: dependencies.run }));

import { sweepStaleMerchandisePayments } from "@/modules/merchandise/card-payment-release";

describe("the sweep of unconfirmed merchandise payments", () => {
  it("goes on to the next event when one fails", async () => {
    dependencies.run.mockRejectedValueOnce(new Error("Synthetic.")).mockResolvedValueOnce(2);
    expect(await sweepStaleMerchandisePayments()).toEqual({ released: 2, failed: 1 });
    expect(dependencies.logError).toHaveBeenCalledTimes(1);
  });
});
