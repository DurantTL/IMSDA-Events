import "server-only";

import { createHash } from "node:crypto";

/** Stable for one charge and one browser request key, so an uncertain retry reaches Square with the same key. Square allows at most 45 characters. */
export function clubProviderIdempotencyKey(chargeId: string, clientIdempotencyKey: string): string {
  const digest = createHash("sha256").update(`club-charge:${chargeId}:${clientIdempotencyKey}`).digest("hex");
  return `clubcharge_${digest.slice(0, 34)}`;
}
