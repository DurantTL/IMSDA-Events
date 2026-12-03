"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Ban, Printer } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CodeValue, ExactValue } from "@/components/exact-value";
import { notSavedMessage } from "@/components/form-message";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import { FormErrorSummary, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { CLUB_AWARDS_PRINT_MAX, CLUB_AWARD_NAME_MAX, parseClubAwardName, type ClubAwardClubOption, type IssuedClubAwardRow } from "@/modules/club-certificates/club-award-domain";
import { formatCertificateCode, formatCompletionDate, isCalendarDate } from "@/modules/club-certificates/domain";
import styles from "@/components/club-certificates.module.css";

/**
 * The award name, the date and the clubs to print for (#2052). It is a plain form that opens the print page (a GET), so it
 * shows a preview and records nothing, and works the same with or without scripts; the browser holds the name to one line and the limit. The server checks again,
 * and only an active conference club gets a certificate. Nothing is sent to anyone.
 */
export function ClubAwardForm({ clubs }: { clubs: ClubAwardClubOption[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const tooMany = picked.length > CLUB_AWARDS_PRINT_MAX;
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  /** The shared summary instead of the browser's bubbles: each missing answer links to its control. A valid form goes on to the print page. */
  function check(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const problems: ErrorSummaryItem[] = [];
    if (!parseClubAwardName(data.get("award"))) problems.push({ targetId: "club-award-name", message: `Award name: enter a name of up to ${CLUB_AWARD_NAME_MAX} characters.` });
    if (!isCalendarDate(data.get("date"))) problems.push({ targetId: "club-award-date", message: "Award date: pick a date." });
    if (picked.length === 0) problems.push({ targetId: clubs[0] ? `club-award-club-${clubs[0].id}` : null, message: "Clubs: pick at least one club." });
    if (picked.length > CLUB_AWARDS_PRINT_MAX) problems.push({ targetId: clubs[0] ? `club-award-club-${clubs[0].id}` : null, message: `Clubs: choose at most ${CLUB_AWARDS_PRINT_MAX} at a time.` });
    if (problems.length > 0) {
      event.preventDefault();
      showSummary(problems);
    } else clearSummary();
  }
  if (clubs.length === 0) return <p className="inline-notice">There are no active clubs to pick from yet.</p>;
  return (
    <form action="/admin/clubs/awards/print" className={styles.fieldset} method="get" noValidate onSubmit={check}>
      {summaryItems.length > 0 && <FormErrorSummary action="printing" items={summaryItems} ref={summaryRef} />}
      <div className={styles.filters}>
        <div className={styles.field}>
          <label htmlFor="club-award-name">Award name</label>
          <input id="club-award-name" maxLength={CLUB_AWARD_NAME_MAX} name="award" required type="text" />
        </div>
        <div className={styles.field}>
          <label htmlFor="club-award-date">Award date</label>
          <input id="club-award-date" name="date" required type="date" />
        </div>
      </div>
      <fieldset className={styles.fieldset}>
        <legend className={styles.meta}>Clubs to print for</legend>
        <div className={styles.actions}>
          <button className="secondary-button" onClick={() => setPicked(clubs.map((club) => club.id))} type="button">Select all</button>
          <button className="secondary-button" onClick={() => setPicked([])} type="button">Select none</button>
          <span aria-live="polite" className={styles.meta}>{`${picked.length} selected`}</span>
        </div>
        <ul className={styles.items}>
          {clubs.map((club) => {
            const inputId = `club-award-club-${club.id}`;
            return (
              <li className={styles.item} key={club.id}>
                <label htmlFor={inputId}>
                  <input
                    checked={picked.includes(club.id)}
                    id={inputId}
                    name="club"
                    onChange={(event) => setPicked((current) => (event.target.checked ? [...current.filter((id) => id !== club.id), club.id] : current.filter((id) => id !== club.id)))}
                    type="checkbox"
                    value={club.id}
                  />
                  <span>{club.name}{club.city && <span className={styles.meta}>{` · ${club.city}`}</span>}</span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      {tooMany && summaryItems.length === 0 && <p className="inline-notice" role="alert">{`Choose at most ${CLUB_AWARDS_PRINT_MAX} clubs at a time.`}</p>}
      <div className={styles.actions}>
        <button className="primary-button" type="submit"><Printer aria-hidden="true" size={16} /> Print certificates</button>
      </div>
    </form>
  );
}

/** A stored instant as a long date in the conference time zone (Central). */
const issuedDate = (iso: string) => conferenceDateFormat({ dateStyle: "long" }).format(new Date(iso));

function WithdrawButton({ row }: { row: IssuedClubAwardRow }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function withdraw() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/club-award-certificates/${encodeURIComponent(row.id)}/void`, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(result.message ?? "That could not be withdrawn.");
      }
      setConfirming(false);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be withdrawn."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="secondary-button" onClick={() => { setError(""); setConfirming(true); }} type="button">
        <Ban aria-hidden="true" size={16} /> Withdraw<span className="sr-only">{` ${formatCertificateCode(row.code)}, ${row.clubName}: ${row.awardName}`}</span>
      </button>
      <ConfirmDialog
        busy={busy}
        busyLabel="Withdrawing…"
        confirmLabel="Withdraw certificate"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void withdraw()}
        open={confirming}
        title={`Withdraw certificate ${formatCertificateCode(row.code)}?`}
      >
        <p>{`This withdraws the certificate for ${row.clubName}: ${row.awardName}. Anyone who checks its number will be told it is no longer valid. The record is kept. If you print it again, it gets a new number.`}</p>
      </ConfirmDialog>
    </>
  );
}

/** The club award certificates issued so far (#2052), newest first, each valid one with a Withdraw button that asks first. */
export function IssuedClubAwards({ rows, total }: { rows: IssuedClubAwardRow[]; total: number }) {
  if (rows.length === 0) return <p className="inline-notice">No club award certificates have been printed yet. Each one you record gets a verification number and shows up here.</p>;
  return (
    <>
      <p className={styles.meta}>{total > rows.length ? `The latest ${rows.length} are listed; ${total} certificates have been printed in all.` : `${total} printed ${total === 1 ? "certificate" : "certificates"}.`}</p>
      <ul className={styles.issued}>
        {rows.map((row) => (
          <li className={styles.issuedItem} key={row.id}>
            <div className={styles.issuedText}>
              <CodeValue code={formatCertificateCode(row.code)} />
              <span><ExactValue>{row.clubName}</ExactValue>{": "}<ExactValue>{row.awardName}</ExactValue></span>
              <span className={styles.meta}>{`Awarded ${formatCompletionDate(row.awardDate)} · printed ${issuedDate(row.issuedAt)}`}</span>
              <span className={row.voidedAt ? styles.voided : styles.valid}>{row.voidedAt ? `Withdrawn on ${issuedDate(row.voidedAt)}` : "Valid"}</span>
            </div>
            {!row.voidedAt && <WithdrawButton row={row} />}
          </li>
        ))}
      </ul>
    </>
  );
}
