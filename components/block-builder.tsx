"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { BUILDER_BLOCK_TYPES, blockLabel, blockSummary, newBlock, type BuilderBlockType } from "@/modules/content-blocks/block-catalog";
import { MAX_BLOCKS, MAX_EVENT_LIST_ITEMS, type Block, type BlockDocument } from "@/modules/content-blocks/schema";
import type { BlockCheckIssue } from "@/modules/content-blocks/block-send-check";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { BlockDraftSend } from "@/components/block-draft-send";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "./block-builder.module.css";

type Preview = { html: string; text: string; issues: BlockCheckIssue[]; hasErrors: boolean };
type ViewMode = "phone" | "desktop" | "text";
type Notice = { tone: "ok" | "error"; text: string } | null;

export type BlockBuilderProps = {
  draftId: string;
  /** The draft routes this screen talks to: the staff routes by default, or one club's (#2190). */
  apiBase?: string;
  /** Where "delete" goes back to. */
  listHref?: string;
  /** The block types offered in "Add a block". The server holds a club to its own set whatever this says. */
  blockTypes?: readonly BuilderBlockType[];
  /** Who sees the draft's name, in the label of the name box. */
  nameLabel?: string;
  /** What the screen says about sending to real people. */
  sendNote?: { text: string; href?: string; linkText?: string };
  /** Sending this draft to the club's people (#2190, step 5). Absent for the staff builder, which does not send to real people. */
  clubSend?: { clubName: string; clubKind?: string | null; sentAt: string | null };
  /** Sending a staff draft to chosen clubs (#2248): the clubs to choose from, whether several may be chosen at once (staff, #2190), and whether the draft was already sent. */
  staffSend?: { clubs: { id: string; name: string; clubKind?: string | null }[]; multiple?: boolean; sentAt: string | null; /** Where the draft a copy makes opens. Defaults to the staff builder. */ copyOpenBase?: string };
  /**
   * The design of an automatic email (#2190): no draft name and nothing to delete, and the screen's own publish controls
   * under "When this is used". `actions` is told whether there are unsaved changes and which saved version is on screen.
   */
  automatic?: { previewNote: string; stored: boolean; actions: (state: { dirty: boolean; busy: boolean; updatedAt: string; revision: number }) => ReactNode };
  initial: { title: string; subject: string; preheader: string; document: BlockDocument; updatedAt: string };
  canTestSend: boolean;
  ownAddress: string;
};

const LEVEL_LABEL = { error: "Fix before sending", warning: "Check", suggestion: "Suggestion" } as const;

const STAFF_SEND_NOTE = { text: "Sending to real people is not part of this screen. It will always need a confirm step that shows how many people will get it." };

export function BlockBuilder({
  draftId, initial, canTestSend, ownAddress,
  apiBase = "/api/admin/message-drafts", listHref = "/admin/clubs/message-builder", blockTypes = BUILDER_BLOCK_TYPES,
  nameLabel = "Draft name (staff only)", sendNote = STAFF_SEND_NOTE, clubSend, staffSend, automatic,
}: BlockBuilderProps) {
  const router = useRouter();
  const [title, setTitle] = useState(initial.title);
  const [subject, setSubject] = useState(initial.subject);
  const [preheader, setPreheader] = useState(initial.preheader);
  const [blocks, setBlocks] = useState<Block[]>(initial.document.blocks);
  const [selectedId, setSelectedId] = useState<string | null>(initial.document.blocks[0]?.id ?? null);
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(initial.updatedAt);
  // Every edit bumps `revision`; a save marks the revision it sent as saved, so an edit made while a save is in flight stays unsaved.
  const [revision, setRevision] = useState(0);
  const [savedRevision, setSavedRevision] = useState(0);
  const revisionRef = useRef(0);
  const dirty = revision !== savedRevision;
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<null | "save" | "test" | "delete">(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [sentAt, setSentAt] = useState<string | null>(clubSend?.sentAt ?? staffSend?.sentAt ?? null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("phone");
  const editorRef = useRef<HTMLDivElement>(null);

  const doc = useMemo<BlockDocument>(() => ({ schemaVersion: 1, blocks }), [blocks]);
  const selected = blocks.find((block) => block.id === selectedId) ?? null;
  const touch = useCallback(() => { revisionRef.current += 1; setRevision(revisionRef.current); setNotice(null); }, []);

  // Preview and Send Check: rendered on the server from the same code a test send uses. Debounced; the last answer wins.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`${apiBase}/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subject, preheader, document: doc }),
          signal: controller.signal,
        });
        const body = (await response.json().catch(() => ({}))) as Partial<Preview> & { message?: string };
        if (!response.ok) { setPreviewError(body.message ?? "The preview could not be made."); return; }
        setPreview(body as Preview);
        setPreviewError(null);
      } catch (error) {
        if ((error as { name?: string }).name !== "AbortError") setPreviewError("The preview could not be made. Check your connection.");
      }
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [apiBase, subject, preheader, doc]);

  const allowNavigation = useUnsavedChangesGuard(dirty, "You have changes to this email that are not saved. Leave this page and discard them?");

  function setBlock(id: string, patch: Record<string, unknown>) {
    setBlocks((current) => current.map((block) => (block.id === id ? ({ ...block, ...patch } as Block) : block)));
    touch();
  }

  function add(type: BuilderBlockType) {
    if (blocks.length >= MAX_BLOCKS) { setNotice({ tone: "error", text: `An email can have up to ${MAX_BLOCKS} blocks.` }); return; }
    const created = newBlock(type, new Set(blocks.map((block) => block.id)));
    setBlocks((current) => [...current, created]);
    setSelectedId(created.id);
    touch();
  }

  function move(index: number, by: -1 | 1) {
    setBlocks((current) => {
      const target = index + by;
      if (target < 0 || target >= current.length) return current;
      const next = current.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    touch();
  }

  async function remove(block: Block) {
    const id = block.id;
    const name = blockLabel(block.type);
    const ok = await confirm({
      title: `Remove this ${name} block`,
      body: `It is taken out of this email. Your other blocks stay as they are. Nothing is deleted until you save the ${automatic ? "design" : "draft"}.`,
      confirmLabel: `Remove ${name}`,
      destructive: true,
    });
    if (!ok) return;
    setBlocks((current) => current.filter((block) => block.id !== id));
    if (selectedId === id) setSelectedId(null);
    touch();
  }

  async function save(): Promise<boolean> {
    setBusy("save");
    setNotice(null);
    const sentRevision = revisionRef.current;
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, subject, preheader, document: doc, baseUpdatedAt }),
      });
      const body = (await response.json().catch(() => ({}))) as { updatedAt?: string; message?: string };
      if (!response.ok || !body.updatedAt) {
        setNotice({ tone: "error", text: notSavedMessage(body.message ?? "the draft could not be saved.") });
        return false;
      }
      setBaseUpdatedAt(body.updatedAt);
      setSavedRevision(sentRevision);
      setNotice({ tone: "ok", text: savedMessage() });
      return true;
    } catch {
      setNotice({ tone: "error", text: notSavedMessage("check your connection and try again.") });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    if (dirty && !(await save())) return;
    setBusy("test");
    setNotice(null);
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}/test-send`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      setNotice(response.ok
        ? { tone: "ok", text: `A test was sent to ${ownAddress}. It can take a minute to arrive.` }
        : { tone: "error", text: body.message ?? "The test could not be sent." });
    } catch {
      setNotice({ tone: "error", text: "The test could not be sent. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  async function deleteDraft() {
    const ok = await confirm({
      title: "Delete this draft",
      body: "The draft and everything in it is deleted for everyone. This cannot be undone.",
      confirmLabel: "Delete draft",
      destructive: true,
    });
    if (!ok) return;
    setBusy("delete");
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}`, { method: "DELETE" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        setNotice({ tone: "error", text: body.message ?? "The draft could not be deleted." });
        setBusy(null);
        return;
      }
      allowNavigation();
      router.push(listHref);
    } catch {
      setNotice({ tone: "error", text: "The draft could not be deleted." });
      setBusy(null);
    }
  }

  function selectFromIssue(blockId: string) {
    setSelectedId(blockId);
    editorRef.current?.scrollIntoView?.({ block: "nearest" });
  }

  const errorCount = preview?.issues.filter((issue) => issue.level === "error").length ?? 0;

  return (
    <div className="page-stack">
      <div className={styles.topBar}>
        {!automatic && (
          <label className={styles.field}>
            {nameLabel}
            <input maxLength={120} onChange={(event) => { setTitle(event.target.value); touch(); }} value={title} />
          </label>
        )}
        <span className={styles.spacer} />
        <button className="secondary-button" disabled={busy !== null || !dirty || sentAt !== null} onClick={() => void save()} type="button">{busy === "save" ? "Saving…" : automatic ? "Save design" : "Save draft"}</button>
        {canTestSend && (
          <button className="secondary-button" disabled={busy !== null || title.trim().length === 0} onClick={() => void sendTest()} type="button">{busy === "test" ? "Sending…" : "Send test to me"}</button>
        )}
        {sentAt === null && !automatic && <button className="secondary-button" disabled={busy !== null} onClick={() => void deleteDraft()} type="button">Delete draft</button>}
      </div>
      {notice
        ? <FormMessage message={notice.text} tone={notice.tone === "error" ? "error" : "success"} />
        : <p aria-live="polite" className={styles.status} role="status">{dirty ? "You have changes that are not saved." : automatic && !automatic.stored && savedRevision === 0 ? "Nothing is saved yet. This is the starting design." : savedMessage()}</p>}
      {confirmDialog}

      <div className={styles.shell}>
        <section aria-labelledby="bb-add" className={styles.panel}>
          <h2 className={styles.panelTitle} id="bb-add">Add a block</h2>
          <ul className={styles.palette}>
            {blockTypes.map((type) => (
              <li key={type}><button className={`secondary-button ${styles.addButton}`} disabled={blocks.length >= MAX_BLOCKS} onClick={() => add(type)} type="button">{blockLabel(type)}</button></li>
            ))}
          </ul>
          <p className={styles.note}>Photos are added in a later step.</p>
          <h2 className={styles.panelTitle} id="bb-list">This email</h2>
          {blocks.length === 0 ? <p className={styles.note}>No blocks yet. Add a Message to start.</p> : (
            <ol aria-labelledby="bb-list" className={styles.blocks}>
              {blocks.map((block, index) => (
                <li className={styles.row} key={block.id}>
                  <button aria-current={block.id === selectedId} className={`secondary-button ${styles.rowSelect}`} onClick={() => setSelectedId(block.id)} type="button">
                    <span className={styles.rowName}>{blockLabel(block.type)}</span>
                    {blockSummary(block) && <span className={styles.rowHint}>{blockSummary(block)}</span>}
                  </button>
                  <span className={styles.rowTools}>
                    <button aria-label={`Move ${blockLabel(block.type)} up`} className={`secondary-button ${styles.iconButton}`} disabled={index === 0} onClick={() => move(index, -1)} type="button"><ArrowUp aria-hidden="true" size={16} /></button>
                    <button aria-label={`Move ${blockLabel(block.type)} down`} className={`secondary-button ${styles.iconButton}`} disabled={index === blocks.length - 1} onClick={() => move(index, 1)} type="button"><ArrowDown aria-hidden="true" size={16} /></button>
                    <button aria-label={`Remove ${blockLabel(block.type)}`} className={`secondary-button ${styles.iconButton}`} onClick={() => void remove(block)} type="button"><Trash2 aria-hidden="true" size={16} /></button>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="bb-preview" className={styles.panel}>
          <div className={styles.topBar}>
            <h2 className={styles.panelTitle} id="bb-preview">Preview</h2>
            <span className={styles.spacer} />
            <div aria-label="Preview as" className={styles.tabs} role="group">
              {(["phone", "desktop", "text"] as const).map((value) => (
                <button aria-pressed={mode === value} className={`secondary-button ${styles.tab}`} key={value} onClick={() => setMode(value)} type="button">
                  {value === "phone" ? "Phone" : value === "desktop" ? "Desktop" : "Plain text"}
                </button>
              ))}
            </div>
          </div>
          {previewError && <p className={`${styles.status} ${styles.statusError}`} role="alert">{previewError}</p>}
          <div className={styles.stage}>
            {!preview ? <p className={styles.note}>Making the preview…</p> : mode === "text" ? (
              <pre className={styles.plain} tabIndex={0}>{preview.text}</pre>
            ) : (
              // No scripts, forms or navigation: the preview cannot do anything but show the email.
              <iframe className={`${styles.frame} ${mode === "desktop" ? styles.frameWide : ""}`} sandbox="" srcDoc={preview.html} title={`Email preview, ${mode}`} />
            )}
          </div>
          <p className={styles.note}>{automatic ? automatic.previewNote : <>The unsubscribe link and the &ldquo;why you got this&rdquo; line are added automatically and cannot be removed. A test email is sent to your own address only.</>}</p>
        </section>

        <section aria-labelledby="bb-edit" className={styles.panel} ref={editorRef}>
          <h2 className={styles.panelTitle} id="bb-edit">{selected ? `Edit: ${blockLabel(selected.type)}` : "Email details"}</h2>
          <div className={styles.fields}>
            <label className={styles.field}>
              Subject
              <input maxLength={200} onChange={(event) => { setSubject(event.target.value); touch(); }} value={subject} />
            </label>
            <label className={styles.field}>
              Preview line (shown after the subject in an inbox)
              <input maxLength={200} onChange={(event) => { setPreheader(event.target.value); touch(); }} value={preheader} />
            </label>
          </div>
          {selected && <BlockFields block={selected} onChange={(patch) => setBlock(selected.id, patch)} />}

          <h2 className={styles.panelTitle}>Send Check</h2>
          {!preview ? <p className={styles.note}>Checking…</p> : preview.issues.length === 0 ? (
            <ul className={styles.issues}><li className={`${styles.issue} ${styles.issueOk}`}><span className={styles.issueLevel}>All clear</span>{automatic ? "Nothing to fix." : "Nothing to fix. The unsubscribe link and sender details are in place."}</li></ul>
          ) : (
            <ul className={styles.issues}>
              {preview.issues.map((issue, index) => (
                <li className={`${styles.issue} ${issue.level === "error" ? styles.issueError : issue.level === "warning" ? styles.issueWarning : ""}`} key={`${issue.blockId ?? "doc"}-${index}`}>
                  <span className={styles.issueLevel}>{LEVEL_LABEL[issue.level]}</span>
                  <span>{issue.message}</span>
                  {issue.blockId && blocks.some((block) => block.id === issue.blockId) && (
                    <button className={`text-button ${styles.issueButton}`} onClick={() => selectFromIssue(issue.blockId!)} type="button">Go to this block</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {errorCount > 0 && <p className={styles.note}>{automatic ? "This design cannot be published or tested" : "A test cannot be sent"} until the items marked &ldquo;Fix before sending&rdquo; are fixed.</p>}
          {automatic ? (
            <>
              <h2 className={styles.panelTitle}>When this is used</h2>
              {automatic.actions({ dirty, busy: busy !== null, updatedAt: baseUpdatedAt, revision })}
            </>
          ) : clubSend ? (
            <>
              <h2 className={styles.panelTitle} id="bb-send">Send to your club</h2>
              <BlockDraftSend apiBase={apiBase} clubKind={clubSend.clubKind} clubName={clubSend.clubName} dirty={dirty} disabled={busy !== null} draftId={draftId} onSent={setSentAt} save={save} sentAt={sentAt} />
            </>
          ) : staffSend ? (
            <>
              <h2 className={styles.panelTitle} id="bb-send">{staffSend.multiple ? "Send to clubs" : "Send to a club"}</h2>
              <BlockDraftSend apiBase={apiBase} clubChoices={staffSend.clubs} multipleClubs={staffSend.multiple} clubName="" copyOpenBase={staffSend.copyOpenBase} dirty={dirty} disabled={busy !== null} draftId={draftId} onSent={setSentAt} save={save} sentAt={sentAt} />
            </>
          ) : (
            <p className={styles.note}>{sendNote.text}{sendNote.href && sendNote.linkText ? <>{" "}<a href={sendNote.href}>{sendNote.linkText}</a></> : null}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function Text({ label, value, max, onChange, help, multiline }: { label: string; value: string; max: number; onChange: (value: string) => void; help?: string; multiline?: boolean }) {
  return (
    <label className={styles.field}>
      {label}
      {multiline
        ? <textarea maxLength={max} onChange={(event) => onChange(event.target.value)} value={value} />
        : <input maxLength={max} onChange={(event) => onChange(event.target.value)} value={value} />}
      {help && <span className={styles.help}>{help}</span>}
    </label>
  );
}

const MARKDOWN_HELP = "Plain text. **bold**, *italic*, [link text](https://address), - bullet lists, 1. numbered lists and ## headings work. Nothing else is read as formatting.";

function BlockFields({ block, onChange }: { block: Block; onChange: (patch: Record<string, unknown>) => void }) {
  switch (block.type) {
    case "header":
      return (
        <div className={styles.fields}>
          <Text label="Title" max={120} onChange={(title) => onChange({ title })} value={block.title} />
          <Text label="Subtitle (optional)" max={200} onChange={(subtitle) => onChange({ subtitle: subtitle || undefined })} value={block.subtitle ?? ""} />
        </div>
      );
    case "message":
      return <div className={styles.fields}><Text help={MARKDOWN_HELP} label="Text" max={5000} multiline onChange={(markdown) => onChange({ markdown })} value={block.markdown} /></div>;
    case "story":
      return (
        <div className={styles.fields}>
          <Text label="Heading" max={120} onChange={(heading) => onChange({ heading })} value={block.heading} />
          <Text help={MARKDOWN_HELP} label="Text" max={3000} multiline onChange={(markdown) => onChange({ markdown })} value={block.markdown} />
          {block.image && <p className={styles.note}>This story has a photo. Photos cannot be changed on this screen yet.</p>}
        </div>
      );
    case "scripture":
      return (
        <div className={styles.fields}>
          <Text label="Verse" max={600} multiline onChange={(text) => onChange({ text })} value={block.text} />
          <Text label="Reference, such as John 3:16" max={80} onChange={(reference) => onChange({ reference })} value={block.reference} />
        </div>
      );
    case "button":
      return (
        <div className={styles.fields}>
          <Text label="Button text" max={60} onChange={(label) => onChange({ label })} value={block.label} />
          <Text help="Starts with https://, http://, mailto: or tel:." label="Link" max={500} onChange={(url) => onChange({ url })} value={block.url} />
        </div>
      );
    case "spacer":
      return (
        <div className={styles.fields}>
          <label className={styles.field}>
            Size
            <select onChange={(event) => onChange({ size: event.target.value })} value={block.size}>
              <option value="small">Small</option>
              <option value="medium">Medium</option>
              <option value="large">Large</option>
            </select>
          </label>
        </div>
      );
    case "footer":
      return <div className={styles.fields}><Text label="Footer text" max={600} multiline onChange={(text) => onChange({ text })} value={block.text} help="Shown in the email's footer, above the unsubscribe link." /></div>;
    case "eventList":
      return (
        <div className={styles.fields}>
          <Text label="Heading (optional)" max={120} onChange={(heading) => onChange({ heading: heading || undefined })} value={block.heading ?? ""} />
          <ul className={styles.items}>
            {block.items.map((item, index) => {
              const set = (patch: Record<string, unknown>) => onChange({ items: block.items.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)) });
              return (
                <li className={styles.item} key={index}>
                  <Text label={`Event ${index + 1} name`} max={120} onChange={(title) => set({ title })} value={item.title} />
                  <Text label="When, in words" max={80} onChange={(dateText) => set({ dateText })} value={item.dateText} />
                  <Text label="Link (optional)" max={500} onChange={(url) => set({ url: url || undefined })} value={item.url ?? ""} />
                  <button className="secondary-button" onClick={() => onChange({ items: block.items.filter((_, at) => at !== index) })} type="button">Remove event {index + 1}</button>
                </li>
              );
            })}
          </ul>
          <button className="secondary-button" disabled={block.items.length >= MAX_EVENT_LIST_ITEMS} onClick={() => onChange({ items: [...block.items, { title: "", dateText: "" }] })} type="button">Add an event</button>
        </div>
      );
    case "divider":
      return <p className={styles.note}>A thin line. Nothing to set.</p>;
    case "banner":
    case "gallery":
      return <p className={styles.note}>This block holds photos, which cannot be changed on this screen yet. You can move or remove it.</p>;
  }
}
