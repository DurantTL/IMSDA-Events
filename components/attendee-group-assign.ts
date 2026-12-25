"use client";

import type { useConfirm } from "@/components/use-confirm";
import { sendJson } from "@/components/use-field-errors";
import { MAX_OVERRIDE_REASON_LENGTH } from "@/modules/attendee-groups/domain";

/**
 * Adds or moves someone (#89). When the server says a keep-together or keep-apart rule would be broken, and this person
 * may override it, they are asked why and it is sent again. Returns null when they choose not to.
 */
export async function assignWithReason(url: string, attendeeId: string, name: string, ask: ReturnType<typeof useConfirm>["ask"]) {
  const first = await sendJson(url, "POST", { attendeeId });
  if (!("error" in first) || first.code !== "RULE_CONFLICT") return first;
  const overrideReason = await ask({
    title: `Add ${name} anyway?`,
    body: first.reason,
    confirmLabel: "Add anyway",
    input: { label: "Reason", required: true, multiline: true, maxLength: MAX_OVERRIDE_REASON_LENGTH, hint: "Kept with the group history. Only staff see it." },
  });
  if (overrideReason === null) return null;
  return sendJson(url, "POST", { attendeeId, overrideReason });
}
