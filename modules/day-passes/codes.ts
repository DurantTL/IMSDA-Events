import "server-only";

import { createHash, randomInt } from "node:crypto";
import type { DayPassPublicOrderInput } from "@/modules/day-passes/domain";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** A short code the buyer quotes to the office, such as DP-7K3Q9X. Not a secret: it opens nothing. */
export function generateConfirmationCode() {
  let code = "";
  for (let index = 0; index < 6; index += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `DP-${code}`;
}

/** A stable summary of what a submission asked for, so a retry of the same click replays and a reused key is refused. */
export function orderFingerprint(input: Pick<DayPassPublicOrderInput, "buyerName" | "buyerEmail" | "items">) {
  const items = [...input.items].sort((a, b) => a.typeId.localeCompare(b.typeId)).map((item) => `${item.typeId}:${item.quantity}`);
  return createHash("sha256").update([input.buyerName, input.buyerEmail, ...items].join("\u0000")).digest("hex");
}

