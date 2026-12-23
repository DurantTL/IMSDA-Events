/**
 * Honors that came from a class schedule uploaded as a catalog file: each class became its own "honor" (a code like
 * CH1BIOSAFETY, a description with the class's location and session). Pure, so the catalog page and the combine step
 * read them the same way. Nothing here changes anything.
 */
import { normalizeHonorText, stripZeroWidth } from "@/modules/honors/domain";

export type ClassListHonor = { id: string; code: string; name: string; description: string; isActive: boolean; kind: string };

/** A description written for a class ("Location: … | Session: …"), not for an honor. */
function looksLikeClassListing(description: string | null | undefined) {
  return /\bLocation:[^|]*\|\s*Session:/i.test(description ?? "");
}

/** The description signature, or a class-list code prefix: CH1 or CH2 run straight into the name, with no dash. */
export function isClassListEntry(honor: { code: string; description: string }) {
  return looksLikeClassListing(honor.description) || /^CH[12][A-Z]+[0-9]?[A-Z]*$/.test(honor.code);
}

/** A name as a person would compare it: no accents or punctuation ("Decoupage" is "Découpage"), and "Papier" is "Paper". */
export const honorNameKey = (name: string) => normalizeHonorText(stripZeroWidth(name))
  .normalize("NFKD")
  .replace(/\p{M}+/gu, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim()
  .replace(/\bpapier\b/g, "paper");

/** The names to try, best first. A trailing 1 or 2 on a class-list entry is only a second session of the same honor. */
function candidateKeys(name: string) {
  const exact = honorNameKey(name);
  const unnumbered = exact.replace(/ [12](?= advanced$|$)/, "");
  return unnumbered === exact ? [exact] : [exact, unnumbered];
}

/**
 * The real honor each class-list entry seems to repeat, keyed by the entry's id; null when no honor has that name.
 * "Advanced" is part of the name, so an advanced entry only matches an advanced honor. An active, standard honor is
 * preferred when two share a name.
 */
export function suggestRealHonors<T extends ClassListHonor>(honors: readonly T[]) {
  const rank = (honor: T) => (honor.isActive ? 0 : 2) + (honor.kind === "STANDARD" ? 0 : 1);
  const real = new Map<string, T>();
  for (const honor of honors) {
    if (isClassListEntry(honor)) continue;
    const name = honorNameKey(honor.name);
    const held = real.get(name);
    if (!held || rank(honor) < rank(held)) real.set(name, honor);
  }
  return honors.filter(isClassListEntry).map((entry) => ({
    entry,
    suggestion: candidateKeys(entry.name).map((name) => real.get(name)).find((found) => found !== undefined) ?? null,
  }));
}
