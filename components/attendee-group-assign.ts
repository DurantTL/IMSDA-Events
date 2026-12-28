"use client";

import type { useConfirm } from "@/components/use-confirm";
import { sendJson } from "@/components/use-field-errors";
import { MAX_OVERRIDE_REASON_LENGTH } from "@/modules/attendee-groups/domain";

/**
 * Adds or moves someone (#89). When the server says a keep-together or keep-apart rule would be broken, and this person
 * may override it, they are asked why and it is sent again, naming what they were shown; a conflict that appeared since
 * is asked about too. Returns null when they choose not to.
 */
export async function assignWithReason(url: string, attendeeId: string, name: string, ask: ReturnType<typeof useConfirm>["ask"]) {
  return sendWithReason(url, { attendeeId }, `Add ${name} anyway?`, ask);
}

/** The same question for any placement the server checks, such as a whole registration. */
export async function sendWithReason(url: string, body: Record<string, unknown>, title: string, ask: ReturnType<typeof useConfirm>["ask"]) {
  let result = await sendJson(url, "POST", body);
  while ("error" in result && result.code === "RULE_CONFLICT") {
    const overrideReason = await ask({
      title,
      body: result.reason,
      confirmLabel: "Add anyway",
      input: { label: "Reason", required: true, multiline: true, maxLength: MAX_OVERRIDE_REASON_LENGTH, hint: "Kept with the group history. Only staff see it." },
    });
    if (overrideReason === null) return null;
    const overrideRuleKeys = (result.details as { ruleKeys: string[] }).ruleKeys;
    result = await sendJson(url, "POST", { ...body, overrideReason, overrideRuleKeys });
  }
  return result;
}

/**
 * The button that started an add or move is disabled while it saves, which drops focus to the page. Call the returned
 * function after enabling it again, when nothing changed, to put focus back.
 */
export function rememberFocus() {
  const opener = document.activeElement;
  return () => requestAnimationFrame(() => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); });
}
