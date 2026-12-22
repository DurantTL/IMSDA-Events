"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, FileText, Pencil, Plus, Trash2 } from "lucide-react";
import {
  EVENT_WEBSITE_PAGE_LIMIT,
  EVENT_WEBSITE_PAGE_SLUG_MAX,
  EVENT_WEBSITE_PAGE_TITLE_MAX,
  eventWebsitePageCreateSchema,
  eventWebsitePagePath,
  eventWebsitePageUpdateSchema,
  type EventWebsitePageRecord,
} from "@/modules/events/website-pages";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { submitJson, unavailableMessage, type SubmitJsonMethod } from "@/lib/submit-json";
import styles from "@/components/event-website-pages-panel.module.css";

type Fields = { title: string; slug: string };
type Editing = Fields & { id: string };
type Issues = Partial<Record<keyof Fields, string>>;
type Issue = { path: ReadonlyArray<PropertyKey>; message: string };
type Result = { pages?: EventWebsitePageRecord[]; message?: string; issues?: Issue[] };

const empty: Fields = { title: "", slug: "" };

/** The extra pages of an event website (#2312). Each change saves at once; page content has its own editor. */
export function EventWebsitePagesPanel({
  eventId,
  eventSlug,
  pages,
  websiteEnabled,
  onPagesChange,
  onDirtyChange,
}: {
  eventId: string;
  eventSlug: string;
  pages: EventWebsitePageRecord[];
  /** The saved switch: visitors open extra pages only while the event website is on. */
  websiteEnabled: boolean;
  onPagesChange: (pages: EventWebsitePageRecord[]) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [adding, setAdding] = useState<Fields>(empty);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<EventWebsitePageRecord | null>(null);
  const [removeError, setRemoveError] = useState("");
  /** The control whose change is being saved, so only that one says so (B10). */
  const [saving, setSaving] = useState("");
  const busy = saving !== "";
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [issues, setIssues] = useState<{ add: Issues; edit: Issues }>({ add: {}, edit: {} });
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const current = editing ? pages.find((page) => page.id === editing.id) : undefined;
  const dirty = adding.title !== "" || adding.slug !== ""
    || Boolean(editing && current && (editing.title !== current.title || editing.slug !== current.slug));
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  function reset() {
    setError("");
    setNotice("");
    setIssues({ add: {}, edit: {} });
    clearSummary();
  }

  /** Field problems go in the linked summary (B7) and under their field; anything else is a plain message. */
  function refuse(form: "add" | "edit", found: Issue[], message: string) {
    const fields = found.filter((issue) => issue.path[0] === "title" || issue.path[0] === "slug");
    if (fields.length === 0) {
      setError(message);
      return;
    }
    setIssues((all) => ({ ...all, [form]: Object.fromEntries(fields.map((issue) => [String(issue.path[0]), issue.message])) }));
    showSummary(fields.map((issue) => ({
      targetId: `website-page-${form}-${String(issue.path[0])}`,
      message: summaryMessage(issue.path[0] === "slug" ? "Page address" : "Page title", issue.message),
    })));
  }

  async function send(control: string, path: string, method: SubmitJsonMethod, body: unknown): Promise<Result & { ok: boolean }> {
    setSaving(control);
    try {
      const response = await submitJson(`/api/events/${eventId}/content/pages${path}`, body, { method });
      if (response.unavailable) return { ok: false, message: unavailableMessage(response) };
      const result = response.body as Result;
      if (!response.ok || !result.pages) return { ...result, ok: false, message: result.message ?? "The pages could not be saved." };
      onPagesChange(result.pages);
      return { ...result, ok: true };
    } catch (caught) {
      return { ok: false, message: caught instanceof Error ? caught.message : "The pages could not be saved." };
    } finally {
      setSaving("");
    }
  }

  async function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    reset();
    const parsed = eventWebsitePageCreateSchema.safeParse(adding);
    if (!parsed.success) {
      refuse("add", parsed.error.issues, "Check the page.");
      return;
    }
    const result = await send("add", "", "POST", parsed.data);
    if (!result.ok) {
      refuse("add", result.issues ?? [], result.message!);
      return;
    }
    setAdding(empty);
    setNotice("Added the page. Edit its content, then publish it.");
  }

  async function rename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !editing) return;
    reset();
    const parsed = eventWebsitePageUpdateSchema.safeParse({ title: editing.title, slug: editing.slug });
    if (!parsed.success) {
      refuse("edit", parsed.error.issues, "Check the page.");
      return;
    }
    const result = await send("rename", `/${editing.id}`, "PATCH", parsed.data);
    if (!result.ok) {
      refuse("edit", result.issues ?? [], result.message!);
      return;
    }
    setEditing(null);
    setNotice("Saved the page.");
  }

  async function setPublished(page: EventWebsitePageRecord) {
    reset();
    const result = await send(`publish:${page.id}`, `/${page.id}`, "PATCH", { isPublished: !page.isPublished });
    if (!result.ok) setError(result.message!);
    else setNotice(page.isPublished ? `Unpublished "${page.title}". Visitors can't open it.` : `Published "${page.title}".`);
  }

  async function move(index: number, delta: number) {
    reset();
    const ids = pages.map((page) => page.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + delta, 0, id!);
    const result = await send("order", "/order", "PUT", { pageIds: ids });
    if (!result.ok) setError(result.message!);
  }

  async function remove(page: EventWebsitePageRecord) {
    setRemoveError("");
    reset();
    const result = await send("remove", `/${page.id}`, "DELETE", {});
    if (!result.ok) {
      setRemoveError(result.message!);
      return;
    }
    if (editing?.id === page.id) setEditing(null);
    setRemoving(null);
    setNotice(`Removed "${page.title}".`);
  }

  function fields(form: "add" | "edit", value: Fields, change: (next: Fields) => void) {
    const id = (field: keyof Fields) => `website-page-${form}-${field}`;
    return (
      <div className={styles.fields}>
        <label>
          {form === "add" ? "New page title" : "Page title"}
          <input {...fieldErrorProps(`${id("title")}-error`, issues[form].title)} id={id("title")} value={value.title} maxLength={EVENT_WEBSITE_PAGE_TITLE_MAX} onChange={(event) => change({ ...value, title: event.target.value })} />
          <FieldError id={`${id("title")}-error`}>{issues[form].title}</FieldError>
        </label>
        <label>
          {form === "add" ? "Address (optional)" : "Address"}
          <input {...fieldErrorProps(`${id("slug")}-error`, issues[form].slug, `${id("slug")}-help`)} id={id("slug")} value={value.slug} maxLength={EVENT_WEBSITE_PAGE_SLUG_MAX} autoCapitalize="none" spellCheck={false} translate="no" onChange={(event) => change({ ...value, slug: event.target.value })} />
          <FieldError id={`${id("slug")}-error`}>{issues[form].slug}</FieldError>
          <small id={`${id("slug")}-help`}>The end of the web address, for example packing-list.{form === "add" ? " Left blank, it comes from the title." : ""}</small>
        </label>
      </div>
    );
  }

  return (
    <section className={`panel ${styles.panel}`} id="event-content-pages" aria-labelledby="event-pages-title">
      <div className="section-heading">
        <div>
          <h2 id="event-pages-title">Website pages</h2>
          <p>
            Up to {EVENT_WEBSITE_PAGE_LIMIT} extra pages for the event website. Visitors open a page only while the event
            website is on and the page is published, and see its published sections. Add a menu item above to link to it.
          </p>
        </div>
      </div>
      {!websiteEnabled && pages.length > 0 && <p className={styles.help}>The event website is off, so visitors can&apos;t open these pages yet. The preview link shows them.</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} />}
      {pages.length === 0 && <p className={styles.help}>No extra pages yet.</p>}
      <ol className={styles.items}>
        {pages.map((page, index) => (
          <li className={styles.item} key={page.id}>
            <div className={styles.head}>
              <h3 className={styles.title}>{page.title}</h3>
              <span className={`status-chip ${page.isPublished ? "green" : "gold"}`}>{page.isPublished ? "Published" : "Draft"}</span>
            </div>
            <p className={styles.address} translate="no">{eventWebsitePagePath(eventSlug, page.slug)}</p>
            {editing?.id === page.id ? (
              <form className="form-stack" onSubmit={rename} noValidate>
                {fields("edit", editing, (next) => setEditing({ ...next, id: page.id }))}
                <div className={styles.actions}>
                  <button className="secondary-button" type="submit" disabled={busy}>{saving === "rename" ? "Saving…" : "Save title and address"}</button>
                  <button className="secondary-button" type="button" onClick={() => { setEditing(null); reset(); }}>Cancel</button>
                </div>
              </form>
            ) : (
              <div className={styles.actions}>
                <Link className="secondary-button" href={`/more/event-content?event=${encodeURIComponent(eventId)}&page=${encodeURIComponent(page.id)}`} aria-label={`Edit content of ${page.title}`}>
                  <FileText size={15} aria-hidden="true" /> Edit content
                </Link>
                <button className="secondary-button" type="button" aria-label={`Rename ${page.title}`} onClick={() => { reset(); setEditing({ id: page.id, title: page.title, slug: page.slug }); }}>
                  <Pencil size={15} aria-hidden="true" /> Rename
                </button>
                <button className="secondary-button" type="button" disabled={busy} aria-label={`${page.isPublished ? "Unpublish" : "Publish"} ${page.title}`} onClick={() => void setPublished(page)}>
                  {page.isPublished ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />} {saving === `publish:${page.id}` ? "Saving…" : page.isPublished ? "Unpublish" : "Publish"}
                </button>
                <button className="secondary-button icon-only" type="button" aria-label={`Move ${page.title} up`} disabled={busy || index === 0} onClick={() => void move(index, -1)}><ArrowUp aria-hidden="true" size={16} /></button>
                <button className="secondary-button icon-only" type="button" aria-label={`Move ${page.title} down`} disabled={busy || index === pages.length - 1} onClick={() => void move(index, 1)}><ArrowDown aria-hidden="true" size={16} /></button>
                <button className="secondary-button icon-only" type="button" aria-label={`Remove ${page.title}`} onClick={() => { setRemoveError(""); setRemoving(page); }}><Trash2 aria-hidden="true" size={16} /></button>
              </div>
            )}
          </li>
        ))}
      </ol>
      {pages.length < EVENT_WEBSITE_PAGE_LIMIT ? (
        <form className="form-stack" onSubmit={add} noValidate>
          {fields("add", adding, setAdding)}
          <div className={styles.actions}>
            <button className="secondary-button" type="submit" disabled={busy}><Plus size={15} aria-hidden="true" /> {saving === "add" ? "Saving…" : "Add page"}</button>
          </div>
        </form>
      ) : (
        <p className={styles.help}>This event has the most pages it can hold ({EVENT_WEBSITE_PAGE_LIMIT}). Remove one to add another.</p>
      )}
      <ConfirmDialog
        busy={busy}
        busyLabel="Removing…"
        confirmLabel="Remove page"
        destructive
        error={removeError}
        onCancel={() => { setRemoving(null); setRemoveError(""); }}
        onConfirm={() => { if (removing) void remove(removing); }}
        open={removing !== null}
        title={removing ? `Remove "${removing.title}"?` : "Remove page?"}
      >
        <p>
          The page and its sections are removed right away, and its address stops working. Uploaded files stay with the
          event, and menu items that point to the page are left out. This can&apos;t be undone.
        </p>
      </ConfirmDialog>
    </section>
  );
}
