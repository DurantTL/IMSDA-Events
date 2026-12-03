import "server-only";

import { openData, sealData } from "@/lib/secret-box";

/**
 * Sealing for a club connection's provider tokens (#2093), the only place that does it. The tokens are sealed under the
 * personal-data key, each under a purpose bound to its own connection row, so a value cannot be moved to another row or
 * column. The columns are registered in `modules/security/sealed-columns.ts`, so key rotation covers them.
 *
 * A sealed or opened token is returned to the caller in memory only. It is never logged, never put in an error, an audit
 * entry, a page or an API response.
 */
export const ACCESS_TOKEN_PURPOSE = "club-payment:access-token:";
export const REFRESH_TOKEN_PURPOSE = "club-payment:refresh-token:";

/** Whether tokens can be sealed right now (the personal-data key is available), checked before a connection is started. */
export function sealingAvailable(): boolean {
  try {
    openData(sealData("probe", `${ACCESS_TOKEN_PURPOSE}probe`), `${ACCESS_TOKEN_PURPOSE}probe`);
    return true;
  } catch {
    return false;
  }
}

export function sealAccessToken(connectionId: string, token: string): string {
  return sealData(token, `${ACCESS_TOKEN_PURPOSE}${connectionId}`);
}

export function sealRefreshToken(connectionId: string, token: string): string {
  return sealData(token, `${REFRESH_TOKEN_PURPOSE}${connectionId}`);
}

export function openAccessToken(connectionId: string, sealed: string): string {
  return openData(sealed, `${ACCESS_TOKEN_PURPOSE}${connectionId}`);
}

export function openRefreshToken(connectionId: string, sealed: string): string {
  return openData(sealed, `${REFRESH_TOKEN_PURPOSE}${connectionId}`);
}
