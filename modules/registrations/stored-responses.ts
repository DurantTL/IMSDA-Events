function recordFromJson(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * A registration's current registration-level answers: the latest amendment's snapshot, else the original
 * submission's. `operations` is the AMENDMENT operations, latest first. Read by the amendment engine, the
 * church-owed report (#606), status changes and self-service edits, so they all see the same answers.
 */
export function storedRegistrationResponses(registration: {
  operations: ReadonlyArray<{ afterSnapshot: unknown }>;
  publicFormSubmission: { responses: unknown } | null;
}) {
  const latest = recordFromJson(registration.operations[0]?.afterSnapshot);
  const current = recordFromJson(latest.registrationResponses);
  return Object.keys(current).length > 0
    ? current
    : recordFromJson(registration.publicFormSubmission?.responses);
}
