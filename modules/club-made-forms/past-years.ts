import { isEarlierClubYear } from "@/modules/club-forms/past-years-domain";

/**
 * Past years for club-made forms (#2099, following "Start the new year" of #1323). Pure grouping: once the club has
 * started the current year, forms whose club year is earlier move into collapsed Past years lists. A draft's club year is
 * already the current one (see `listMadeForms`), so drafts stay current. Nothing is deleted or closed.
 */

export type MadeFormsByYear<F> = {
  current: F[];
  /** Newest club year first. Empty until the club has started the new year. */
  pastYears: Array<{ clubYear: string; forms: F[] }>;
};

export function groupMadeFormsByYear<F extends { clubYear: string }>(forms: F[], startedClubYear: string | null): MadeFormsByYear<F> {
  if (!startedClubYear) return { current: forms, pastYears: [] };
  const current: F[] = [];
  const years = new Map<string, F[]>();
  for (const form of forms) {
    if (isEarlierClubYear(form.clubYear, startedClubYear)) years.set(form.clubYear, [...(years.get(form.clubYear) ?? []), form]);
    else current.push(form);
  }
  // Club years are "YYYY-YY", so they sort as text.
  const pastYears = [...years.entries()].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0)).map(([clubYear, group]) => ({ clubYear, forms: group }));
  return { current, pastYears };
}
