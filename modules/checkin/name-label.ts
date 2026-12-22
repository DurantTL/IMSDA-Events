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

/** A name longer than this wraps to a second line (at a space, a hyphen or, last, anywhere). */
export const nameLabelOneLineChars = 14;

/**
 * The character count the label's font size is fitted to. A short name is fitted
 * to one line. A longer one is fitted to two lines, with a fifth to spare for
 * the break, so it wraps at a larger size instead of shrinking to the floor.
 */
export function nameLabelFitChars(name: string) {
  const length = Math.max(1, Array.from(name).length);
  return length <= nameLabelOneLineChars ? length : Math.ceil((length / 2) * 1.2);
}
