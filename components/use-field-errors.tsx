"use client";

import { useState } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { notSavedMessage } from "@/components/form-message";

/** Shared by the small editor forms (camp store, attendee groups): field messages and one JSON request. */

type FieldMessages<K extends string> = Partial<Record<K, string>>;

/** The first message for each field a shared schema refused. */
export function fieldMessages<K extends string>(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  const found: FieldMessages<K> = {};
  for (const issue of issues) found[issue.path[0] as K] ??= issue.message;
  return found;
}

/** Field messages, and the linked summary at the top of the form (rule B7). `ids` and `labels` are in the form's order. */
export function useFieldErrors<K extends string>(prefix: string, labels: Record<K, string>) {
  const [errors, setErrors] = useState<FieldMessages<K>>({});
  const { ref: summaryRef, items: summaryItems, show, clear, clearField } = useFormErrorSummary();
  const id = (key: K) => `${prefix}-${key}`;
  /** Shows the problems; true when there is nothing to fix. */
  function report(found: FieldMessages<K>) {
    setErrors(found);
    const keys = (Object.keys(labels) as K[]).filter((key) => found[key]);
    if (keys.length === 0) { clear(); return true; }
    show(keys.map((key) => ({ targetId: id(key), message: summaryMessage(labels[key], found[key] as string) })));
    return false;
  }
  function changed(key: K) {
    clearField(id(key));
    setErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));
  }
  const props = (key: K) => ({ ...fieldErrorProps(`${id(key)}-error`, errors[key]), id: id(key) });
  const message = (key: K) => <FieldError id={`${id(key)}-error`}>{errors[key]}</FieldError>;
  return { summaryRef, summaryItems, report, changed, props, message };
}

/** Sends JSON and returns the parsed body, or the server's plain reason. */
export async function sendJson<T>(url: string, method: string, body: unknown): Promise<{ data: T } | { error: string; code?: string; reason?: string; details?: unknown }> {
  try {
    const response = await fetch(url, { method, cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({})) as T & { message?: string; error?: string; details?: unknown };
    return response.ok ? { data } : { error: notSavedMessage(data.message ?? "Try again."), code: data.error, reason: data.message, details: data.details };
  } catch {
    return { error: notSavedMessage("Check your connection and try again.") };
  }
}
