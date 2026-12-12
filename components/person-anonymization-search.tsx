"use client";

import { useEffect, useId, useState } from "react";
import { useClientSearch, useSearchTicket } from "@/components/search-as-you-type";
import styles from "@/components/person-anonymization.module.css";

type Result = { personId: string; name: string; email: string | null; anonymized: boolean };

/**
 * Find the person for an approved anonymization request (#1519). It searches as you type (docs/SITE-RULES.md S1, S2, S4):
 * the empty box lists the first people, typing narrows them, and Enter or the Search button applies at once. The words go
 * to a system-administrator-only route by fetch and never into the page address; every search is audited there (ids and
 * query length only). The box keeps focus while the list updates, and the count is announced politely (S5).
 */
export function PersonAnonymizationSearch() {
  const id = useId();
  const { term, applyNow, pending, inputProps } = useClientSearch("");
  const ticket = useSearchTicket();
  const [results, setResults] = useState<Result[] | null>(null);
  const [limit, setLimit] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const mine = ticket.next();
    const controller = new AbortController();
    fetch(`/api/people/anonymization-search?q=${encodeURIComponent(term.trim())}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as { message?: string; results?: Result[]; limit?: number };
        if (!ticket.isCurrent(mine)) return;
        if (!response.ok) {
          setError(body.message ?? "The search could not be completed.");
          return;
        }
        setError("");
        setResults(body.results ?? []);
        setLimit(body.limit ?? 0);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted || !ticket.isCurrent(mine)) return;
        if (caught instanceof DOMException && caught.name === "AbortError") return;
        setError("The search could not be completed. Check your connection and try again.");
      });
    return () => controller.abort();
  }, [term, ticket]);

  const status = error
    ? ""
    : results === null || pending
      ? "Searching…"
      : results.length === 0
        ? "No one matches that search. Check the spelling, or try part of the email address."
        : limit > 0 && results.length >= limit
          ? `The first ${results.length} matches are listed. Add more of the name or email to narrow them.`
          : `${results.length} ${results.length === 1 ? "person matches" : "people match"}.`;

  return (
    <div className={styles.section}>
      <form
        className={styles.section}
        role="search"
        aria-label="Find a person to anonymize"
        onSubmit={(event) => {
          event.preventDefault();
          applyNow();
        }}
      >
        <label className={styles.label} htmlFor={`${id}-query`}>Name or email</label>
        <div className={styles.row}>
          <input
            id={`${id}-query`}
            className={styles.input}
            type="search"
            autoComplete="off"
            maxLength={100}
            aria-describedby={`${id}-help`}
            {...inputProps}
          />
          <button type="submit" className="secondary-button">Search</button>
        </div>
        <p className={styles.help} id={`${id}-help`}>Each search and each person you open is recorded in the audit log.</p>
      </form>
      <p className={styles.text} role="status" aria-live="polite">{status}</p>
      <p className={styles.warning} role="alert">{error}</p>
      {results && results.length > 0 ? (
        <ul className={styles.list}>
          {results.map((result) => (
            <li key={result.personId} className={styles.card}>
              <span>
                <strong translate="no">{result.name}</strong>
                {result.email ? <span className={styles.meta} translate="no"> · {result.email}</span> : null}
                {result.anonymized ? <span className={styles.meta}> · Already anonymized</span> : null}
              </span>
              <a className="secondary-button" href={`/people/anonymize?person=${encodeURIComponent(result.personId)}`} aria-label={`Review ${result.name}`}>Review</a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
