"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { EmptyState } from "@/components/empty-state";
import styles from "@/components/exhibitor-leads.module.css";
import { submitJson } from "@/lib/submit-json";
import { EXHIBITOR_NAME_MAX } from "@/modules/exhibitor-leads/domain";

export type StaffExhibitor = { id: string; name: string; isActive: boolean; linkActive: boolean; contactEmails: string[]; shareCount: number };

const splitEmails = (value: string) => value.split(/[\s,;]+/).filter(Boolean);

/** Add and edit exhibitors (#87). Staff see how many people shared, never who. */
export function ExhibitorsAdmin({ eventId, eventQuery, exhibitors }: { eventId: string; eventQuery: string; exhibitors: StaffExhibitor[] }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<StaffExhibitor | null>(null);
  const [name, setName] = useState("");
  const [emails, setEmails] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const base = `/api/events/${encodeURIComponent(eventId)}/exhibitors`;
  const dirty = name !== (editing?.name ?? "") || emails !== (editing?.contactEmails.join("\n") ?? "");
  useUnsavedChangesGuard(dirty && !busy, "This exhibitor isn't saved. Leave this page and discard it?");

  function edit(exhibitor: StaffExhibitor | null) {
    setEditing(exhibitor);
    setName(exhibitor?.name ?? "");
    setEmails(exhibitor?.contactEmails.join("\n") ?? "");
    setMessage(null);
    clearSummary();
    if (exhibitor) document.getElementById("exhibitor-name")?.focus();
  }

  async function send(url: string, body: unknown, method: "POST" | "PATCH") {
    setBusy(true);
    setMessage(null);
    clearSummary();
    const result = await submitJson(url, body, { method, fallbackMessage: "The exhibitor was not saved." });
    setBusy(false);
    if (!result.ok) {
      const text = String(result.body.message ?? "Try again.");
      const issues = result.body.issues as Array<{ field: string; message: string }> | undefined;
      if (issues?.length) {
        showSummary(issues.map((issue) => ({
          targetId: issue.field === "contactEmails" ? "exhibitor-emails" : "exhibitor-name",
          message: summaryMessage(issue.field === "contactEmails" ? "Contact emails" : "Name", issue.message),
        })));
      } else setMessage({ tone: "error", text: notSavedMessage(text) });
      return false;
    }
    setMessage({ tone: "success", text: savedMessage() });
    router.refresh();
    return true;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { name, contactEmails: splitEmails(emails) };
    const ok = editing ? await send(`${base}/${encodeURIComponent(editing.id)}`, body, "PATCH") : await send(base, body, "POST");
    if (ok) { setEditing(null); setName(""); setEmails(""); }
  }

  async function change(exhibitor: StaffExhibitor, body: unknown, ask?: { title: string; body: string; confirmLabel: string }) {
    if (ask && !await confirm({ ...ask, destructive: true })) return;
    await send(`${base}/${encodeURIComponent(exhibitor.id)}`, body, "PATCH");
  }

  return (
    <div className={styles.stack}>
      <section className="panel">
        <h2>{editing ? "Edit exhibitor" : "Add an exhibitor"}</h2>
        <form className={styles.form} noValidate onSubmit={(event) => { void save(event); }}>
          {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} />}
          <label>
            Name
            <input id="exhibitor-name" maxLength={EXHIBITOR_NAME_MAX} onChange={(event) => setName(event.target.value)} type="text" value={name} />
          </label>
          <label>
            Contact emails
            <textarea aria-describedby="exhibitor-emails-help" id="exhibitor-emails" onChange={(event) => setEmails(event.target.value)} rows={3} value={emails} />
          </label>
          <p className={`field-help ${styles.help}`} id="exhibitor-emails-help">One per line. Anyone who signs in to an attendee account with one of these emails sees this exhibitor&apos;s leads.</p>
          <div className={styles.actions}>
            <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : editing ? "Save exhibitor" : "Add exhibitor"}</button>
            {editing && <button className="secondary-button" disabled={busy} onClick={() => edit(null)} type="button">Cancel editing</button>}
          </div>
          <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
        </form>
      </section>
      <section className="panel">
        <h2>Exhibitors</h2>
        {exhibitors.length === 0 ? (
          <EmptyState announce={false} title="No exhibitors yet">Add the first one above, then print its booth sign.</EmptyState>
        ) : (
          <ul className={styles.list}>
            {exhibitors.map((exhibitor) => (
              <li className={styles.item} key={exhibitor.id}>
                <h3 translate="no">{exhibitor.name}</h3>
                <p>
                  {exhibitor.shareCount} {exhibitor.shareCount === 1 ? "person has" : "people have"} shared a contact card
                  {exhibitor.isActive ? exhibitor.linkActive ? "" : " · booth link off" : " · exhibitor off"}
                </p>
                <p translate="no">{exhibitor.contactEmails.join(", ") || "No contact emails yet, so nobody can see its leads."}</p>
                <div className={styles.actions}>
                  <Link className="secondary-button" href={`/more/exhibitors${eventQuery}${eventQuery ? "&" : "?"}sign=${encodeURIComponent(exhibitor.id)}`}>Booth sign</Link>
                  <button className="secondary-button" disabled={busy} onClick={() => edit(exhibitor)} type="button">Edit</button>
                  <button className="secondary-button" disabled={busy} onClick={() => { void change(exhibitor, { newLink: true }, { title: `Replace ${exhibitor.name}'s booth link`, body: "Signs already printed stop working. Print the new sign afterwards.", confirmLabel: "Replace the link" }); }} type="button">New link</button>
                  <button className="secondary-button" disabled={busy} onClick={() => { void change(exhibitor, { linkActive: !exhibitor.linkActive }, exhibitor.linkActive ? { title: `Turn off ${exhibitor.name}'s booth link`, body: "Nobody can share through it until you turn it on again.", confirmLabel: "Turn the link off" } : undefined); }} type="button">{exhibitor.linkActive ? "Turn link off" : "Turn link on"}</button>
                  <button className="secondary-button" disabled={busy} onClick={() => { void change(exhibitor, { isActive: !exhibitor.isActive }, exhibitor.isActive ? { title: `Deactivate ${exhibitor.name}`, body: "Its booth link stops working and its contacts can no longer see leads. Nothing is deleted.", confirmLabel: "Deactivate" } : undefined); }} type="button">{exhibitor.isActive ? "Deactivate" : "Reactivate"}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {confirmDialog}
    </div>
  );
}
