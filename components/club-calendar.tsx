"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyApplicationLink } from "@/components/copy-application-link";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  CLUB_CALENDAR_KINDS,
  CLUB_CALENDAR_LOCATION_MAX,
  CLUB_CALENDAR_NOTES_MAX,
  CLUB_CALENDAR_TITLE_MAX,
  REMINDER_DAYS_MAX,
  REMINDER_DAYS_MIN,
  clubCalendarKindLabels,
  type AgendaEntry,
} from "@/modules/club-calendar/domain";
import { CLUB_SERIES_FREQUENCIES, clubSeriesFrequencyLabels, type ClubSeriesFrequency, type ClubSeriesScope } from "@/modules/club-calendar/series";
import type { PublicListingView } from "@/modules/club-calendar/public-listing";
import type { ClubCalendarView } from "@/modules/club-calendar/repository";
import styles from "./club-calendar.module.css";
import { useBranding } from "@/components/branding-provider";

/**
 * The club calendar page's body (#1700): month links, the agenda (each entry says in words whether it is the club's or the
 * conference's), and, for the director and deputy, a form to add an item, an edit and delete on each club item, and the
 * reminder setting. The routes check the role and the feature again and record every change.
 */

const monthLabel = (key: string) => new Date(`${key}-01T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

class RequestError extends Error {
  constructor(message: string, readonly issues: Array<{ path?: unknown[]; message?: string }> = []) {
    super(message);
  }
}

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const result = await response.json().catch(() => ({})) as { message?: string; issues?: Array<{ path?: unknown[]; message?: string }> };
  if (!response.ok) throw new RequestError(result.message ?? "That could not be saved.", result.issues);
}

type FieldKey = "kind" | "title" | "date" | "startTime" | "endTime" | "location" | "notes" | "repeat" | "until";
const FIELD_LABELS: Record<FieldKey, string> = { kind: "Type", title: "Title", date: "Date", startTime: "Start time", endTime: "End time", location: "Location", notes: "Notes", repeat: "Repeats", until: "Repeat until" };
type Values = Record<FieldKey, string>;
const emptyValues = (date = ""): Values => ({ kind: "MEETING", title: "", date, startTime: "", endTime: "", location: "", notes: "", repeat: "NONE", until: "" });

/** A choice between changing one meeting and the rest of its series (#1999). */
function ScopeChoice({ idBase, legend, noun, scope, onChange }: { idBase: string; legend: string; noun: string; scope: ClubSeriesScope; onChange: (scope: ClubSeriesScope) => void }) {
  return (
    <fieldset className={styles.fieldset}>
      <legend>{legend}</legend>
      <label className={styles.check}>
        <input checked={scope === "this"} name={`${idBase}-scope`} onChange={() => onChange("this")} type="radio" value="this" />
        This {noun} only
      </label>
      <label className={styles.check}>
        <input checked={scope === "following"} name={`${idBase}-scope`} onChange={() => onChange("following")} type="radio" value="following" />
        This {noun} and the rest of the series
      </label>
    </fieldset>
  );
}

function ItemForm({ organizationId, entry, defaultDate, onDone, meetingsArePublic = false }: { organizationId: string; entry?: AgendaEntry; defaultDate: string; onDone?: () => void; meetingsArePublic?: boolean }) {
  const router = useRouter();
  const idBase = `club-calendar-${entry?.itemId ?? "new"}`;
  const fieldId = (key: FieldKey) => `${idBase}-${key}`;
  const [values, setValues] = useState<Values>(() => entry
    ? { ...emptyValues(entry.startsOn), kind: entry.kind ?? "MEETING", title: entry.title, location: entry.location, notes: entry.notes ?? "", ...timesFrom(entry) }
    : emptyValues(defaultDate));
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const [dirty, setDirty] = useState(false);
  const [scope, setScope] = useState<ClubSeriesScope>("this");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  useUnsavedChangesGuard(dirty, entry ? "You have unsaved changes to this calendar item. Leave this page and discard them?" : "You have an unsaved calendar item. Leave this page and discard it?");

  function set(key: FieldKey, value: string) {
    setDirty(true);
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    clearSummaryField(fieldId(key));
  }

  function report(found: Partial<Record<FieldKey, string>>) {
    setErrors(found);
    showSummary((Object.keys(found) as FieldKey[]).map((key) => ({ targetId: fieldId(key), message: summaryMessage(FIELD_LABELS[key], found[key]!) })));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    clearSummary();
    const found: Partial<Record<FieldKey, string>> = {};
    if (!values.title.trim()) found.title = "Enter a title.";
    if (!values.date) found.date = "Enter a date.";
    const repeating = !entry && values.kind === "MEETING" && values.repeat !== "NONE";
    if (repeating && !values.until) found.until = "Enter the date the meetings end.";
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const url = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/calendar${entry?.itemId ? `/${encodeURIComponent(entry.itemId)}` : ""}`;
      const { repeat, until, ...item } = values;
      const body = entry
        ? (entry.inSeries ? { ...item, scope } : item)
        : (repeating ? { ...item, repeat: { frequency: repeat, until } } : item);
      await request(url, { method: entry ? "PATCH" : "POST", body: JSON.stringify(body) });
      setDirty(false);
      if (!entry) { setValues(emptyValues(defaultDate)); setScope("this"); }
      setSaved(savedMessage());
      router.refresh();
      onDone?.();
    } catch (caught) {
      const mapped: Partial<Record<FieldKey, string>> = {};
      if (caught instanceof RequestError) {
        for (const issue of caught.issues) {
          // A problem with the end date comes back under "repeat" > "until"; show it on that field.
          const key = issue.path?.[0] === "repeat" && issue.path?.[1] === "until" ? "until" : issue.path?.[0];
          if (typeof key === "string" && key in FIELD_LABELS && !mapped[key as FieldKey]) mapped[key as FieldKey] = issue.message ?? "Check this field.";
        }
      }
      if (Object.keys(mapped).length > 0) report(mapped);
      else setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const props = (key: FieldKey, helpId?: string) => ({ id: fieldId(key), ...fieldErrorProps(`${fieldId(key)}-error`, errors[key], helpId) });
  const publicHintId = meetingsArePublic && values.kind === "MEETING" ? `${idBase}-title-public` : undefined;
  const error = (key: FieldKey) => <FieldError id={`${fieldId(key)}-error`}>{errors[key]}</FieldError>;

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("kind")}>Type</label>
          <select {...props("kind")} onChange={(event) => set("kind", event.target.value)} value={values.kind}>
            {CLUB_CALENDAR_KINDS.map((kind) => <option key={kind} value={kind}>{clubCalendarKindLabels[kind]}</option>)}
          </select>
          {error("kind")}
        </div>
        <div className={styles.field}>
          <label htmlFor={fieldId("date")}>Date</label>
          <input {...props("date")} onChange={(event) => set("date", event.target.value)} type="date" value={values.date} />
          {error("date")}
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={fieldId("title")}>Title</label>
        <input {...props("title", publicHintId)} maxLength={CLUB_CALENDAR_TITLE_MAX} onChange={(event) => set("title", event.target.value)} value={values.title} />
        {publicHintId ? <small id={publicHintId}>Shown on the public club finder</small> : null}
        {error("title")}
      </div>
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("startTime")}>Start time (optional)</label>
          <input {...props("startTime")} onChange={(event) => set("startTime", event.target.value)} type="time" value={values.startTime} />
          {error("startTime")}
        </div>
        <div className={styles.field}>
          <label htmlFor={fieldId("endTime")}>End time (optional)</label>
          <input {...props("endTime")} onChange={(event) => set("endTime", event.target.value)} type="time" value={values.endTime} />
          {error("endTime")}
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={fieldId("location")}>Location (optional)</label>
        <input {...props("location")} maxLength={CLUB_CALENDAR_LOCATION_MAX} onChange={(event) => set("location", event.target.value)} value={values.location} />
        {error("location")}
      </div>
      {!entry && values.kind === "MEETING" ? (
        <div className={styles.row}>
          <div className={styles.field}>
            <label htmlFor={fieldId("repeat")}>Repeats</label>
            <select {...props("repeat")} onChange={(event) => set("repeat", event.target.value)} value={values.repeat}>
              <option value="NONE">Does not repeat</option>
              {CLUB_SERIES_FREQUENCIES.map((frequency: ClubSeriesFrequency) => <option key={frequency} value={frequency}>{clubSeriesFrequencyLabels[frequency]}</option>)}
            </select>
            {error("repeat")}
          </div>
          {values.repeat !== "NONE" ? (
            <div className={styles.field}>
              <label htmlFor={fieldId("until")}>Repeat until</label>
              <input {...props("until")} onChange={(event) => set("until", event.target.value)} type="date" value={values.until} />
              <small>Each date is its own item, so you can change or remove one later.</small>
              {error("until")}
            </div>
          ) : null}
        </div>
      ) : null}
      {entry?.inSeries ? (
        <div className={styles.field}>
          <ScopeChoice idBase={idBase} legend="This meeting repeats. Apply the changes to" noun="meeting" onChange={setScope} scope={scope} />
          <small>Only the fields you change are applied to the later meetings. The date you set is for this meeting only; later meetings keep their own dates.</small>
        </div>
      ) : null}
      <div className={styles.field}>
        <label htmlFor={fieldId("notes")}>Notes (optional)</label>
        <textarea {...props("notes")} maxLength={CLUB_CALENDAR_NOTES_MAX} onChange={(event) => set("notes", event.target.value)} value={values.notes} />
        <small>Your club&apos;s leaders can see notes. They are never put in a reminder email.</small>
        {error("notes")}
      </div>
      <div>
        <SubmitButton icon={entry ? <Pencil aria-hidden="true" size={16} /> : <Plus aria-hidden="true" size={16} />} label={entry ? "Save changes" : "Add to calendar"} submitting={busy} submittingLabel="Saving…" />
        <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
      </div>
    </form>
  );
}

/** The times come back as a label ("6:30 PM to 8:00 PM"); the form needs HH:MM, so they are read from the entry's raw fields. */
function timesFrom(entry: AgendaEntry) {
  return { startTime: entry.startTime ?? "", endTime: entry.endTime ?? "" };
}

function ClubEntryActions({ organizationId, entry, meetingsArePublic }: { organizationId: string; entry: AgendaEntry; meetingsArePublic: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<ClubSeriesScope>("this");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const query = entry.inSeries ? `?scope=${scope}` : "";
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/calendar/${encodeURIComponent(entry.itemId!)}${query}`, { method: "DELETE" });
      setConfirming(false);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be removed."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className={styles.actions}>
        <button aria-expanded={editing} className="secondary-button" onClick={() => setEditing((open) => !open)} type="button">
          <Pencil aria-hidden="true" size={16} /> {editing ? "Close editor" : "Edit"}<span className="sr-only">{` ${entry.title}`}</span>
        </button>
        <button className={`secondary-button ${styles.removeButton}`} onClick={() => { setError(""); setScope("this"); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${entry.title}`}</span>
        </button>
      </div>
      {editing ? <ItemForm defaultDate={entry.startsOn} entry={entry} meetingsArePublic={meetingsArePublic} onDone={() => setEditing(false)} organizationId={organizationId} /> : null}
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete item"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Delete ${entry.title}?`}
      >
        {entry.inSeries ? <ScopeChoice idBase={`delete-${entry.itemId}`} legend="This meeting repeats. Delete" noun="meeting" onChange={setScope} scope={scope} /> : null}
        <p>This removes {entry.inSeries && scope === "following" ? "these items" : "the item"} from your club calendar. The change is recorded, but {entry.inSeries && scope === "following" ? "they cannot" : "it cannot"} be brought back; you would add {entry.inSeries && scope === "following" ? "them" : "it"} again.</p>
      </ConfirmDialog>
    </>
  );
}

function ReminderSettings({ organizationId, initial }: { organizationId: string; initial: { enabled: boolean; daysBefore: number; includeRegistrarsAndReporters: boolean; includeFamilies: boolean } }) {
  const { productName } = useBranding();
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [days, setDays] = useState(String(initial.daysBefore));
  const [staff, setStaff] = useState(initial.includeRegistrarsAndReporters);
  const [families, setFamilies] = useState(initial.includeFamilies);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "You have unsaved reminder settings. Leave this page and discard them?");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    const daysBefore = Number(days);
    if (!Number.isInteger(daysBefore) || daysBefore < REMINDER_DAYS_MIN || daysBefore > REMINDER_DAYS_MAX) {
      setFailed(notSavedMessage(`Enter a whole number of days from ${REMINDER_DAYS_MIN} to ${REMINDER_DAYS_MAX}.`));
      return;
    }
    setBusy(true);
    try {
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/calendar/reminders`, { method: "PUT", body: JSON.stringify({ enabled, daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families }) });
      setDirty(false);
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form aria-labelledby="club-calendar-reminders-heading" className={styles.panel} noValidate onSubmit={(event) => void submit(event)}>
      <h3 className={styles.panelHeading} id="club-calendar-reminders-heading">Reminder emails</h3>
      <p className={styles.meta}>
        Off until you turn them on. When on, your club&apos;s director and deputy (and its registrars and reporters, if you choose below) each get one email for an item,
        from 8 a.m. Central time, within the number of days you choose before it. The email names the item, date, time and place. It never includes notes.
        A person who opted out of {productName} announcements is skipped.
      </p>
      <label className={styles.check}>
        <input checked={enabled} onChange={(event) => { setEnabled(event.target.checked); setDirty(true); setSaved(""); }} type="checkbox" />
        Send reminder emails
      </label>
      <div className={styles.field}>
        <label className={styles.check}>
          <input aria-describedby="club-calendar-staff-help" checked={staff} onChange={(event) => { setStaff(event.target.checked); setDirty(true); setSaved(""); }} type="checkbox" />
          Also remind registrars and reporters
        </label>
        <small id="club-calendar-staff-help">They can stop these reminders from the link in each email.</small>
      </div>
      <div className={styles.field}>
        <label className={styles.check}>
          <input aria-describedby="club-calendar-families-help" checked={families} onChange={(event) => { setFamilies(event.target.checked); setDirty(true); setSaved(""); }} type="checkbox" />
          Also remind parents and guardians
        </label>
        <small id="club-calendar-families-help">
          Off unless you turn it on, and sent only while Send reminder emails is on. Goes to the parents and guardians on your club&apos;s roster, once for each item, with the item, date, time and place only. It starts with items whose
          reminder comes after you save this; nothing is sent for items already due. If you later raise Days before, an item whose new reminder time has already passed is reminded at its earlier lead time instead of at once, and further raises keep the earliest of those times. Each person can stop these emails from the link in them.
        </small>
      </div>
      <div className={styles.field}>
        <label htmlFor="club-calendar-days">Days before</label>
        <input id="club-calendar-days" inputMode="numeric" max={REMINDER_DAYS_MAX} min={REMINDER_DAYS_MIN} onChange={(event) => { setDays(event.target.value); setDirty(true); setSaved(""); }} type="number" value={days} />
        <small>{`From ${REMINDER_DAYS_MIN} to ${REMINDER_DAYS_MAX}.`}</small>
      </div>
      <div>
        <SubmitButton label="Save reminder settings" submitting={busy} submittingLabel="Saving…" />
        <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
      </div>
    </form>
  );
}

async function feedRequest(organizationId: string, method: "POST" | "DELETE") {
  const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/calendar/feed`, { method });
  const result = await response.json().catch(() => ({})) as { message?: string; url?: string };
  if (!response.ok) throw new RequestError(result.message ?? "That could not be saved.");
  return result;
}

/** Whether this club's meetings show on the public club finder (#1999). Off until the director or deputy turns it on. */
function PublicListingPanel({ organizationId, initial }: { organizationId: string; initial: PublicListingView }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "You have an unsaved club finder setting. Leave this page and discard it?");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    setBusy(true);
    try {
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/calendar/public-listing`, { method: "PUT", body: JSON.stringify({ enabled }) });
      setDirty(false);
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form aria-labelledby="club-calendar-public-heading" className={styles.panel} noValidate onSubmit={(event) => void submit(event)}>
      <h3 className={styles.panelHeading} id="club-calendar-public-heading">Public club finder</h3>
      <div className={styles.field}>
        <label className={styles.check}>
          <input aria-describedby="club-calendar-public-help" checked={enabled} onChange={(event) => { setEnabled(event.target.checked); setDirty(true); setSaved(""); }} type="checkbox" />
          Show our meetings on the public club finder
        </label>
        <small id="club-calendar-public-help">
          Off unless you turn it on. Anyone on the internet can see it, so don&apos;t put children&apos;s names or private details in
          meeting titles, including meetings already on the calendar. It shows the title, date and time of up to 6 meetings in the
          next 60 days. It never shows places, notes, outings, deadlines or people. Your choice is remembered if the calendar is
          turned off and on again, so meetings show again then.
        </small>
      </div>
      {initial.listedOnFinder ? null : (
        <div>
          <p className={styles.meta}>Your club is not listed on the finder, so nothing shows yet. To list it, turn on &ldquo;List this club publicly&rdquo; in Club settings.</p>
          <Link className={`${styles.entryLink} ${styles.textLink}`} href={`/account/clubs/${organizationId}/club-info`}>Go to Club settings</Link>
        </div>
      )}
      <div>
        <SubmitButton label="Save finder setting" submitting={busy} submittingLabel="Saving…" />
        <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
      </div>
    </form>
  );
}

/** The private feed for families' calendar apps: made, replaced or turned off here. The address is shown once, only right after it is made. */
function FeedLinkPanel({ organizationId, active }: { organizationId: string; active: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const [url, setUrl] = useState("");
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);

  async function make() {
    setConfirmNew(false);
    setBusy(true);
    setFailed("");
    setSaved("");
    try {
      const result = await feedRequest(organizationId, "POST");
      setUrl(result.url ?? "");
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setFailed("");
    setSaved("");
    try {
      await feedRequest(organizationId, "DELETE");
      setUrl("");
      setConfirmOff(false);
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="club-calendar-feed-heading" className={styles.panel}>
      <h3 className={styles.panelHeading} id="club-calendar-feed-heading">Calendar link for families</h3>
      <p className={styles.meta}>
        Off until you make a link. Families add it to their own calendar app (Google, Apple, Outlook) and see this club&apos;s
        meetings, outings and deadlines: the title, date, time and place. Notes are never included. Anyone who has the link can see
        these items, so share it only with your club&apos;s families. Make a new link to stop the old one, or turn the link off.
      </p>
      {url ? (
        <div className={styles.field}>
          <p className={styles.meta}>Copy this link now. For your club&apos;s safety it is shown only once; make a new link if you lose it.</p>
          <CopyApplicationLink label="Copy calendar link" noun="calendar link" url={url} />
        </div>
      ) : null}
      <div className={styles.actions}>
        <button className="secondary-button" disabled={busy} onClick={() => (active ? setConfirmNew(true) : void make())} type="button">
          {active ? "Make a new link" : "Make a link"}
        </button>
        {active ? (
          <button className={`secondary-button ${styles.removeButton}`} disabled={busy} onClick={() => setConfirmOff(true)} type="button">
            Turn off the link
          </button>
        ) : null}
      </div>
      <p className={styles.meta}>{active ? "A link is on." : "No link is on."}</p>
      <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
      <ConfirmDialog
        busy={busy}
        busyLabel="Making…"
        confirmLabel="Make a new link"
        destructive
        error={failed}
        onCancel={() => setConfirmNew(false)}
        onConfirm={() => void make()}
        open={confirmNew}
        title="Make a new calendar link?"
      >
        <p>The old link stops working at once for every family who has it. You will need to share the new one.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy}
        busyLabel="Turning off…"
        confirmLabel="Turn off link"
        destructive
        error={failed}
        onCancel={() => setConfirmOff(false)}
        onConfirm={() => void turnOff()}
        open={confirmOff}
        title="Turn off the calendar link?"
      >
        <p>The link stops working at once for everyone who has it. You can make a new one later.</p>
      </ConfirmDialog>
    </section>
  );
}

function dateText(entry: AgendaEntry) {
  return entry.startsOn === entry.endsOn ? dayLabel(entry.startsOn) : `${dayLabel(entry.startsOn)} to ${dayLabel(entry.endsOn)}`;
}

function EntryRow({ organizationId, entry, canManage, meetingsArePublic }: { organizationId: string; entry: AgendaEntry; canManage: boolean; meetingsArePublic: boolean }) {
  const club = entry.source === "CLUB";
  const registered = entry.source === "REGISTERED";
  const when = [dateText(entry), entry.timeLabel].filter(Boolean).join(", ");
  const link = entry.href
    ? (entry.href.startsWith("/")
      ? <Link className={styles.entryLink} href={entry.href}>View {entry.title}</Link>
      : <a className={styles.entryLink} href={entry.href} rel="noreferrer">View {entry.title}</a>)
    : null;
  return (
    <li className={`${styles.entry} ${club ? styles.club : registered ? styles.registered : styles.conference}`}>
      <p className={styles.label}>{entry.label}</p>
      <h3 className={styles.title}>{entry.title}</h3>
      <p className={styles.meta}>{when}</p>
      {entry.location ? <p className={styles.meta}>{entry.location}</p> : null}
      {entry.notes ? <p className={styles.notes}>{entry.notes}</p> : null}
      {link}
      {club && canManage ? <ClubEntryActions entry={entry} meetingsArePublic={meetingsArePublic} organizationId={organizationId} /> : null}
    </li>
  );
}

export function ClubCalendar({ organizationId, view, feed = null, publicListing = null }: { organizationId: string; view: ClubCalendarView; feed?: { active: boolean } | null; publicListing?: PublicListingView | null }) {
  const base = `/account/clubs/${organizationId}/calendar`;
  const defaultDate = view.monthKey === view.todayMonthKey ? "" : `${view.monthKey}-01`;
  // True only when the public can really see them: the switch is on and the club is listed (#1999).
  const meetingsArePublic = Boolean(publicListing?.enabled && publicListing.listedOnFinder);
  return (
    <>
      <nav aria-label="Calendar months" className={styles.nav}>
        <Link className={`secondary-button ${styles.navLink}`} href={`${base}?month=${view.previousMonthKey}`}>
          <ChevronLeft aria-hidden="true" size={16} /> {monthLabel(view.previousMonthKey)}
        </Link>
        <p aria-live="polite" className={styles.month}>{monthLabel(view.monthKey)}</p>
        <Link className={`secondary-button ${styles.navLink}`} href={`${base}?month=${view.nextMonthKey}`}>
          {monthLabel(view.nextMonthKey)} <ChevronRight aria-hidden="true" size={16} />
        </Link>
      </nav>
      {view.monthKey !== view.todayMonthKey ? <p><Link className={styles.entryLink} href={base}>Back to this month</Link></p> : null}
      {view.agenda.length === 0
        ? <p className="inline-notice">{`Nothing on the calendar for ${monthLabel(view.monthKey)}.`}{view.canManage ? " Add a meeting, outing or deadline below." : ""}</p>
        : (
          <ul aria-label={`Calendar for ${monthLabel(view.monthKey)}`} className={styles.agenda}>
            {view.agenda.map((entry) => <EntryRow canManage={view.canManage} entry={entry} key={entry.key} meetingsArePublic={meetingsArePublic} organizationId={organizationId} />)}
          </ul>
        )}
      {view.canManage ? (
        <details className={`${styles.panel} ${styles.add}`}>
          <summary><Plus aria-hidden="true" size={16} /> Add a meeting, outing or deadline</summary>
          <ItemForm defaultDate={defaultDate} meetingsArePublic={meetingsArePublic} organizationId={organizationId} />
        </details>
      ) : null}
      {view.canManage && view.reminder ? <ReminderSettings initial={view.reminder} organizationId={organizationId} /> : null}
      {view.canManage && feed ? <FeedLinkPanel active={feed.active} organizationId={organizationId} /> : null}
      {view.canManage && publicListing ? <PublicListingPanel initial={publicListing} organizationId={organizationId} /> : null}
    </>
  );
}
