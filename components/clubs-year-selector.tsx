"use client";

import { useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { GetFilterForm } from "@/components/get-filter-form";
import styles from "./clubs-year-selector.module.css";
import { clubYearSelectorModel } from "@/components/clubs-year-selector-model";
import { yearLabel } from "@/modules/club-rosters/home-view";

/**
 * The club year, kept in the Clubs sidebar under the search (#1245). A real GET form, so it works without scripts;
 * with scripts, choosing a year submits at once. The pages read `?year=` and nothing else here is stored.
 */
export function ClubsYearSelector() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [now] = useState(() => new Date());
  const model = clubYearSelectorModel(pathname, searchParams.get("year"), now, searchParams);
  return (
    // Keyed by the selected year, so the select follows the URL after a navigation.
    <GetFilterForm className={styles.form} data-clubs-year-form action={model.action} key={model.selected}>
      <label htmlFor="clubs-year-select">Club year</label>
      {model.carry.map(([name, value]) => <input type="hidden" name={name} value={value} key={name} />)}
      <div className={styles.controls}>
        <select
          id="clubs-year-select"
          name="year"
          defaultValue={model.selected}
        >
          {model.options.map((year) => <option key={year} value={year}>{yearLabel(year)}</option>)}
        </select>
        <button type="submit">Show</button>
      </div>
    </GetFilterForm>
  );
}
