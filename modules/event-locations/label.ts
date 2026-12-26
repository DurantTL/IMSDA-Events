/**
 * A location's name, with inactive ones marked the way LocationFilter marks them. A plain module on purpose: the
 * check-in page calls this on the server, which cannot call a function exported from a "use client" file.
 */
export function deskLocationLabel(location: { name: string; isActive?: boolean }) {
  return `${location.name}${location.isActive === false ? " (inactive)" : ""}`;
}
