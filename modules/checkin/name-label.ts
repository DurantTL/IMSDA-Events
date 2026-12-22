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

/** The smallest size, in CSS pixels (11pt), a fitted name is shrunk to. */
const smallestNamePx = 11 * (96 / 72);

/**
 * Shrinks the names until every word fits the label's width and both names fit
 * the space between the event and the attendee type. A word still too wide at
 * the smallest size is the one case that is split.
 */
export function fitNameLabel(card: HTMLElement) {
  const box = card.querySelector<HTMLElement>("[data-names]");
  const names = Array.from(card.querySelectorAll<HTMLElement>("[data-name]"));
  if (!box || names.length === 0) return;
  for (const name of names) {
    name.style.fontSize = "";
    name.style.overflowWrap = "";
  }
  const size = (name: HTMLElement) => Number.parseFloat(getComputedStyle(name).fontSize);
  const shrink = (name: HTMLElement) => {
    const current = size(name);
    if (!(current > smallestNamePx)) return false;
    name.style.fontSize = `${Math.max(smallestNamePx, current - 1)}px`;
    return true;
  };
  for (const name of names) {
    while (name.scrollWidth > name.clientWidth && shrink(name));
    if (name.scrollWidth > name.clientWidth) name.style.overflowWrap = "anywhere";
  }
  // The first name is never printed smaller than the last.
  const [first, last] = names;
  if (first && last && size(last) > size(first)) last.style.fontSize = `${size(first)}px`;
  while (box.scrollHeight > box.clientHeight) {
    // Both shrink together so the first name stays the larger of the two.
    if (names.map(shrink).every((shrunk) => !shrunk)) break;
  }
}
