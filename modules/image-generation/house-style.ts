/**
 * The house style for AI header images (#1913 part 2). Pure: no database, no network, so the page and the tests load it.
 *
 * Staff type a short description of the scene. The words around it (wide banner, photo-realistic, soft light, a dark
 * lower third with no text) are added here, never typed, so every header looks like it belongs to the same site.
 */

import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";

export const HEADER_WIDTH = 1920;
export const HEADER_HEIGHT = 800;
/** The site's dark navy (`--imsda-navy-deep`). The bottom third fades into it so the title stays readable. */
export const HEADER_NAVY = { r: 0x00, g: 0x2c, b: 0x45 } as const;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
export const DEFAULT_OPTIONS = 3;
export const MAX_DESCRIPTION_LENGTH = 300;
export const MIN_DESCRIPTION_LENGTH = 5;

export const STYLE_PRESETS = [
  { id: "natural", label: "Natural light", help: "Soft daylight, true colors.", wording: "natural soft daylight, true-to-life colors" },
  { id: "golden", label: "Golden hour", help: "Warm low sun.", wording: "warm golden-hour light with long soft shadows" },
  { id: "misty", label: "Misty morning", help: "Cool haze and calm.", wording: "cool misty dawn light, gentle haze, calm mood" },
  { id: "night", label: "Evening glow", help: "Dusk with warm lights.", wording: "dusk sky with warm glowing lights, quiet mood" },
] as const;

export type StylePresetId = (typeof STYLE_PRESETS)[number]["id"];

export function isStylePresetId(value: unknown): value is StylePresetId {
  return STYLE_PRESETS.some((preset) => preset.id === value);
}

export function stylePresetLabel(id: string | null | undefined) {
  return STYLE_PRESETS.find((preset) => preset.id === id)?.label ?? null;
}

export type DescriptionCheck = { ok: true; description: string } | { ok: false; message: string };

/**
 * The description is typed by staff and sent to an outside service, so it must not carry personal details. This is a
 * plain safety net (email, phone number, web address, long digit runs), not a promise that every name is caught; the
 * page says so in words.
 */
export function checkDescription(raw: unknown): DescriptionCheck {
  if (typeof raw !== "string") return { ok: false, message: "Describe the picture you want." };
  const description = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (description.length < MIN_DESCRIPTION_LENGTH) return { ok: false, message: "Describe the picture in a few words." };
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return { ok: false, message: `Keep the description to ${MAX_DESCRIPTION_LENGTH} characters or fewer.` };
  }
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(description) || /https?:\/\/|www\./i.test(description) || /\d[\d\s().-]{6,}\d/.test(description)) {
    return { ok: false, message: "Describe the scene only. Leave out email addresses, phone numbers, web addresses and other personal details." };
  }
  return { ok: true, description };
}

/** The full prompt sent to the provider: the staff description inside the fixed house style. */
export function buildHeaderPrompt(description: string, preset: StylePresetId): string {
  const style = STYLE_PRESETS.find((entry) => entry.id === preset) ?? STYLE_PRESETS[0];
  return [
    `A wide panoramic website banner photograph: ${description}.`,
    `Photo-realistic, ${style.wording}.`,
    "Keep the main subject in the upper two thirds of the frame and the lower third calm and dark so a title can sit on it.",
    "No text, no letters, no logos, no watermarks, and no recognizable people.",
  ].join(" ");
}

export type HeaderImageRules = { count: number; description: string; preset: StylePresetId };

export function clampOptionCount(value: unknown): number {
  const n = typeof value === "number" ? Math.trunc(value) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_OPTIONS;
  return Math.min(MAX_OPTIONS, Math.max(MIN_OPTIONS, n));
}

/** "2026-12" for the conference's calendar month, which is what the monthly cap counts in. */
export function usageMonthKey(now: Date, timeZone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: CONFERENCE_TIME_ZONE, year: "numeric", month: "2-digit" }).formatToParts(now);
  }
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}
