"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { BUILDER_BLOCK_TYPES, blockLabel, newBlock, type BuilderBlockType } from "@/modules/content-blocks/block-catalog";
import { MAX_BLOCKS, MAX_EVENT_LIST_ITEMS, type Block, type BlockDocument } from "@/modules/content-blocks/schema";
import { useState } from "react";
import { useConfirm } from "@/components/use-confirm";

/**
 * The editing form for a shared-blocks section on an event page (#2190). It edits the same document the builder
 * screen does, with the text blocks only (photo blocks need the image picker and come later; one already in a document
 * is kept as it is). The server checks every value against the block schema on save.
 */

export type SharedBlocksDraft = { schemaVersion: 1; blocks: Block[] };

export function readDraftDocument(data: unknown): SharedBlocksDraft {
  const raw = typeof data === "object" && data !== null ? (data as { blocks?: unknown }) : {};
  return { schemaVersion: 1, blocks: Array.isArray(raw.blocks) ? (raw.blocks as Block[]) : [] };
}

function Field({ label, value, max, rows, onChange }: { label: string; value: string; max: number; rows?: number; onChange: (value: string) => void }) {
  return (
    <label>
      {label}
      {rows
        ? <textarea maxLength={max} rows={rows} value={value} onChange={(event) => onChange(event.target.value)} />
        : <input maxLength={max} value={value} onChange={(event) => onChange(event.target.value)} />}
    </label>
  );
}

function BlockFields({ block, onChange }: { block: Block; onChange: (block: Block) => void }) {
  switch (block.type) {
    case "header":
      return (
        <>
          <Field label="Title" value={block.title} max={120} onChange={(title) => onChange({ ...block, title })} />
          <Field label="Subtitle (optional)" value={block.subtitle ?? ""} max={200} onChange={(subtitle) => onChange({ ...block, subtitle: subtitle || undefined })} />
        </>
      );
    case "message":
      return <Field label="Text" value={block.markdown} max={5000} rows={5} onChange={(markdown) => onChange({ ...block, markdown })} />;
    case "story":
      return (
        <>
          <Field label="Heading" value={block.heading} max={120} onChange={(heading) => onChange({ ...block, heading })} />
          <Field label="Text" value={block.markdown} max={3000} rows={5} onChange={(markdown) => onChange({ ...block, markdown })} />
        </>
      );
    case "scripture":
      return (
        <>
          <Field label="Verse" value={block.text} max={600} rows={3} onChange={(text) => onChange({ ...block, text })} />
          <Field label="Reference" value={block.reference} max={80} onChange={(reference) => onChange({ ...block, reference })} />
        </>
      );
    case "button":
      return (
        <>
          <Field label="Button label" value={block.label} max={60} onChange={(label) => onChange({ ...block, label })} />
          <Field label="Link (http://, https://, mailto: or tel:)" value={block.url} max={500} onChange={(url) => onChange({ ...block, url })} />
          {!block.url.trim() && <p className="field-help">Add a link, or the button will not show on the page.</p>}
        </>
      );
    case "footer":
      return <Field label="Small print" value={block.text} max={600} rows={2} onChange={(text) => onChange({ ...block, text })} />;
    case "spacer":
      return (
        <label>
          Size
          <select value={block.size} onChange={(event) => onChange({ ...block, size: event.target.value as "small" | "medium" | "large" })}>
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
          </select>
        </label>
      );
    case "eventList":
      return (
        <>
          <Field label="Heading (optional)" value={block.heading ?? ""} max={120} onChange={(heading) => onChange({ ...block, heading: heading || undefined })} />
          {block.items.map((item, index) => (
            <fieldset className="event-block-row" key={index}>
              <legend>Event {index + 1}</legend>
              <Field label="Title" value={item.title} max={120} onChange={(title) => onChange({ ...block, items: block.items.map((it, i) => (i === index ? { ...it, title } : it)) })} />
              <Field label="Date" value={item.dateText} max={80} onChange={(dateText) => onChange({ ...block, items: block.items.map((it, i) => (i === index ? { ...it, dateText } : it)) })} />
              <Field label="Link (optional)" value={item.url ?? ""} max={500} onChange={(url) => onChange({ ...block, items: block.items.map((it, i) => (i === index ? { ...it, url: url || undefined } : it)) })} />
              <div className="form-actions">
                <button className="secondary-button" type="button" aria-label={`Remove event ${index + 1}`} onClick={() => onChange({ ...block, items: block.items.filter((_, i) => i !== index) })}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            </fieldset>
          ))}
          {block.items.length < MAX_EVENT_LIST_ITEMS && (
            <button className="secondary-button" type="button" onClick={() => onChange({ ...block, items: [...block.items, { title: "", dateText: "" }] })}>
              <Plus size={15} aria-hidden="true" /> Add an event
            </button>
          )}
        </>
      );
    case "banner":
    case "gallery":
      return <p className="field-help">This photo block is kept as it is. Photo blocks are edited in a later step.</p>;
    case "divider":
      return <p className="field-help">A thin line between blocks.</p>;
  }
}

export function SharedBlocksEditor({ data, onChange }: { data: unknown; onChange: (document: BlockDocument) => void }) {
  const document = readDraftDocument(data);
  const [toAdd, setToAdd] = useState<BuilderBlockType>("message");
  const { confirm, confirmDialog } = useConfirm();
  const update = (blocks: Block[]) => onChange({ schemaVersion: 1, blocks });
  const move = (index: number, by: -1 | 1) => {
    const next = [...document.blocks];
    const target = index + by;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    update(next);
  };
  const remove = async (index: number) => {
    const block = document.blocks[index];
    const name = `${blockLabel(block.type)} ${index + 1}`;
    const ok = await confirm({
      title: `Remove ${name}`,
      confirmLabel: `Remove ${name}`,
      destructive: true,
      body: <p>This removes the whole block and everything typed in it. You can add a new block again, but not get this one back.</p>,
    });
    if (ok) update(document.blocks.filter((_, i) => i !== index));
  };
  return (
    <div className="form-stack">
      {document.blocks.length === 0 && <p className="field-help">No blocks yet. Add one below.</p>}
      {document.blocks.map((block, index) => (
        <fieldset className="event-block-row" key={block.id}>
          <legend>{blockLabel(block.type)} {index + 1}</legend>
          <BlockFields block={block} onChange={(changed) => update(document.blocks.map((entry, i) => (i === index ? changed : entry)))} />
          <div className="form-actions">
            <button className="secondary-button" type="button" aria-label={`Move ${blockLabel(block.type)} ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} aria-hidden="true" /></button>
            <button className="secondary-button" type="button" aria-label={`Move ${blockLabel(block.type)} ${index + 1} down`} disabled={index === document.blocks.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} aria-hidden="true" /></button>
            <button className="secondary-button" type="button" aria-label={`Remove ${blockLabel(block.type)} ${index + 1}`} onClick={() => void remove(index)}><Trash2 size={15} aria-hidden="true" /></button>
          </div>
        </fieldset>
      ))}
      {document.blocks.length < MAX_BLOCKS && (
        <div className="event-block-picker">
          <label>
            Add to this section
            <select value={toAdd} onChange={(event) => setToAdd(event.target.value as BuilderBlockType)}>
              {BUILDER_BLOCK_TYPES.map((type) => <option value={type} key={type}>{blockLabel(type)}</option>)}
            </select>
          </label>
          <button className="secondary-button" type="button" onClick={() => update([...document.blocks, newBlock(toAdd, new Set(document.blocks.map((block) => block.id)))])}>
            <Plus size={15} aria-hidden="true" /> Add
          </button>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
