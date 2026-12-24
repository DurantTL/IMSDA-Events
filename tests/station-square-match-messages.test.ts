import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { stationApiError } from "@/modules/checkin-stations/http";
import { SquareMatchOperationError } from "@/modules/payments/square-match-repository";

describe("station card payment matching messages", () => {
  it.each([
    ["PAYMENT_CONFLICT", "Look the code up again"],
    ["PAYMENT_BELONGS_TO_CARD_PAYMENT", "started online"],
    ["PAYMENT_HELD_FOR_REVIEW", "finance check"],
  ] as const)("answers %s with plain advice", async (code, text) => {
    const response = stationApiError(new SquareMatchOperationError(code, "internal"));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: code, message: expect.stringContaining(text) });
  });
});
