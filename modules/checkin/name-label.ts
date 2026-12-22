import type { BadgeLabel } from "@/modules/checkin/badge-labels";

/**
 * One name label for a Brother QL-820NWB on a DK-1202 roll (#894): 62 mm wide,
 * 100 mm long, printed from the browser (AirPrint or Mopria). The paper is
 * portrait, so the printed page is 62 x 100 mm with no margin.
 */
export const nameLabelWidthMm = 62;
export const nameLabelHeightMm = 100;
export const nameLabelPrintPageRule = `@page { size: ${nameLabelWidthMm}mm ${nameLabelHeightMm}mm; margin: 0; }`;

/**
 * What prints, and nothing else. Same content rules as the Avery badges: the
 * attendee's name, the attendee-type line and the event title. No confirmation
 * code, birth date, shirt size, group, contact or health data ever reaches the
 * page or the paper.
 */
export type NameLabel = {
  firstName: string;
  lastName: string;
  attendeeTypeLabel: string;
  eventName: string;
};

export function buildNameLabel(
  labels: readonly BadgeLabel[],
  attendeeId: string,
  eventName: string,
): NameLabel | null {
  const label = labels.find((candidate) => candidate.attendeeId === attendeeId);
  if (!label) return null;
  return {
    firstName: label.firstName,
    lastName: label.lastName,
    attendeeTypeLabel: label.attendeeTypeLabel,
    eventName,
  };
}

/**
 * The character count the label's font size is fitted to. A name breaks only at
 * a space or a hyphen, so the size is fitted to its longest unbroken part and a
 * word is not split unless it is longer than one line holds at the smallest
 * size. The size is also kept small enough for the whole name to fit in three
 * lines (with a sixth to spare for ragged breaks).
 */
export function nameLabelFitChars(name: string) {
  const parts = name.split(/(?<=[\s-])/).map((part) => Array.from(part.trim()).length);
  const longest = Math.max(1, ...parts);
  const total = Array.from(name.trim()).length;
  return Math.max(longest, Math.ceil((total * 1.15) / 3));
}
