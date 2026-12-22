/**
 * A fake Square that stands in at the HTTP boundary for the database-backed checks. Anything it does not know is
 * refused, so nothing leaves the machine and nothing real can be charged.
 */

export type FakeSquareLink = { id: string; orderId: string; url: string; body: Record<string, unknown>; deleted: boolean };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** `prefix` starts every id it makes. `passthrough` lets a check reach its own local stand-ins (a stub email provider). */
export function createFakeSquare(prefix: string, options: { passthrough?: (url: string) => boolean } = {}) {
  const realFetch = globalThis.fetch;
  const state = {
    links: new Map<string, FakeSquareLink>(), // by idempotency key
    createRequests: 0,
    createMode: "OK" as "OK" | "UNAVAILABLE",
    deleteMode: "OK" as "OK" | "UNAVAILABLE",
    deleteCalls: [] as string[],
    embeddedMode: "COMPLETED" as "COMPLETED" | "UNAVAILABLE",
    embeddedCounter: 0,
    embeddedPayments: [] as Array<{ id: string; amount: number }>,
    seq: 0,
  };

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (options.passthrough?.(url)) return realFetch(input, init);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (!url.startsWith("https://connect.squareupsandbox.com/")) {
      throw new Error(`The fake Square refused a request to ${url}.`);
    }
    assert(headers.get("authorization") === "Bearer synthetic-access-token", "Square calls carry the configured token");
    const path = new URL(url).pathname;
    if (method === "POST" && path === "/v2/online-checkout/payment-links") {
      state.createRequests += 1;
      if (state.createMode === "UNAVAILABLE") return jsonResponse(503, { errors: [{ code: "SERVICE_UNAVAILABLE", detail: "Try later." }] });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const key = String(body.idempotency_key);
      let link = state.links.get(key);
      if (!link) {
        state.seq += 1;
        link = {
          id: `${prefix}-LINK-${state.seq}`,
          orderId: `${prefix}-ORDER-${state.seq}`,
          url: `https://sandbox.square.link/u/${prefix}-${state.seq}`,
          body,
          deleted: false,
        };
        state.links.set(key, link);
      }
      return jsonResponse(200, { payment_link: { id: link.id, version: 1, order_id: link.orderId, url: link.url } });
    }
    if (method === "DELETE" && path.startsWith("/v2/online-checkout/payment-links/")) {
      const id = decodeURIComponent(path.split("/").pop()!);
      state.deleteCalls.push(id);
      if (state.deleteMode === "UNAVAILABLE") return jsonResponse(503, { errors: [{ code: "SERVICE_UNAVAILABLE", detail: "Try later." }] });
      const link = [...state.links.values()].find((candidate) => candidate.id === id);
      if (!link) return jsonResponse(404, { errors: [{ code: "NOT_FOUND", detail: "No such link." }] });
      link.deleted = true;
      return jsonResponse(200, { id, cancelled_order_id: link.orderId });
    }
    if (method === "POST" && path === "/v2/payments") {
      if (state.embeddedMode === "UNAVAILABLE") return jsonResponse(503, { errors: [{ code: "SERVICE_UNAVAILABLE", detail: "Try later." }] });
      const body = JSON.parse(String(init?.body)) as { amount_money: { amount: number; currency: string }; reference_id: string };
      state.embeddedCounter += 1;
      const id = `${prefix}-PAY-EMBEDDED-${state.embeddedCounter}`;
      state.embeddedPayments.push({ id, amount: body.amount_money.amount });
      const now = new Date().toISOString();
      return jsonResponse(200, {
        payment: { id, status: "COMPLETED", amount_money: body.amount_money, reference_id: body.reference_id, created_at: now, updated_at: now },
      });
    }
    throw new Error(`The fake Square does not know ${method} ${path}.`);
  }) as typeof fetch;

  return { state, fetch: fakeFetch };
}
