"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Money } from "@/components/exact-value";
import { useUi } from "@/components/i18n/shared-words";
import { useConfirm } from "@/components/use-confirm";
import { formatCents } from "@/modules/payments/format-cents";
import type { RegistrantPerson, RegistrantSessionView, RegistrantTime } from "@/modules/event-sessions/signup-domain";
import styles from "@/components/public-session-signup.module.css";

type Words = ReturnType<typeof useUi>["w"];
const spots = (w: Words, time: RegistrantTime) => (
  time.cancelled ? w("Cancelled") : time.spotsLeft === null ? "" : time.spotsLeft === 0 ? w("Full") : w(time.spotsLeft === 1 ? "{count} spot left" : "{count} spots left", { count: time.spotsLeft })
);

/** Session sign-up on a registrant's private link (#207). The server decides what is allowed; this only shows it. */
export function PublicSessionSignup({ token, initialView }: { token: string; initialView: RegistrantSessionView }) {
  const { w, lang } = useUi();
  const [view, setView] = useState(initialView);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ attendeeId: string; text: string; failed: boolean } | null>(null);
  // The control used may be disabled or gone afterwards, so focus goes to that person's result.
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId, message]);
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const timeById = new Map(view.times.map((time) => [time.id, time]));

  /** `feeCents` is what this change adds or takes off, so the balance elsewhere on the page is read again. */
  async function send(method: "POST" | "DELETE", attendeeId: string, occurrenceId: string, done: string, feeCents: number) {
    setBusy(attendeeId);
    setMessage(null);
    setFocusId(null);
    try {
      const response = await fetch(`/api/public/manage/${encodeURIComponent(token)}/sessions`, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ attendeeId, occurrenceId, ...(method === "POST" ? { expectedFeeCents: feeCents } : {}) }), cache: "no-store",
      });
      const body = await response.json().catch(() => ({})) as { view?: RegistrantSessionView | null; message?: string };
      if (!response.ok || body.view === undefined) throw new Error(body.message ?? w("That didn't work. Reload the page and try again."));
      // Nothing left to show, for example when the last listed time was cancelled: the page drops the card.
      if (body.view === null) { window.location.reload(); return; }
      setView(body.view);
      setPicked((current) => ({ ...current, [attendeeId]: "" }));
      setMessage({ attendeeId, text: done, failed: false });
      if (feeCents > 0) router.refresh();
    } catch (error) {
      setMessage({ attendeeId, text: error instanceof TypeError ? w("Check your connection and try again.") : (error as Error).message, failed: true });
    } finally {
      setBusy(null);
      setFocusId(`session-signup-${attendeeId}-status`);
    }
  }

  async function remove(entry: RegistrantPerson, time: RegistrantTime) {
    const fee = entry.fees[time.id] ?? 0;
    // Payment wording stays English, like the rest of the money lines (#2057).
    const money = fee > 0 ? ` The ${formatCents(fee)} fee comes off the balance. Nothing is refunded automatically.` : "";
    if (!(await confirm({ title: w("Remove this session?"), body: `${w("{name} will give up their place in {title}, {when}.", { name: entry.name, title: time.title, when: time.when })}${money}`, confirmLabel: w("Remove"), cancelLabel: w("Keep it"), destructive: true }))) return;
    await send("DELETE", entry.attendeeId, time.id, w("Removed."), fee);
  }

  function person(entry: RegistrantPerson, index: number) {
    const choices = view.times.filter((time) => !entry.signedUp.includes(time.id) && !time.cancelled && !time.hidden);
    const value = picked[entry.attendeeId] && !entry.unavailable[picked[entry.attendeeId]!] && !entry.signedUp.includes(picked[entry.attendeeId]!) ? picked[entry.attendeeId]! : "";
    const selectId = `session-signup-${entry.attendeeId}`;
    const result = message?.attendeeId === entry.attendeeId ? message : null;
    return (
      <li className={styles.person} key={entry.attendeeId}>
        <h3 translate="no">{entry.name}</h3>
        {entry.signedUp.length === 0 ? (
          <p className={styles.note}>{w("Not signed up for anything yet.")}{view.readOnly ? "" : ` ${w("Choose a session below.")}`}</p>
        ) : (
          <ul className={styles.picks}>
            {entry.signedUp.map((id) => {
              const time = timeById.get(id);
              return time ? (
                <li key={id}>
                  <span>
                    <strong translate={time.hidden ? undefined : "no"}>{time.title}</strong>
                    <br />
                    <span lang={lang()}>{time.when}</span>
                    {time.cancelled && <> {w("(cancelled)")}</>}
                    {!time.cancelled && (entry.fees[id] ?? 0) > 0 && (
                      <>
                        <br />
                        <span lang={lang()}>Session fee: <Money cents={entry.fees[id]!} /></span>
                      </>
                    )}
                    {time.hidden && (
                      <>
                        <br />
                        {w("To change this time, contact the event office.")}
                      </>
                    )}
                  </span>
                  {!view.readOnly && !time.started && !time.hidden && (
                    <button aria-label={w("Remove {name} from {title}, {when}", { name: entry.name, title: time.title, when: time.when })} className="secondary-button" disabled={busy !== null} onClick={() => void remove(entry, time)} type="button">{w("Remove")}</button>
                  )}
                </li>
              ) : null;
            })}
          </ul>
        )}
        {!view.readOnly && choices.length > 0 && (
          <form
            className={styles.add}
            onSubmit={(event) => {
              event.preventDefault();
              if (value) void send("POST", entry.attendeeId, value, w("Signed up."), timeById.get(value)?.feeCents ?? 0);
            }}
          >
            <label htmlFor={selectId}>{w("Add a session for")} <span translate="no">{entry.name}</span></label>
            <select id={selectId} onChange={(event) => { setMessage(null); setPicked((current) => ({ ...current, [entry.attendeeId]: event.target.value })); }} value={value}>
              <option value="">{w("Choose a session")}</option>
              {choices.map((time) => (
                <option disabled={Boolean(entry.unavailable[time.id])} key={time.id} translate="no" value={time.id}>
                  {time.title} · {time.when}{time.feeCents > 0 ? ` · ${formatCents(time.feeCents)} fee` : ""}{entry.unavailable[time.id] ? ` (${entry.unavailable[time.id]})` : ""}
                </option>
              ))}
            </select>
            <button aria-label={w("Sign up {name}", { name: entry.name })} className="secondary-button" disabled={busy !== null || !value} type="submit">{w(busy === entry.attendeeId ? "Saving…" : "Sign up")}</button>
          </form>
        )}
        <p className={result?.failed ? styles.error : styles.status} id={`session-signup-${entry.attendeeId}-status`} role="status" tabIndex={-1} lang={result ? lang(result.text) : undefined}>{result ? w(result.text) : ""}</p>
        {index < view.people.length - 1 && <hr className={styles.rule} />}
      </li>
    );
  }

  return (
    <section aria-labelledby="session-signup-title" className="public-manage-card">
      {confirmDialog}
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{w("Sessions")}</p>
        <h2 id="session-signup-title">{w("Session sign-up")}</h2>
        <p>{w(view.readOnly ? "These are the sessions signed up for." : "Choose sessions for each person. You can change this until a session starts.")}</p>
        {!view.readOnly && view.times.some((time) => time.feeCents > 0) && <p lang={lang()}>Some sessions have a fee. It is added to your balance when you sign up.</p>}
      </div>
      <ul className={styles.times}>
        {view.times.filter((time) => !time.hidden).map((time) => (
          <li key={time.id}>
            <strong translate="no">{time.title}</strong>
            <span lang={lang()}>{time.when}</span>
            {time.feeCents > 0 && <span lang={lang()}>Fee: <Money cents={time.feeCents} /> per person</span>}
            {time.location && <span>{w("Location:")} <span translate="no">{time.location}</span></span>}
            {time.leader && <span>{w("Leader:")} <span translate="no">{time.leader}</span></span>}
            {spots(w, time) && <span>{spots(w, time)}</span>}
            {time.instructions && <span className={styles.instructions} translate="no">{time.instructions}</span>}
          </li>
        ))}
      </ul>
      <ul className={styles.people}>{view.people.map(person)}</ul>
    </section>
  );
}
