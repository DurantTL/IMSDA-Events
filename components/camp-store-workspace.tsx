"use client";

import { useEffect, useMemo, useState } from "react";
import { EditorDialog } from "@/components/editor-dialog";
import { ExportLink } from "@/components/export-link";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { Money } from "@/components/exact-value";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  MAX_NAME_LENGTH,
  MAX_SKU_LENGTH,
  isLowStock,
  movementLabels,
  recordableMovementTypes,
  stockStatusLabel,
  type CampStoreItemView,
  type MerchandiseChoice,
  type MovementView,
  type RecordableMovementType,
} from "@/modules/camp-store/domain";
import { parseDollarsToCents } from "@/modules/event-budgets/domain";
import { dateTimeInZone } from "@/lib/format-date-time";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "@/components/camp-store-workspace.module.css";

type State = { items: CampStoreItemView[]; choices: MerchandiseChoice[] };
type Dialog =
  | { kind: "item"; item: CampStoreItemView | null }
  | { kind: "stock" | "history"; item: CampStoreItemView }
  | { kind: "import" }
  | null;

const COLUMNS = ["name", "category", "price", "onHand", "status"] as const;
type Column = (typeof COLUMNS)[number];
const DEFAULT_SORT: SortState<Column> = { key: "name", dir: "asc" };
const accessors: Record<Column, (item: CampStoreItemView) => string | number> = {
  name: (item) => item.name,
  category: (item) => item.category,
  price: (item) => item.priceCents,
  onHand: (item) => item.onHand,
  status: stockStatusLabel,
};
const sortWords: Record<Column, string> = { name: "item name", category: "category", price: "price", onHand: "number on hand", status: "status" };
const PAGE_SIZE = 25;
const HISTORY_PAGE_SIZE = 10;

/** Sends JSON and returns the parsed body, or the server's plain reason. */
async function send<T>(url: string, method: string, body: unknown): Promise<{ data: T } | { error: string }> {
  try {
    const response = await fetch(url, { method, cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({})) as T & { message?: string };
    return response.ok ? { data } : { error: notSavedMessage(data.message ?? "Try again.") };
  } catch {
    return { error: notSavedMessage("Check your connection and try again.") };
  }
}

/** Camp store items and stock (#94 slice 1). The server checks permission, the module switch and the stock count on every call. */
export function CampStoreWorkspace({ eventId, initial }: { eventId: string; initial: State }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/camp-store`;
  const [state, setState] = useState(initial);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [page, setPage] = useState(1);
  const sort = useAddressSort(COLUMNS, DEFAULT_SORT, () => setPage(1));
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(dirty);

  const archivedCount = state.items.filter((item) => item.isArchived).length;
  const lowCount = state.items.filter(isLowStock).length;
  const rows = useMemo(() => sortRows(state.items.filter((item) => showArchived || !item.isArchived), sort.key, sort.dir, accessors), [state.items, showArchived, sort.key, sort.dir]);
  const slice = paginate(rows, page, PAGE_SIZE);
  const addable = state.choices.filter((choice) => !choice.alreadyAdded);

  function open(next: Dialog) {
    setMessage(null);
    setDirty(false);
    setDialog(next);
  }

  async function requestClose() {
    if (dirty && !(await confirm({ title: "Discard your changes?", body: "What you typed will be lost.", confirmLabel: "Discard changes", destructive: true }))) return;
    setDirty(false);
    setDialog(null);
  }

  async function reload() {
    try {
      const response = await fetch(base, { cache: "no-store" });
      if (response.ok) setState(await response.json() as State);
      else setMessage({ tone: "error", text: "The list could not be refreshed. Reload the page." });
    } catch {
      setMessage({ tone: "error", text: "The list could not be refreshed. Reload the page." });
    }
  }

  async function saved(text: string) {
    setDirty(false);
    setDialog(null);
    setMessage({ tone: "success", text: savedMessage(text) });
    await reload();
  }

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <section aria-labelledby="camp-store-items-heading" className="panel page-stack">
        <h2 id="camp-store-items-heading">Items and stock</h2>
        <div className={styles.toolbar}>
          <button className="primary-button" onClick={() => open({ kind: "item", item: null })} type="button">Add item</button>
          {addable.length > 0 && <button className="secondary-button" onClick={() => open({ kind: "import" })} type="button">Add from merchandise</button>}
          {state.items.length > 0 && <ExportLink className="secondary-button" href={`${base}/export`}>Download stock CSV</ExportLink>}
          {archivedCount > 0 && (
            <label className={styles.check}>
              <input checked={showArchived} onChange={(event) => { setShowArchived(event.target.checked); setPage(1); }} type="checkbox" />
              Show archived ({archivedCount})
            </label>
          )}
        </div>
        <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
        {lowCount > 0 && <p className={styles.low} data-testid="camp-store-low-count">{lowCount} {lowCount === 1 ? "item is" : "items are"} low on stock.</p>}
        {rows.length === 0 ? (
          <p className={styles.muted}>{state.items.length === 0 ? "No items yet. Add an item, then record the stock you received." : "Every item is archived. Show archived to restore one, or add a new item."}</p>
        ) : (
          <div className="report-table-wrap">
            <SortOrderNote>{sortOrderText(sortWords[sort.key ?? "name"], sort.dir, sort.key === "price" || sort.key === "onHand" ? "number" : "text")}</SortOrderNote>
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Camp store items</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <SortableHeader active={sort.key === "name"} direction={sort.dir} label="Item" onSort={() => sort.toggle("name")} />
                  <SortableHeader active={sort.key === "category"} direction={sort.dir} label="Category" onSort={() => sort.toggle("category")} />
                  <SortableHeader active={sort.key === "price"} direction={sort.dir} label="Price" onSort={() => sort.toggle("price")} />
                  <SortableHeader active={sort.key === "onHand"} direction={sort.dir} label="On hand" onSort={() => sort.toggle("onHand")} />
                  <SortableHeader active={sort.key === "status"} direction={sort.dir} label="Status" onSort={() => sort.toggle("status")} />
                  <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {slice.items.map((item) => (
                  <tr key={item.id} role="row">
                    <th role="rowheader" scope="row">
                      <span translate="no">{item.name}</span>
                      {item.sku && <span className={styles.sku}>SKU <span translate="no">{item.sku}</span></span>}
                    </th>
                    <td {...cardCell("Category")}><span translate="no">{item.category}</span></td>
                    <td {...cardCell("Price")}><Money cents={item.priceCents} />{item.taxable ? " (taxable)" : ""}</td>
                    <td {...cardCell("On hand")}>{item.onHand}</td>
                    <td {...cardCell("Status")}><span className={isLowStock(item) || (!item.isArchived && item.onHand === 0) ? styles.low : undefined}>{stockStatusLabel(item)}</span></td>
                    <td {...cardCell(null)}>
                      <div className={styles.actions}>
                        {!item.isArchived && <button aria-label={`Record stock for ${item.name}`} className="secondary-button" onClick={() => open({ kind: "stock", item })} type="button">Record stock</button>}
                        <button aria-label={`History of ${item.name}`} className="secondary-button" onClick={() => open({ kind: "history", item })} type="button">History</button>
                        <button aria-label={`Edit ${item.name}`} className="secondary-button" onClick={() => open({ kind: "item", item })} type="button">Edit</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPager label="Item pages" noun="items" nounOne="item" onPage={setPage} slice={slice} />
      </section>

      {dialog?.kind === "item" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the item form" onRequestClose={requestClose} title={dialog.item ? "Edit item" : "Add item"}>
          <ItemForm base={base} item={dialog.item} onCancel={requestClose} onDirty={setDirty} onSaved={saved} />
        </EditorDialog>
      )}
      {dialog?.kind === "stock" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the stock form" eyebrow={dialog.item.name} onRequestClose={requestClose} title="Record stock">
          <StockForm base={base} item={dialog.item} onCancel={requestClose} onDirty={setDirty} onSaved={saved} />
        </EditorDialog>
      )}
      {dialog?.kind === "history" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the history" eyebrow={dialog.item.name} onRequestClose={requestClose} title="Stock history">
          <History base={base} item={dialog.item} />
        </EditorDialog>
      )}
      {dialog?.kind === "import" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the add from merchandise form" onRequestClose={requestClose} title="Add from merchandise">
          <ImportForm base={base} choices={addable} onCancel={requestClose} onDirty={setDirty} onSaved={saved} />
        </EditorDialog>
      )}
    </div>
  );
}

type FormProps = { base: string; onCancel: () => void; onDirty: (dirty: boolean) => void; onSaved: (message: string) => Promise<void> };

function ItemForm({ base, item, onCancel, onDirty, onSaved }: FormProps & { item: CampStoreItemView | null }) {
  const [name, setName] = useState(item?.name ?? "");
  const [category, setCategory] = useState(item?.category ?? "");
  const [price, setPrice] = useState(item ? formatCents(item.priceCents, { grouping: false }).slice(1) : "");
  const [taxable, setTaxable] = useState(item?.taxable ?? false);
  const [sku, setSku] = useState(item?.sku ?? "");
  const [low, setLow] = useState(item?.lowStockLevel?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  const edit = <T,>(set: (value: T) => void) => (value: T) => { set(value); setTouched(true); onDirty(true); setError(""); };

  /** Sends only the archive switch: anything typed in the form is not saved with it. */
  async function setArchived(target: CampStoreItemView) {
    const isArchived = !target.isArchived;
    if (touched && !(await confirm({ title: `${isArchived ? "Archive" : "Restore"} without your changes?`, body: "What you typed will be lost.", confirmLabel: isArchived ? "Archive item" : "Restore item" }))) return;
    setBusy(true);
    const result = await send(`${base}/${encodeURIComponent(target.id)}`, "PATCH", { isArchived });
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(isArchived ? "The item was archived. Its history is kept." : "The item was restored.");
  }

  async function save() {
    const priceCents = parseDollarsToCents(price);
    if (priceCents === null) { setError(notSavedMessage("Enter a price like 12 or 12.50.")); return; }
    if (low.trim() !== "" && !/^\d+$/.test(low.trim())) { setError(notSavedMessage("Enter the low-stock level as a whole number, or leave it empty.")); return; }
    setBusy(true);
    const fields = { name, category, priceCents, taxable, sku, lowStockLevel: low.trim() === "" ? null : Number(low.trim()) };
    const result = item
      ? await send(`${base}/${encodeURIComponent(item.id)}`, "PATCH", fields)
      : await send(base, "POST", fields);
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(item ? "The item was updated." : "The item was added.");
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {confirmDialog}
      <label className={styles.field}>Name<input autoComplete="off" maxLength={MAX_NAME_LENGTH} onChange={(event) => edit(setName)(event.target.value)} required value={name} /></label>
      <label className={styles.field}>Category<input autoComplete="off" maxLength={60} onChange={(event) => edit(setCategory)(event.target.value)} required value={category} /></label>
      <label className={styles.field}>Price in dollars<input autoComplete="off" inputMode="decimal" onChange={(event) => edit(setPrice)(event.target.value)} required value={price} /></label>
      <label className={styles.check}><input checked={taxable} onChange={(event) => edit(setTaxable)(event.target.checked)} type="checkbox" />Taxable (noted only; no tax is worked out)</label>
      <label className={styles.field}>SKU or barcode (optional)<input autoComplete="off" maxLength={MAX_SKU_LENGTH} onChange={(event) => edit(setSku)(event.target.value)} value={sku} /></label>
      <label className={styles.field}>Low-stock level (optional)<input autoComplete="off" inputMode="numeric" onChange={(event) => edit(setLow)(event.target.value)} value={low} /></label>
      {item?.fromMerchandise && <p className={styles.muted}>Copied from merchandise. Changing it here does not change merchandise.</p>}
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save item"}</button>
        {item && <button className="secondary-button" disabled={busy} onClick={() => void setArchived(item)} type="button">{item.isArchived ? "Restore item" : "Archive item"}</button>}
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}

const quantityLabels: Record<RecordableMovementType, string> = {
  RECEIVED: "How many arrived",
  COUNT_CORRECTION: "How many are on the shelf now",
  DAMAGED_LOST: "How many to take off",
  ADJUSTMENT: "How many to add (use a minus sign to take off)",
};

function StockForm({ base, item, onCancel, onDirty, onSaved }: FormProps & { item: CampStoreItemView }) {
  const [type, setType] = useState<RecordableMovementType>("RECEIVED");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One id per opened form: pressing Save twice, or retrying after a lost connection, records the movement once.
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const edit = <T,>(set: (value: T) => void) => (value: T) => { set(value); onDirty(true); setError(""); };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!/^-?\d+$/.test(quantity.trim())) { setError(notSavedMessage("Enter a whole number.")); return; }
    setBusy(true);
    const result = await send(`${base}/${encodeURIComponent(item.id)}/movements`, "POST", { type, quantity: Number(quantity.trim()), reason, clientRequestId });
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved("The stock movement was recorded.");
  }

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      <p className={styles.muted}>On hand now: {item.onHand}</p>
      <label className={styles.field}>What happened
        <select onChange={(event) => edit(setType)(event.target.value as RecordableMovementType)} value={type}>
          {recordableMovementTypes.map((value) => <option key={value} value={value}>{movementLabels[value]}</option>)}
        </select>
      </label>
      <label className={styles.field}>{quantityLabels[type]}<input autoComplete="off" inputMode={type === "ADJUSTMENT" ? "text" : "numeric"} onChange={(event) => edit(setQuantity)(event.target.value)} required value={quantity} /></label>
      <label className={styles.field}>{type === "ADJUSTMENT" ? "Reason (required)" : "Note (optional)"}<input autoComplete="off" maxLength={300} onChange={(event) => edit(setReason)(event.target.value)} required={type === "ADJUSTMENT"} value={reason} /></label>
      <p className={styles.muted}>Do not put anyone&apos;s personal details in the note.</p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Record stock"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}

function History({ base, item }: { base: string; item: CampStoreItemView }) {
  const [movements, setMovements] = useState<MovementView[] | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    let live = true;
    fetch(`${base}/${encodeURIComponent(item.id)}/movements`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as { movements?: MovementView[]; message?: string };
        if (!live) return;
        if (!response.ok || !body.movements) setError(body.message ?? "The history could not be loaded. Try again.");
        else setMovements(body.movements);
      })
      .catch(() => { if (live) setError("Check your connection and try again."); });
    return () => { live = false; };
  }, [base, item.id]);

  if (error) return <FormMessage message={error} tone="error" />;
  if (movements === null) return <p className={styles.muted} role="status">Loading history…</p>;
  if (movements.length === 0) return <p className={styles.muted}>No stock has been recorded yet. Close this and choose Record stock to start.</p>;
  const slice = paginate(movements, page, HISTORY_PAGE_SIZE);
  return (
    <div className={styles.form}>
      <ul className={styles.history}>
        {slice.items.map((movement) => (
          <li key={movement.id}>
            <strong>{movementLabels[movement.type]}: {movement.quantityDelta > 0 ? "+" : ""}{movement.quantityDelta}</strong>
            <span>On hand after: {movement.balanceAfter}</span>
            {movement.reason && <span translate="no">{movement.reason}</span>}
            <span className={styles.muted}>{dateTimeInZone(movement.createdAt, CONFERENCE_TIME_ZONE)} by <span translate="no">{movement.by}</span></span>
          </li>
        ))}
      </ul>
      <ListPager label="History pages" noun="movements" nounOne="movement" onPage={setPage} slice={slice} />
    </div>
  );
}

function ImportForm({ base, choices, onCancel, onDirty, onSaved }: FormProps & { choices: MerchandiseChoice[] }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (chosen.size === 0) { setError(notSavedMessage("Choose at least one item to add.")); return; }
    setBusy(true);
    const result = await send<{ added: number }>(`${base}/import`, "POST", { variantIds: [...chosen] });
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(`${result.data.added} added. Merchandise was not changed.`);
  }

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      <p className={styles.muted}>Copies the name, size, price, SKU and whether it is taxable. Stock starts at zero, and merchandise orders and inventory are not changed.</p>
      <ul className={styles.choices}>
        {choices.map((choice) => (
          <li key={choice.variantId}>
            <label className={styles.check}>
              <input
                checked={chosen.has(choice.variantId)}
                onChange={(event) => {
                  const next = new Set(chosen);
                  if (event.target.checked) next.add(choice.variantId);
                  else next.delete(choice.variantId);
                  setChosen(next);
                  onDirty(next.size > 0);
                  setError("");
                }}
                type="checkbox"
              />
              <span translate="no">{choice.name}</span> <Money cents={choice.priceCents} />
            </label>
          </li>
        ))}
      </ul>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Add to store"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}
