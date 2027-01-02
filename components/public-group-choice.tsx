"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useUi } from "@/components/i18n/shared-words";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import type { SelfChoiceView } from "@/modules/attendee-groups/domain";
import styles from "@/components/public-group-choice.module.css";

type Chooser = SelfChoiceView["choosers"][number];
/** The list's value for people who are in different groups now. */
const SPLIT = "split";
const currentOf = (chooser: Chooser) => (chooser.split ? SPLIT : chooser.groupId ?? "");
const keyOf = (view: SelfChoiceView, chooser: Chooser) => `group-choice-${view.groupTypeId}-${chooser.attendeeIds[0]}`;

/** Choosing a group on a registrant's private link (#2444). The server decides what is allowed; this only shows it. */
export function PublicGroupChoice({ token, initialView }: { token: string; initialView: SelfChoiceView[] }) {
  const { w, lang } = useUi();
  const [views, setViews] = useState(initialView);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ key: string; text: string; failed: boolean } | null>(null);
  // The control used is disabled afterwards, so focus goes to its result.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    if (focusKey) document.getElementById(`${focusKey}-status`)?.focus();
  }, [focusKey, message]);
  const router = useRouter();
  useUnsavedChangesGuard(views.some((view) => view.choosers.some((chooser) => {
    const choice = picked[keyOf(view, chooser)];
    return !chooser.locked && choice !== undefined && choice !== currentOf(chooser);
  })));

  const failure = (code: string | undefined) => {
    if (code === "GROUP_FULL") return w("That group is full now. Choose another one.");
    if (code === "NOT_FOUND" || code === "REGISTRATION_ACCESS_UNAVAILABLE") return w("Choosing a group is no longer open. Reload the page.");
    if (code === "FORBIDDEN") return w("The event team chooses this group. Contact them to change it.");
    if (code === "RATE_LIMITED") return w("Too many changes at once. Try again later.");
    return w("That didn't work. Reload the page and try again.");
  };

  async function save(view: SelfChoiceView, chooser: Chooser, groupId: string | null) {
    const key = keyOf(view, chooser);
    setBusy(key);
    setMessage(null);
    setFocusKey(null);
    try {
      const response = await fetch(`/api/public/manage/${encodeURIComponent(token)}/groups`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ groupTypeId: view.groupTypeId, attendeeIds: chooser.attendeeIds, groupId }),
      });
      const body = await response.json().catch(() => ({})) as { view?: SelfChoiceView[]; error?: string };
      if (!response.ok || !body.view) {
        // Only while this row is still there, so the message under it stays on the page.
        if (body.view?.some((next) => next.choosers.some((row) => keyOf(next, row) === key))) {
          setViews(body.view);
          setPicked((current) => { const next = { ...current }; delete next[key]; return next; });
        }
        setMessage({ key, text: failure(body.error), failed: true });
        return;
      }
      setViews(body.view);
      setPicked((current) => { const next = { ...current }; delete next[key]; return next; });
      setMessage({ key, text: groupId ? w("Group chosen.") : w("You left the group."), failed: false });
      // The list of assigned groups elsewhere on the page is read again.
      router.refresh();
    } catch {
      setMessage({ key, text: w("Check your connection and try again."), failed: true });
    } finally {
      setBusy(null);
      setFocusKey(key);
    }
  }

  const places = (count: number) => (count === 0 ? w("Full") : w(count === 1 ? "{count} place left" : "{count} places left", { count }));

  return (
    <section aria-labelledby="group-choice-title" className="public-manage-card">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{w("Groups")}</p>
        <h2 id="group-choice-title">{w("Choose your group")}</h2>
        <p>{w("You can change your choice until the event starts.")}</p>
      </div>
      <ul className={styles.list}>
        {views.flatMap((view) => view.choosers.map((chooser) => {
          const key = keyOf(view, chooser);
          const names = chooser.names.join(", ");
          const current = currentOf(chooser);
          const open = new Set(chooser.openGroupIds);
          const value = picked[key] === "" || (picked[key] !== undefined && open.has(picked[key]!)) ? picked[key]! : current;
          const shown = view.groups.find((group) => group.id === value);
          const result = message?.key === key ? message : null;
          return (
            <li className={styles.row} key={key}>
              <h3 lang={lang()}><span translate="no">{view.typeName}</span>: <span translate="no">{names}</span></h3>
              {chooser.locked ? (
                <p className={styles.note}>{w("The event team chooses this group. Contact them to change it.")}</p>
              ) : (
                <form
                  className={styles.form}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (value !== current && value !== SPLIT) void save(view, chooser, value || null);
                  }}
                >
                  <label className="sr-only" htmlFor={key}>{w("{type} for {names}", { type: view.typeName, names })}</label>
                  <select id={key} onChange={(event) => { setMessage(null); setPicked((all) => ({ ...all, [key]: event.target.value })); }} value={value}>
                    {chooser.split && <option disabled value={SPLIT}>{w("In different groups")}</option>}
                    <option value="">{w("No group yet")}</option>
                    {view.groups.map((group) => (
                      <option disabled={!open.has(group.id)} key={group.id} translate="no" value={group.id}>
                        {group.name} · {group.id === current ? w("Your group") : places(group.placesLeft)}
                      </option>
                    ))}
                  </select>
                  {shown && (shown.locationText || shown.leaderName) && (
                    <p className={styles.note}>
                      {shown.locationText && <span>{w("Location:")} <span translate="no">{shown.locationText}</span></span>}
                      {shown.leaderName && <span>{w("Leader:")} <span translate="no">{shown.leaderName}</span></span>}
                    </p>
                  )}
                  <button aria-label={w("Save {type} for {names}", { type: view.typeName, names })} className="secondary-button" disabled={busy !== null || value === current} type="submit">{w(busy === key ? "Saving…" : "Save group")}</button>
                </form>
              )}
              <p className={result?.failed ? styles.error : styles.status} id={`${key}-status`} role="status" tabIndex={-1}>{result?.text ?? ""}</p>
            </li>
          );
        }))}
      </ul>
    </section>
  );
}
