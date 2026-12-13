/**
 * What a Camp Meeting wristband QR code carries (#683).
 *
 * UNKNOWN, on purpose. The cafe scans the child's code to look up the camper's
 * meal connection amount in the cafe's own system, but the cafe account or ID
 * value and its format have not been supplied yet. Nothing here invents one.
 *
 * This is the ONLY place that decides the payload. Until the real format is
 * confirmed it returns a fixed placeholder that:
 *   - is the same for every child, so it identifies no one;
 *   - is not an attendee check-in pass and not a meal-redemption token, so a
 *     scan of it can never check anyone in or spend a meal;
 *   - is reported as `configured: false`, which makes the page show a staff
 *     warning and stamp every label SAMPLE.
 *
 * When the owner sends the format, replace `cafeReferenceFor` (and set
 * `CAFE_REFERENCE_CONFIGURED` to true) and nothing else needs to change. A QR
 * label never establishes a meal balance by itself; amount-loading stays in
 * the cafe system.
 */

/** Flip to true only when `cafeReferenceFor` returns the cafe's real value. */
export const CAFE_REFERENCE_CONFIGURED = false;

export const CAFE_PLACEHOLDER_PAYLOAD = "CAFE-REFERENCE-NOT-CONFIGURED";

export type CafeReference = {
  /** The text encoded in the QR code. */
  payload: string;
  /** False while the payload is the placeholder; the sheet is not final. */
  configured: boolean;
};

/** The wristband QR payload for one attendee. */
export function cafeReferenceFor(attendee: { attendeeId: string }): CafeReference {
  void attendee; // The placeholder is the same for everyone; the real value will come from the attendee.
  return { payload: CAFE_PLACEHOLDER_PAYLOAD, configured: CAFE_REFERENCE_CONFIGURED };
}
