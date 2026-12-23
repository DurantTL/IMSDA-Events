/**
 * Read-only Square Payouts calls (#2340): the payouts to the bank and the lines inside each. Needs PAYOUTS_READ.
 * Nothing here moves money. https://developer.squareup.com/docs/payouts-api/list-payout-entries
 */
import type { SquareRuntimeConfiguration } from "@/modules/payments/square-config-domain";
import { providerError, record, SquareAdapterError, type Fetcher } from "@/modules/payments/square-http";

export type SquarePayoutHeader = {
  id: string;
  status: string;
  locationId: string;
  arrivalDate: string | null;
  amountCents: number;
  createdAt: string;
  version: number;
};

export type SquarePayoutLine = {
  id: string;
  type: string;
  grossCents: number;
  feeCents: number;
  netCents: number;
  paymentId: string | null;
  refundId: string | null;
};

const unreadable = () => new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Square returned an unreadable payout.", true);

async function get(configuration: SquareRuntimeConfiguration, path: string, fetcher: Fetcher) {
  let response: Response;
  try {
    response = await fetcher(`${configuration.apiUrl}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${configuration.accessToken}`, "Square-Version": configuration.apiVersion },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "Square did not answer the payout request.", true);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw unreadable();
  }
  if (!response.ok) {
    const error = providerError(body);
    const retryable = response.status >= 500 || response.status === 429;
    throw new SquareAdapterError(retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED", error.detail, retryable, error.code);
  }
  return record(body);
}

const money = (value: unknown) => {
  const amount = record(value).amount;
  return typeof amount === "number" && Number.isSafeInteger(amount) ? amount : null;
};

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

/** Every page, so a partial list is never mistaken for the whole one. */
async function allPages(configuration: SquareRuntimeConfiguration, path: string, query: URLSearchParams, key: string, fetcher: Fetcher) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 200; page += 1) {
    const params = new URLSearchParams(query);
    params.set("limit", "100");
    if (cursor) params.set("cursor", cursor);
    const body = await get(configuration, `${path}?${params.toString()}`, fetcher);
    if (Array.isArray(body[key])) rows.push(...(body[key] as unknown[]).map(record));
    cursor = text(body.cursor);
    if (!cursor) return rows;
  }
  throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Square returned more payout pages than expected.", true);
}

export async function listSquarePayouts(
  configuration: SquareRuntimeConfiguration,
  window: { beginTime: string; endTime: string },
  fetcher: Fetcher = fetch,
): Promise<SquarePayoutHeader[]> {
  const query = new URLSearchParams({ location_id: configuration.locationId, begin_time: window.beginTime, end_time: window.endTime });
  const rows = await allPages(configuration, "/v2/payouts", query, "payouts", fetcher);
  return rows.map((row) => {
    const id = text(row.id);
    const createdAt = text(row.created_at);
    const amountCents = money(row.amount_money);
    if (!id || !createdAt || amountCents === null) throw unreadable();
    return {
      id,
      status: text(row.status) ?? "UNKNOWN",
      locationId: text(row.location_id) ?? configuration.locationId,
      arrivalDate: text(row.arrival_date),
      amountCents,
      createdAt,
      version: typeof row.version === "number" ? row.version : 0,
    };
  });
}

export async function listSquarePayoutLines(
  configuration: SquareRuntimeConfiguration,
  payoutId: string,
  fetcher: Fetcher = fetch,
): Promise<SquarePayoutLine[]> {
  const rows = await allPages(configuration, `/v2/payouts/${encodeURIComponent(payoutId)}/payout-entries`, new URLSearchParams(), "payout_entries", fetcher);
  return rows.map((row) => {
    const id = text(row.id);
    const gross = money(row.gross_amount_money);
    const net = money(row.net_amount_money);
    if (!id || gross === null || net === null) throw unreadable();
    // Each type has its own `type_*_details`; the ids inside are what tie a line to a payment or refund.
    const details = Object.entries(row).filter(([key]) => key.startsWith("type_") && key.endsWith("_details")).map(([, value]) => record(value));
    return {
      id,
      type: text(row.type) ?? "UNKNOWN",
      grossCents: gross,
      feeCents: money(row.fee_amount_money) ?? gross - net,
      netCents: net,
      paymentId: details.map((detail) => text(detail.payment_id)).find(Boolean) ?? null,
      refundId: details.map((detail) => text(detail.refund_id)).find(Boolean) ?? null,
    };
  });
}
