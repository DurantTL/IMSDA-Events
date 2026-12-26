/**
 * The staff "Nearly full" label on a lodging type: five or fewer spots left on its busiest night (the older housing
 * plugin's threshold). Spots are rooms for a room-type category and people for any other, counted as the registration
 * form counts them. A type nobody has taken from yet is not labelled, however small it is.
 */
export const NEARLY_FULL_SPOTS = 5;

export function typeFillLabel(perNight: Readonly<Record<string, number | null>>, taken: ReadonlyMap<string, number> | undefined, nights: readonly string[]): string | null {
  let left: number | null = null;
  for (const night of nights) {
    const limit = perNight[night];
    const used = taken?.get(night) ?? 0;
    if (limit === null || limit === undefined || used === 0) continue;
    left = Math.min(left ?? Number.MAX_SAFE_INTEGER, Math.max(0, limit - used));
  }
  if (left === null || left > NEARLY_FULL_SPOTS) return null;
  return left === 0 ? "Full" : `Nearly full: ${left} left`;
}
