"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from "lucide-react";
import {
  canBeMenuSection,
  EVENT_WEBSITE_LABEL_MAX,
  EVENT_WEBSITE_MENU_LIMIT,
  eventWebsiteInputSchema,
  type EventWebsiteInput,
  type EventWebsiteMenuType,
} from "@/modules/events/website";
import type { EventContentKind } from "@/modules/events/content-schemas";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import styles from "@/components/event-website-panel.module.css";

const typeLabels: Record<EventWebsiteMenuType, string> = {
  REGISTER: "Registration",
  SECTION: "A section on this page",
  HELP: "Help and contact",
  URL: "A web address",
};

type Item = EventWebsiteInput["menu"][number];
type Issues = Record<string, string>;

const issueKey = (path: ReadonlyArray<PropertyKey>) => path.map(String).join(".");

/** The event website switch and menu (#2288), saved on their own, apart from the page sections. */
export function EventWebsitePanel({
  eventId,
  initial,
  sections,
  hasPublishedLook,
  onDirtyChange,
}: {
  eventId: string;
  initial: EventWebsiteInput;
  /** The saved page sections, which a menu item can point at. */
  sections: Array<{ kind: EventContentKind; title: string; placement?: string; isPublished: boolean }>;
  hasPublishedLook: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [issues, setIssues] = useState<Issues>({});
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  const choices = sections.filter((section) => canBeMenuSection(section));

  function change(next: EventWebsiteInput) {
    setValue(next);
    setError("");
    setNotice("");
    setIssues({});
  }
  const setItem = (index: number, patch: Partial<Item>) => (
    change({ ...value, menu: value.menu.map((item, at) => (at === index ? { ...item, ...patch } : item)) })
  );
  function move(index: number, delta: number) {
    const menu = [...value.menu];
    const [item] = menu.splice(index, 1);
    menu.splice(index + delta, 0, item!);
    change({ ...value, menu });
  }

  function refuse(found: Array<{ path: ReadonlyArray<PropertyKey>; message: string }>, message: string) {
    setIssues(Object.fromEntries(found.map((issue) => [issueKey(issue.path), issue.message])));
    setError(message);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError("");
    setNotice("");
    setIssues({});
    const parsed = eventWebsiteInputSchema.safeParse(value);
    if (!parsed.success) {
      refuse(parsed.error.issues, "Check the menu items marked below.");
      return;
    }
    setSaving(true);
    try {
      const response = await submitJson(`/api/events/${eventId}/content/website`, parsed.data, { method: "PUT" });
      if (response.unavailable) {
        setError(unavailableMessage(response));
        return;
      }
      const result = response.body as { isEnabled?: boolean; menu?: Item[]; message?: string; issues?: Array<{ path: string[]; message: string }> };
      if (!response.ok || !result.menu) {
        refuse(result.issues ?? [], result.message ?? "The event website could not be saved.");
        return;
      }
      const next = { isEnabled: result.isEnabled === true, menu: result.menu };
      setSaved(next);
      setValue(next);
      setNotice(next.isEnabled ? "Saved. The public event page now shows the event website." : "Saved. The event website is off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The event website could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const fieldError = (index: number, field: "label" | "value") => issues[`menu.${index}.${field}`];

  return (
    <section className={`panel ${styles.panel}`} id="event-content-website" aria-labelledby="event-website-title">
      <div className="section-heading">
        <div>
          <h2 id="event-website-title">Event website</h2>
          <p>
            Gives this event its own header and menu on the public event page, in the event&apos;s own colors and fonts.
            Once saved, the preview link shows it even while it is off.
          </p>
        </div>
      </div>
      <p className={styles.help}>
        Colors, fonts, logo and header photo come from the published registration look.{" "}
        {!hasPublishedLook && "This event has no published look yet, so the standard colors are used. "}
        <Link className={styles.link} href={`/more/event-settings?event=${encodeURIComponent(eventId)}#registration-look`}>
          {hasPublishedLook ? "Change the registration look" : "Set up the registration look"}
        </Link>
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      <form className="form-stack" onSubmit={save} noValidate>
        <label className="message-enabled-toggle">
          <input type="checkbox" checked={value.isEnabled} onChange={(event) => change({ ...value, isEnabled: event.target.checked })} />
          <span>
            <strong>Turn on the event website</strong>
            <small>Off: the public event page keeps the standard site header and colors.</small>
          </span>
        </label>

        <h3 className={styles.subheading}>Menu</h3>
        {value.menu.length === 0 && <p className={styles.help}>No menu items yet. Add one to link to a section or another website.</p>}
        <ol className={styles.items}>
          {value.menu.map((item, index) => {
            const name = item.label.trim() || `item ${index + 1}`;
            const labelError = fieldError(index, "label");
            const valueError = fieldError(index, "value");
            const missing = item.type === "SECTION" && item.value !== "" && !choices.some((section) => section.title === item.value);
            return (
              <li className={styles.item} key={index}>
                <label>
                  Label
                  <input value={item.label} maxLength={EVENT_WEBSITE_LABEL_MAX} aria-invalid={labelError ? true : undefined} onChange={(event) => setItem(index, { label: event.target.value })} />
                  {labelError && <span className={styles.error}>{labelError}</span>}
                </label>
                <label>
                  Goes to
                  <select value={item.type} onChange={(event) => setItem(index, { type: event.target.value as EventWebsiteMenuType, value: "" })}>
                    {(Object.keys(typeLabels) as EventWebsiteMenuType[]).map((type) => <option key={type} value={type}>{typeLabels[type]}</option>)}
                  </select>
                </label>
                {item.type === "SECTION" && (
                  <label>
                    Section
                    <select value={item.value} aria-invalid={valueError ? true : undefined} onChange={(event) => setItem(index, { value: event.target.value })}>
                      <option value="">Choose a section</option>
                      {missing && <option value={item.value}>{item.value} (not on the page)</option>}
                      {choices.map((section, at) => (
                        <option key={at} value={section.title}>{section.title}{section.isPublished ? "" : " (not published yet)"}</option>
                      ))}
                    </select>
                    {valueError && <span className={styles.error}>{valueError}</span>}
                    {choices.length === 0 && <small>Add and save a section above first.</small>}
                  </label>
                )}
                {item.type === "URL" && (
                  <label>
                    Web address
                    <input type="url" value={item.value} placeholder="https://example.org" maxLength={500} aria-invalid={valueError ? true : undefined} onChange={(event) => setItem(index, { value: event.target.value })} />
                    {valueError && <span className={styles.error}>{valueError}</span>}
                  </label>
                )}
                <div className={styles.actions}>
                  <button aria-label={`Move ${name} up`} className="secondary-button icon-only" type="button" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" size={16} /></button>
                  <button aria-label={`Move ${name} down`} className="secondary-button icon-only" type="button" disabled={index === value.menu.length - 1} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" size={16} /></button>
                  <button aria-label={`Remove ${name} from the menu`} className="secondary-button icon-only" type="button" onClick={() => change({ ...value, menu: value.menu.filter((_, at) => at !== index) })}><Trash2 aria-hidden="true" size={16} /></button>
                </div>
              </li>
            );
          })}
        </ol>
        <div className={styles.footer}>
          <button
            className="secondary-button"
            type="button"
            disabled={value.menu.length >= EVENT_WEBSITE_MENU_LIMIT}
            onClick={() => change({ ...value, menu: [...value.menu, { label: "", type: "REGISTER", value: "" }] })}
          >
            <Plus size={15} aria-hidden="true" /> Add a menu item
          </button>
          <p className={styles.help} aria-live="polite">{dirty ? <span className="unsaved-dot">Unsaved changes</span> : "No unsaved changes."}</p>
          <button className="secondary-button" type="submit" disabled={saving || !dirty}>
            <Save size={16} aria-hidden="true" /> {saving ? "Saving…" : "Save event website"}
          </button>
        </div>
      </form>
    </section>
  );
}
