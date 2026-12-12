"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileUp, Plus, Trash2 } from "lucide-react";
import styles from "@/components/announcement-sections-editor.module.css";
import {
  SECTION_LIMITS,
  SECTION_TYPES,
  SECTION_TYPE_LABELS,
  blankCard,
  blankSection,
  leaderPhotoAlt,
  moveSection,
  type AnnouncementScheduleCard,
  type AnnouncementSection,
  type AnnouncementSectionIssue,
  type AnnouncementSectionType,
  type AnnouncementSectionsPayload,
} from "@/modules/communications/announcement-sections";
import {
  MAX_INLINE_IMAGE_BYTES,
  MESSAGE_FILE_SCHEME,
  MESSAGE_IMAGE_ACCEPT,
  formatFileSize,
  messageFileUrl,
  type MessageFileRecord,
} from "@/modules/communications/message-file-rules";

/**
 * The announcement composer's section list (#837): add, edit, reorder and delete ready-made sections. Reordering has
 * Up and Down buttons (no drag is needed), every control is at least 44px, and a delete can be undone. The editor holds
 * no state of its own beyond a status line: the composer owns the sections, so its unsaved-changes protection (#1104)
 * sees every edit here.
 */

type Props = {
  eventId: string;
  value: AnnouncementSectionsPayload;
  /** Applied to the composer's CURRENT list, so a slow upload that finishes later cannot overwrite edits typed meanwhile. */
  onChange: (update: (current: AnnouncementSectionsPayload) => AnnouncementSectionsPayload) => void;
  /** True while any picture is uploading: the composer counts it as unsaved work (#1104). */
  onUploadingChange?: (uploading: boolean) => void;
  /** The event's uploaded pictures, for the photo choices. */
  images: readonly MessageFileRecord[];
  onImageUploaded: (file: MessageFileRecord) => void;
  /** Findings from `validateAnnouncementSections`. They are shown once `showIssues` is set (after a first save attempt). */
  issues: readonly AnnouncementSectionIssue[];
  showIssues: boolean;
  disabled?: boolean;
};

const IDLE_STATUS = "";

function sectionLabel(section: AnnouncementSection, index: number) {
  return `${SECTION_TYPE_LABELS[section.type]} ${index + 1}`;
}

/** A section's first field, for moving focus into it. */
const FIRST_FIELD = 'input:not([type="file"]), textarea, select';

export function AnnouncementSectionsEditor({ eventId, value, onChange, onUploadingChange, images, onImageUploaded, issues, showIssues, disabled }: Props) {
  const sections = value.sections;
  const listRef = useRef<HTMLOListElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<{ id: string; dir: "up" | "down" } | null>(null);
  const [status, setStatus] = useState(IDLE_STATUS);
  const [removed, setRemoved] = useState<{ section: AnnouncementSection; index: number } | null>(null);
  const restoreFocusId = useRef<string | null>(null);
  const uploadingKeys = useRef(new Set<string>());

  function reportUploading(key: string, uploading: boolean) {
    if (uploading) uploadingKeys.current.add(key);
    else uploadingKeys.current.delete(key);
    onUploadingChange?.(uploadingKeys.current.size > 0);
  }

  // After a move the focused button has been re-created in its new place; put focus back on it (or its twin when the
  // section is now first or last and that direction is disabled).
  useEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    focusRequest.current = null;
    const find = (dir: string) => listRef.current?.querySelector<HTMLButtonElement>(`[data-move="${request.id}:${dir}"]`);
    const target = find(request.dir);
    (target && !target.disabled ? target : find(request.dir === "up" ? "down" : "up"))?.focus();
  });

  useEffect(() => {
    if (removed) undoRef.current?.focus();
  }, [removed]);

  // After "Put it back" the restored section is a new element: focus its first field.
  useEffect(() => {
    const id = restoreFocusId.current;
    if (!id) return;
    restoreFocusId.current = null;
    const section = listRef.current?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    (section?.querySelector<HTMLElement>(FIRST_FIELD) ?? section?.querySelector<HTMLElement>("h3"))?.focus();
  });

  function setSections(update: (current: AnnouncementSection[]) => AnnouncementSection[]) {
    onChange((current) => ({ ...current, sections: update(current.sections) }));
  }

  /** Applied to the section as it is NOW, by id, so nothing typed since the call was made is lost. */
  function patch(id: string, changes: SectionChanges) {
    setSections((current) => current.map((section) => (
      section.id === id ? ({ ...section, ...(typeof changes === "function" ? changes(section) : changes) } as AnnouncementSection) : section
    )));
  }

  function add(type: AnnouncementSectionType) {
    const next = blankSection(type);
    setRemoved(null);
    setSections((current) => [...current, next]);
    setStatus(`${SECTION_TYPE_LABELS[type]} added as section ${sections.length + 1}.`);
    window.setTimeout(() => {
      const first = listRef.current?.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.querySelector<HTMLElement>(FIRST_FIELD);
      first?.focus();
    }, 0);
  }

  function move(index: number, delta: -1 | 1) {
    const to = index + delta;
    if (to < 0 || to >= sections.length) return;
    const section = sections[index];
    focusRequest.current = { id: section.id, dir: delta < 0 ? "up" : "down" };
    setSections((current) => moveSection(current, index, to));
    setStatus(`${sectionLabel(section, index)} moved ${delta < 0 ? "up" : "down"} to position ${to + 1} of ${sections.length}.`);
  }

  function remove(index: number) {
    const section = sections[index];
    setRemoved({ section, index });
    setSections((current) => current.filter((candidate) => candidate.id !== section.id));
    setStatus(`${sectionLabel(section, index)} removed.`);
  }

  function undoRemove() {
    if (!removed) return;
    const { section, index } = removed;
    setSections((current) => {
      const next = [...current];
      next.splice(Math.min(index, next.length), 0, section);
      return next;
    });
    restoreFocusId.current = section.id;
    setStatus(`${SECTION_TYPE_LABELS[section.type]} put back as section ${Math.min(index, sections.length) + 1}.`);
    setRemoved(null);
  }

  const listIssues = showIssues ? issues.filter((issue) => issue.sectionIndex === null) : [];

  return (
    <div className={styles.editor}>
      {sections.length > 0 && (
        <ol className={styles.list} ref={listRef} aria-label="Announcement sections">
          {sections.map((section, index) => (
            <li className={styles.section} data-section={section.id} key={section.id}>
              <div className={styles.sectionHead}>
                <h3 className={styles.sectionTitle} tabIndex={-1}>{sectionLabel(section, index)}</h3>
                <div className={styles.tools} role="group" aria-label={`${sectionLabel(section, index)} actions`}>
                  <button
                    type="button"
                    className="secondary-button"
                    data-move={`${section.id}:up`}
                    disabled={disabled || index === 0}
                    aria-label={`Move ${sectionLabel(section, index)} up`}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" size={16} /> Up
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    data-move={`${section.id}:down`}
                    disabled={disabled || index === sections.length - 1}
                    aria-label={`Move ${sectionLabel(section, index)} down`}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" size={16} /> Down
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={disabled}
                    aria-label={`Remove ${sectionLabel(section, index)}`}
                    onClick={() => remove(index)}
                  >
                    <Trash2 aria-hidden="true" size={16} /> Remove
                  </button>
                </div>
              </div>
              <SectionFields
                eventId={eventId}
                section={section}
                index={index}
                images={images}
                onImageUploaded={onImageUploaded}
                issues={showIssues ? issues.filter((issue) => issue.sectionId === section.id) : []}
                disabled={disabled}
                onPatch={(changes) => patch(section.id, changes)}
                onUploadingChange={(uploading) => reportUploading(section.id, uploading)}
              />
            </li>
          ))}
        </ol>
      )}

      {listIssues.length > 0 && (
        <ul className={styles.issues} role="alert">
          {listIssues.map((issue) => <li key={issue.message}>{issue.message}</li>)}
        </ul>
      )}

      <div className={styles.addRow} role="group" aria-label="Add a section" tabIndex={-1} data-add-group="">
        <span>Add a section</span>
        {SECTION_TYPES.map((type) => (
          <button key={type} type="button" className="secondary-button" disabled={disabled || sections.length >= SECTION_LIMITS.sections} onClick={() => add(type)}>
            <Plus aria-hidden="true" size={16} /> {SECTION_TYPE_LABELS[type]}
          </button>
        ))}
      </div>

      {removed && (
        <div className={styles.undo}>
          <span className={styles.status}>{SECTION_TYPE_LABELS[removed.section.type]} removed.</span>
          <button type="button" className="secondary-button" ref={undoRef} onClick={undoRemove} disabled={disabled}>Put it back</button>
        </div>
      )}
      <p className={styles.status} role="status" aria-live="polite">{status}</p>
    </div>
  );
}

/**
 * A field's findings, rendered next to the field (never inside its label, which would read them twice). One element
 * holds them all, so the field's aria-describedby points at one unique id.
 */
function FieldError({ id, issues, field }: { id: string; issues: readonly AnnouncementSectionIssue[]; field: string }) {
  const found = issues.filter((issue) => issue.field === field);
  if (found.length === 0) return null;
  return (
    <div className={styles.fieldError} id={`${id}-error`} role="alert">
      {found.map((issue, at) => <p key={at}>{issue.message}</p>)}
    </div>
  );
}

/** Changes for a section: the new field values, or a function of the section's current state. */
type SectionChanges = Record<string, unknown> | ((current: AnnouncementSection) => Record<string, unknown>);

type FieldsProps = {
  eventId: string;
  section: AnnouncementSection;
  index: number;
  images: readonly MessageFileRecord[];
  onImageUploaded: (file: MessageFileRecord) => void;
  issues: readonly AnnouncementSectionIssue[];
  disabled?: boolean;
  onPatch: (changes: SectionChanges) => void;
  onUploadingChange: (uploading: boolean) => void;
};

function SectionFields({ eventId, section, index, images, onImageUploaded, issues, disabled, onPatch, onUploadingChange }: FieldsProps) {
  const [removedCard, setRemovedCard] = useState<{ card: AnnouncementScheduleCard; index: number } | null>(null);
  const cardUndoRef = useRef<HTMLButtonElement>(null);
  const cardFocusId = useRef<string | null>(null);
  const cardsRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (removedCard) cardUndoRef.current?.focus();
  }, [removedCard]);
  useEffect(() => {
    const id = cardFocusId.current;
    if (!id) return;
    cardFocusId.current = null;
    cardsRef.current?.querySelector<HTMLElement>(`[data-card="${id}"] ${FIRST_FIELD}`)?.focus();
  });
  const cardsOf = (current: AnnouncementSection) => (current.type === "schedule" ? current.cards : []);
  const base = `announcement-section-${section.id}`;
  const text = (field: string, label: string, current: string, options: { multiline?: boolean; help?: string; rows?: number; placeholder?: string } = {}) => {
    const id = `${base}-${field}`;
    const invalid = issues.some((issue) => issue.field === field);
    const common = {
      id,
      name: id,
      value: current,
      disabled,
      "aria-invalid": invalid ? true : undefined,
      "aria-describedby": [options.help ? `${id}-help` : "", invalid ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined,
      placeholder: options.placeholder,
    };
    return (
      <div className={styles.field}>
        <label htmlFor={id}>
          {label}
          {options.multiline
            ? <textarea {...common} rows={options.rows ?? 4} onChange={(event) => onPatch({ [field]: event.target.value })} />
            : <input {...common} type="text" onChange={(event) => onPatch({ [field]: event.target.value })} />}
        </label>
        {options.help && <span className={styles.help} id={`${id}-help`}>{options.help}</span>}
        <FieldError id={id} issues={issues} field={field} />
      </div>
    );
  };

  switch (section.type) {
    case "text":
      return (
        <div className={styles.fields}>
          {text("text", "Text", section.text, { multiline: true, rows: 5, help: "Separate paragraphs with a blank line. You can use **bold**, [links](https://example.org) and lists." })}
        </div>
      );
    case "schedule":
      return (
        <div className={styles.fields}>
          {text("title", "Heading (optional)", section.title, { placeholder: "Friday arrival" })}
          <ol className={styles.cards} ref={cardsRef} aria-label={`Cards in ${sectionLabel(section, index)}`}>
            {section.cards.map((card, cardIndex) => (
              <ScheduleCard
                key={card.id}
                base={base}
                card={card}
                cardIndex={cardIndex}
                cardCount={section.cards.length}
                issues={issues}
                disabled={disabled}
                onChange={(next) => onPatch((current) => ({ cards: cardsOf(current).map((candidate) => (candidate.id === card.id ? next : candidate)) }))}
                onMove={(delta) => onPatch((current) => {
                  const at = cardsOf(current).findIndex((candidate) => candidate.id === card.id);
                  return { cards: moveSection(cardsOf(current), at, at + delta) };
                })}
                onRemove={() => {
                  setRemovedCard({ card, index: cardIndex });
                  onPatch((current) => ({ cards: cardsOf(current).filter((candidate) => candidate.id !== card.id) }));
                }}
              />
            ))}
          </ol>
          <FieldError id={`${base}-cards`} issues={issues} field="cards" />
          <div>
            <button
              type="button"
              className="secondary-button"
              disabled={disabled || section.cards.length >= SECTION_LIMITS.cards}
              onClick={() => { setRemovedCard(null); onPatch((current) => ({ cards: [...cardsOf(current), blankCard()] })); }}
            >
              <Plus aria-hidden="true" size={16} /> Add a card
            </button>
          </div>
          {removedCard && (
            <div className={styles.undo}>
              <span className={styles.status}>Card {removedCard.index + 1} removed.</span>
              <button
                type="button"
                className="secondary-button"
                ref={cardUndoRef}
                disabled={disabled}
                onClick={() => {
                  const { card, index: at } = removedCard;
                  cardFocusId.current = card.id;
                  setRemovedCard(null);
                  onPatch((current) => {
                    const next = [...cardsOf(current)];
                    next.splice(Math.min(at, next.length), 0, card);
                    return { cards: next };
                  });
                }}
              >
                Put the card back
              </button>
            </div>
          )}
        </div>
      );
    case "photo":
      return (
        <div className={styles.fields}>
          <PictureField
            eventId={eventId}
            base={`${base}-src`}
            label="Photo"
            value={section.src}
            images={images}
            disabled={disabled}
            issues={issues}
            field="src"
            onChange={(src) => onPatch({ src })}
            onUploaded={onImageUploaded}
            onUploadingChange={onUploadingChange}
          />
          {text("alt", "Picture description (alt text)", section.alt, { help: "Describes the picture for people who cannot see it and when pictures are blocked. Required.", placeholder: "Campers gathered at the lodge" })}
          {text("caption", "Caption (optional)", section.caption)}
        </div>
      );
    case "scripture":
      return (
        <div className={styles.fields}>
          {text("text", "Verse", section.text, { multiline: true, rows: 3, help: "Type the verse without quotation marks; they are added for you." })}
          {text("reference", "Reference", section.reference, { placeholder: "Psalm 46:10" })}
        </div>
      );
    case "leader":
      return (
        <div className={styles.fields}>
          <div className={styles.twoColumns}>
            {text("name", "Name", section.name)}
            {text("title", "Title (optional)", section.title, { placeholder: "Conference president" })}
          </div>
          {text("message", "Message", section.message, { multiline: true, rows: 5, help: `Separate paragraphs with a blank line. Up to ${SECTION_LIMITS.long.toLocaleString("en-US")} characters.` })}
          <PictureField
            eventId={eventId}
            base={`${base}-photoSrc`}
            label="Photo (optional)"
            value={section.photoSrc}
            images={images}
            disabled={disabled}
            issues={issues}
            field="photoSrc"
            onChange={(photoSrc) => onPatch({ photoSrc })}
            onUploaded={onImageUploaded}
            onUploadingChange={onUploadingChange}
            help={`Described as “${leaderPhotoAlt(section.name)}”.`}
          />
        </div>
      );
    case "callout":
      return (
        <div className={styles.fields}>
          {text("title", "Heading (optional)", section.title, { placeholder: "Please note" })}
          {text("text", "Text", section.text, { multiline: true, rows: 4, help: "Shown in a highlighted box." })}
        </div>
      );
  }
}

type CardProps = {
  base: string;
  card: AnnouncementScheduleCard;
  cardIndex: number;
  cardCount: number;
  issues: readonly AnnouncementSectionIssue[];
  disabled?: boolean;
  onChange: (next: AnnouncementScheduleCard) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
};

function ScheduleCard({ base, card, cardIndex, cardCount, issues, disabled, onChange, onMove, onRemove }: CardProps) {
  const field = (name: string) => `cards.${cardIndex}.${name}`;
  const input = (name: keyof Omit<AnnouncementScheduleCard, "id">, label: string, options: { multiline?: boolean; placeholder?: string; type?: string } = {}) => {
    const id = `${base}-card-${card.id}-${name}`;
    const invalid = issues.some((issue) => issue.field === field(name));
    const common = {
      id,
      name: id,
      value: card[name],
      disabled,
      placeholder: options.placeholder,
      "aria-invalid": invalid ? true : undefined,
      "aria-describedby": invalid ? `${id}-error` : undefined,
    };
    return (
      <div className={styles.field}>
        <label htmlFor={id}>
          {label}
          {options.multiline
            ? <textarea {...common} rows={3} onChange={(event) => onChange({ ...card, [name]: event.target.value })} />
            : <input {...common} type={options.type ?? "text"} onChange={(event) => onChange({ ...card, [name]: event.target.value })} />}
        </label>
        <FieldError id={id} issues={issues} field={field(name)} />
      </div>
    );
  };
  return (
    <li className={styles.card} data-card={card.id}>
      <div className={styles.cardTools}>
        <strong>Card {cardIndex + 1}</strong>
        <div className={styles.tools} role="group" aria-label={`Card ${cardIndex + 1} actions`}>
          <button type="button" className="secondary-button" disabled={disabled || cardIndex === 0} aria-label={`Move card ${cardIndex + 1} up`} onClick={() => onMove(-1)}>
            <ArrowUp aria-hidden="true" size={16} /> Up
          </button>
          <button type="button" className="secondary-button" disabled={disabled || cardIndex === cardCount - 1} aria-label={`Move card ${cardIndex + 1} down`} onClick={() => onMove(1)}>
            <ArrowDown aria-hidden="true" size={16} /> Down
          </button>
          <button type="button" className="secondary-button" disabled={disabled || cardCount <= 1} aria-label={`Remove card ${cardIndex + 1}`} onClick={onRemove}>
            <Trash2 aria-hidden="true" size={16} /> Remove
          </button>
        </div>
      </div>
      {input("name", "Name", { placeholder: "Check-in opens" })}
      <div className={styles.twoColumns}>
        {input("when", "Date and time (optional)", { placeholder: "Friday, 3:00 PM" })}
        {input("place", "Place (optional)", { placeholder: "Main lodge" })}
      </div>
      {input("description", "Description (optional)", { multiline: true })}
      <div className={styles.twoColumns}>
        {input("linkUrl", "Link address (optional)", { placeholder: "https://example.org/map", type: "url" })}
        {input("linkLabel", "Link label (optional)", { placeholder: "Directions" })}
      </div>
    </li>
  );
}

type PictureProps = {
  eventId: string;
  base: string;
  label: string;
  value: string;
  images: readonly MessageFileRecord[];
  disabled?: boolean;
  issues: readonly AnnouncementSectionIssue[];
  field: string;
  help?: string;
  onChange: (src: string) => void;
  onUploaded: (file: MessageFileRecord) => void;
  onUploadingChange: (uploading: boolean) => void;
};

/** An uploaded picture (sent inside the email) or a public https:// address, never anything else. */
function PictureField({ eventId, base, label, value, images, disabled, issues, field, help, onChange, onUploaded, onUploadingChange }: PictureProps) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const isUpload = value.startsWith(MESSAGE_FILE_SCHEME);
  const uploadedId = isUpload ? value.slice(MESSAGE_FILE_SCHEME.length) : "";
  const known = images.some((image) => image.id === uploadedId);
  const invalid = issues.some((issue) => issue.field === field);

  async function upload(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_INLINE_IMAGE_BYTES) {
      setUploadError(`Pictures must be ${formatFileSize(MAX_INLINE_IMAGE_BYTES)} or smaller.`);
      return;
    }
    setUploading(true);
    onUploadingChange(true);
    setUploadError("");
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("purpose", "inline-image");
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/message-files`, { method: "POST", body: form });
      const result = await response.json().catch(() => ({})) as { file?: MessageFileRecord; message?: string };
      if (!response.ok || !result.file) throw new Error(result.message ?? "The picture could not be uploaded.");
      onUploaded(result.file);
      onChange(`${MESSAGE_FILE_SCHEME}${result.file.id}`);
    } catch (caught) {
      setUploadError(caught instanceof Error ? caught.message : "The picture could not be uploaded.");
    } finally {
      setUploading(false);
      onUploadingChange(false);
    }
  }

  return (
    <div className={styles.picture} role="group" aria-label={label}>
      <strong>{label}</strong>
      <label htmlFor={`${base}-choose`}>
        Choose an uploaded picture
        <select
          id={`${base}-choose`}
          value={isUpload ? value : ""}
          disabled={disabled}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${base}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{isUpload ? "None (remove the picture)" : "None chosen"}</option>
          {isUpload && !known && <option value={value}>An uploaded picture that is no longer available</option>}
          {images.map((image) => <option key={image.id} value={`${MESSAGE_FILE_SCHEME}${image.id}`}>{image.filename}</option>)}
        </select>
      </label>
      {isUpload && known && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className={styles.thumb} src={messageFileUrl(eventId, uploadedId, "inline")} alt="" width={120} height={90} />
      )}
      <label className="secondary-button file-button" htmlFor={`${base}-upload`}>
        <FileUp aria-hidden="true" size={16} /> {uploading ? "Uploading…" : "Upload a picture"}
        <input
          id={`${base}-upload`}
          type="file"
          className="sr-only"
          accept={MESSAGE_IMAGE_ACCEPT}
          disabled={disabled || uploading}
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = "";
            void upload(file);
          }}
        />
      </label>
      <label htmlFor={`${base}-address`}>
        Or a public https:// picture address
        <input
          id={`${base}-address`}
          type="text"
          inputMode="url"
          value={isUpload ? "" : value}
          disabled={disabled}
          placeholder="https://example.org/photo.jpg"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${base}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <p className={styles.help}>
        PNG, JPEG or WebP, {formatFileSize(MAX_INLINE_IMAGE_BYTES)} or smaller. An uploaded picture is sent inside the email, so it shows without &quot;download pictures&quot;.
        {help ? ` ${help}` : ""}
      </p>
      {uploading && <p className={styles.status} role="status">Uploading…</p>}
      {uploadError && <p className={styles.fieldError} role="alert">{uploadError}</p>}
      <FieldError id={base} issues={issues} field={field} />
    </div>
  );
}
