import "server-only";

import { getServerEnv } from "@/lib/env";
import { derivedLink } from "@/modules/access/derived-link-token";
import { autopayStopPath } from "@/modules/club-payments/autopay-domain";

/**
 * The stop link (#2366): `<record id>.<signature>` under the private-link secret, so the same link can be put in every
 * email without storing it. Opening it shows a button; only pressing the button stops anything.
 */
export const autopayStopLinks = derivedLink("club-autopay-stop:", "automatic charge stop links");

export function autopayStopUrl(autopay: { id: string; linkVersion: number }): string {
  return new URL(autopayStopPath(autopayStopLinks.token(autopay)), getServerEnv().APP_BASE_URL).toString();
}
