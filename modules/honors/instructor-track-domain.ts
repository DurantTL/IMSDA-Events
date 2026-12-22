/**
 * Training tracks a teacher can be given (Pathfinder Leadership Weekend). A track is one choice of the per-attendee
 * `training_track` question on an event's published registration form. Pure rules, no database.
 */

import { registrationFormDefinitionSchema } from "@/modules/forms/definition";

/** The registration form question that holds each person's one track. */
export const TRAINING_TRACK_FIELD_KEY = "training_track";

export type TrackChoice = { value: string; label: string };

/** The answer that means "no track": never assignable to a teacher. */
const NO_TRACK = /^\s*n\s*\/?\s*a\s*$/i;

/** The tracks of one form definition: the choices of its per-attendee `training_track` question, without "N/A". */
export function trackChoicesFromDefinition(definition: unknown): TrackChoice[] {
  const parsed = registrationFormDefinitionSchema.safeParse(definition);
  if (!parsed.success) return [];
  const field = parsed.data.sections.flatMap((section) => section.fields)
    .find((candidate) => candidate.key === TRAINING_TRACK_FIELD_KEY);
  if (!field || field.scope !== "ATTENDEE" || (field.type !== "RADIO" && field.type !== "SELECT")) return [];
  return field.options
    .filter((option) => !NO_TRACK.test(option))
    .map((option) => ({ value: option, label: field.optionLabels?.[option] ?? option }));
}

/** The choices of several published forms, first-seen order, each once. */
export function mergeTrackChoices(definitions: Iterable<unknown>): TrackChoice[] {
  const byValue = new Map<string, TrackChoice>();
  for (const definition of definitions) {
    for (const choice of trackChoicesFromDefinition(definition)) {
      if (!byValue.has(choice.value)) byValue.set(choice.value, choice);
    }
  }
  return [...byValue.values()];
}

/**
 * The only fields a teacher receives for a person on a track roster: a name and a club. `key` is a list position, not
 * an attendee, person or registration id.
 */
export const TRACK_ROSTER_ROW_KEYS = ["key", "firstName", "lastName", "clubName"] as const;
export type TrackRosterRow = { key: string; firstName: string; lastName: string; clubName: string };

export const NO_CLUB_LABEL = "No club listed";
export const TRACK_NOT_YOURS_MESSAGE = "That track isn't one of yours.";

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The club a registrant named: the form's club-directory question (the templates call it `pathfinder_club`), or the
 * text typed beside it when the club is not listed. Nothing else is read from the answers.
 */
export function clubFromAnswers(definition: unknown, registrationAnswers: Record<string, unknown>, attendeeAnswers: Record<string, unknown>) {
  const parsed = registrationFormDefinitionSchema.safeParse(definition);
  const fields = parsed.success ? parsed.data.sections.flatMap((section) => section.fields) : [];
  const field = fields.find((candidate) => candidate.optionSource === "CLUBS_DIRECTORY")
    ?? fields.find((candidate) => candidate.key === "pathfinder_club" || candidate.key === "club_name");
  const key = field?.key ?? "pathfinder_club";
  const answers = field?.scope === "ATTENDEE" ? attendeeAnswers : registrationAnswers;
  const chosen = text(answers[key]);
  const name = !chosen || chosen === "Not listed" ? text(answers[`${key}_other`]) : chosen;
  return name || NO_CLUB_LABEL;
}

export function sortTrackRoster(rows: readonly Omit<TrackRosterRow, "key">[]): TrackRosterRow[] {
  return [...rows]
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.clubName.localeCompare(b.clubName))
    .map((row, index) => ({ key: String(index), ...row }));
}
