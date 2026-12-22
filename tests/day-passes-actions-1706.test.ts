import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { DayPassOrderActions } from "@/components/day-passes-staff";

const render = (buyerCleared: boolean) => renderToStaticMarkup(createElement(DayPassOrderActions, {
  eventId: "event-1", orderId: "order-1", code: "DP-TEST", status: "PENDING", totalCents: 1000, canClearBuyer: false, buyerCleared,
}));

describe("day pass order actions", () => {
  it("offers mark paid and cancel on an unpaid order", () => {
    expect(render(false)).toContain("Mark paid");
    expect(render(false)).toContain("Cancel order");
  });

  it("offers nothing once the buyer details were deleted", () => {
    expect(render(true)).toContain("No actions");
    expect(render(true)).not.toContain("<button");
  });
});
