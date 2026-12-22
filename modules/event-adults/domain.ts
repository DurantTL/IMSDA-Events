export type AgeSignal = "ADULT" | "MINOR" | "UNKNOWN";

export type AttendeeAgeSignals = { birthDate: AgeSignal; statedAge: AgeSignal; type: AgeSignal };

/**
 * Adult only when at least one of the person's own attendee rows says so and none says minor, on any of a birth date,
 * a stated age or the attendee type's age range. No rows, or nothing that says either way, is not an adult.
 */
export function decideAdultAtEvent(rows: readonly AttendeeAgeSignals[]): boolean {
  const all = rows.flatMap((row) => [row.birthDate, row.statedAge, row.type]);
  return !all.includes("MINOR") && all.includes("ADULT");
}
