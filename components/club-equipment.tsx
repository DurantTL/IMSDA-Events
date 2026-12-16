"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { HandHelping, Plus, RotateCcw, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  EQUIPMENT_CONDITIONS,
  EQUIPMENT_LOCATION_MAX,
  EQUIPMENT_NAME_MAX,
  EQUIPMENT_NOTES_MAX,
  EQUIPMENT_QUANTITY_MAX,
  equipmentConditionLabels,
  equipmentPlural,
  normalizeEquipmentText,
  type EquipmentCondition,
} from "@/modules/club-equipment/domain";
import type { ClubEquipmentItemView, ClubEquipmentList, ClubEquipmentOpenLoan } from "@/modules/club-equipment/repository";
import styles from "./club-equipment.module.css";

/**
 * The equipment page (#1699): the club's list of what it owns, lending to a person on the roster with a due date, taking
 * it back with its condition, and the overdue list. No photos are stored. The routes check the role and the feature again
 * and record every change.
 */

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const result = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
}

function parseCount(value: string): number | null {
  return /^\d{1,4}$/.test(value.trim()) && Number(value) >= 1 ? Number(value) : null;
}

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
const lateText = (days: number) => `${equipmentPlural(days, "day")} late`;

function ConditionSelect({ id, label, value, onChange }: { id: string; label: string; value: EquipmentCondition; onChange: (value: EquipmentCondition) => void }) {
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} onChange={(event) => onChange(event.target.value as EquipmentCondition)} value={value}>
        {EQUIPMENT_CONDITIONS.map((condition) => <option key={condition} value={condition}>{equipmentConditionLabels[condition]}</option>)}
      </select>
    </div>
  );
}

type ItemFormProps = {
  idBase: string;
  initial: { name: string; quantity: string; condition: EquipmentCondition; location: string; notes: string };
  submitLabel: string;
  submittingLabel: string;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
  resetOnSave: boolean;
};

/** The add form and the edit form share one set of fields. */
function ItemForm({ idBase, initial, submitLabel, submittingLabel, onSubmit, resetOnSave }: ItemFormProps) {
  const [name, setName] = useState(initial.name);
  const [quantity, setQuantity] = useState(initial.quantity);
  const [condition, setCondition] = useState(initial.condition);
  const [location, setLocation] = useState(initial.location);
  const [notes, setNotes] = useState(initial.notes);
  const [nameError, setNameError] = useState("");
  const [quantityError, setQuantityError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const dirty = resetOnSave ? name.trim() !== "" : name !== initial.name || quantity !== initial.quantity || condition !== initial.condition || location !== initial.location || notes !== initial.notes;
  useUnsavedChangesGuard(dirty, "You have unsaved changes to the equipment list. Leave this page and discard them?");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    setNameError("");
    setQuantityError("");
    if (!normalizeEquipmentText(name)) {
      setNameError("Enter a name.");
      nameInput.current?.focus();
      return;
    }
    const count = parseCount(quantity);
    if (count === null || count > EQUIPMENT_QUANTITY_MAX) {
      setQuantityError(`Enter a whole number from 1 to ${EQUIPMENT_QUANTITY_MAX}.`);
      quantityInput.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ name, quantity: count, condition, location: location || null, notes: notes || null });
      setSaved(savedMessage());
      if (resetOnSave) { setName(""); setQuantity("1"); setCondition("GOOD"); setLocation(""); setNotes(""); }
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      <div className={styles.row}>
        <div className={`${styles.field} ${styles.grow}`}>
          <label htmlFor={`${idBase}-name`}>Item name</label>
          <input id={`${idBase}-name`} {...fieldErrorProps(`${idBase}-name-error`, nameError)} maxLength={EQUIPMENT_NAME_MAX} onChange={(event) => { setName(event.target.value); setNameError(""); }} ref={nameInput} value={name} />
          <FieldError id={`${idBase}-name-error`}>{nameError}</FieldError>
        </div>
        <div className={styles.field}>
          <label htmlFor={`${idBase}-quantity`}>How many</label>
          <input id={`${idBase}-quantity`} {...fieldErrorProps(`${idBase}-quantity-error`, quantityError)} inputMode="numeric" onChange={(event) => { setQuantity(event.target.value); setQuantityError(""); }} ref={quantityInput} value={quantity} />
          <FieldError id={`${idBase}-quantity-error`}>{quantityError}</FieldError>
        </div>
        <ConditionSelect id={`${idBase}-condition`} label="Condition" onChange={setCondition} value={condition} />
      </div>
      <div className={styles.field}>
        <label htmlFor={`${idBase}-location`}>Where it is kept (optional)</label>
        <input id={`${idBase}-location`} maxLength={EQUIPMENT_LOCATION_MAX} onChange={(event) => setLocation(event.target.value)} value={location} />
      </div>
      <div className={styles.field}>
        <label htmlFor={`${idBase}-notes`}>Note (optional)</label>
        <textarea id={`${idBase}-notes`} maxLength={EQUIPMENT_NOTES_MAX} onChange={(event) => setNotes(event.target.value)} value={notes} />
      </div>
      <div><SubmitButton icon={resetOnSave ? <Plus aria-hidden="true" size={16} /> : undefined} label={submitLabel} submitting={busy} submittingLabel={submittingLabel} /></div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
    </form>
  );
}

function ReturnRow({ base, loan, itemName }: { base: string; loan: ClubEquipmentOpenLoan; itemName: string }) {
  const router = useRouter();
  const [condition, setCondition] = useState<EquipmentCondition>("GOOD");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function giveBack() {
    setBusy(true);
    setError("");
    try {
      await request(`${base}/loans/${encodeURIComponent(loan.id)}/return`, { method: "POST", body: JSON.stringify({ condition }) });
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={styles.loan}>
      <span>
        {`${loan.quantity} with ${loan.borrowerName}, due ${dayLabel(loan.dueDate)}`}
        {loan.overdueDays > 0 ? <strong className={styles.late}>{` (${lateText(loan.overdueDays)})`}</strong> : null}
      </span>
      <div className={`${styles.row} ${styles.noPrint}`}>
        <ConditionSelect id={`return-${loan.id}`} label={`Condition it came back in (${loan.borrowerName}, ${itemName})`} onChange={setCondition} value={condition} />
        <button className="secondary-button" disabled={busy} onClick={() => void giveBack()} type="button">
          <RotateCcw aria-hidden="true" size={16} /> Take back<span className="sr-only">{` from ${loan.borrowerName}`}</span>
        </button>
      </div>
      <FormMessage alwaysMounted message={error} tone="error" />
    </li>
  );
}

function LendForm({ base, item, list }: { base: string; item: ClubEquipmentItemView; list: ClubEquipmentList }) {
  const router = useRouter();
  const [person, setPerson] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [dueDate, setDueDate] = useState("");
  const [errors, setErrors] = useState<{ person?: string; quantity?: string; dueDate?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const personInput = useRef<HTMLSelectElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const dueInput = useRef<HTMLInputElement>(null);
  const id = `lend-${item.id}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    const count = parseCount(quantity);
    const next: typeof errors = {};
    if (!person) next.person = "Choose who is borrowing it.";
    if (count === null || count > item.available) next.quantity = item.available > 0 ? `Enter a whole number from 1 to ${item.available}.` : "None are on the shelf right now.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) next.dueDate = "Enter a due date.";
    else if (dueDate < list.today) next.dueDate = "The due date can't be in the past.";
    setErrors(next);
    const first = next.person ? personInput : next.quantity ? quantityInput : next.dueDate ? dueInput : null;
    if (first) { first.current?.focus(); return; }
    setBusy(true);
    try {
      await request(`${base}/${encodeURIComponent(item.id)}/loans`, { method: "POST", body: JSON.stringify({ borrowerMemberId: person, quantity: count, dueDate }) });
      setSaved(savedMessage());
      setPerson("");
      setQuantity("1");
      setDueDate("");
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      <div className={styles.field}>
        <label htmlFor={`${id}-person`}>Lend to</label>
        <select id={`${id}-person`} {...fieldErrorProps(`${id}-person-error`, errors.person)} onChange={(event) => { setPerson(event.target.value); setErrors((current) => ({ ...current, person: undefined })); }} ref={personInput} value={person}>
          <option value="">Choose someone</option>
          {list.people.map((entry) => <option key={entry.id} value={entry.id}>{`${entry.name} (${entry.typeLabel})`}</option>)}
        </select>
        <FieldError id={`${id}-person-error`}>{errors.person}</FieldError>
      </div>
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={`${id}-quantity`}>How many</label>
          <input id={`${id}-quantity`} {...fieldErrorProps(`${id}-quantity-error`, errors.quantity)} inputMode="numeric" onChange={(event) => { setQuantity(event.target.value); setErrors((current) => ({ ...current, quantity: undefined })); }} ref={quantityInput} value={quantity} />
          <FieldError id={`${id}-quantity-error`}>{errors.quantity}</FieldError>
        </div>
        <div className={styles.field}>
          <label htmlFor={`${id}-due`}>Due back</label>
          <input id={`${id}-due`} {...fieldErrorProps(`${id}-due-error`, errors.dueDate)} min={list.today} onChange={(event) => { setDueDate(event.target.value); setErrors((current) => ({ ...current, dueDate: undefined })); }} ref={dueInput} type="date" value={dueDate} />
          <FieldError id={`${id}-due-error`}>{errors.dueDate}</FieldError>
        </div>
      </div>
      <div><SubmitButton icon={<HandHelping aria-hidden="true" size={16} />} label="Lend" submitting={busy} submittingLabel="Lending…" /></div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
    </form>
  );
}

function ItemCard({ base, item, list }: { base: string; item: ClubEquipmentItemView; list: ClubEquipmentList }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const idBase = `equipment-${item.id}`;
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await request(`${base}/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      setConfirming(false);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be deleted."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={styles.card}>
      <h4 className={styles.cardTitle} id={`${idBase}-heading`}>{item.name}</h4>
      <dl className={styles.facts}>
        <div><dt>On the shelf</dt><dd>{`${item.available} of ${item.quantity}`}</dd></div>
        <div><dt>Condition</dt><dd>{equipmentConditionLabels[item.condition]}</dd></div>
        {item.location ? <div><dt>Kept at</dt><dd>{item.location}</dd></div> : null}
        {item.notes ? <div><dt>Note</dt><dd>{item.notes}</dd></div> : null}
      </dl>
      {item.openLoans.length > 0 ? (
        <ul aria-label={`Out on loan: ${item.name}`} className={styles.loans}>
          {item.openLoans.map((loan) => <ReturnRow base={`${base}`} itemName={item.name} key={loan.id} loan={loan} />)}
        </ul>
      ) : <p className={styles.meta}>None out on loan.</p>}
      {item.available > 0 && (
        <details className={`${styles.details} ${styles.noPrint}`}>
          <summary>{`Lend ${item.name}`}</summary>
          <LendForm base={base} item={item} list={list} />
        </details>
      )}
      <details className={`${styles.details} ${styles.noPrint}`}>
        <summary>{`Change ${item.name}`}</summary>
        <ItemForm
          idBase={`${idBase}-edit`}
          initial={{ name: item.name, quantity: String(item.quantity), condition: item.condition, location: item.location ?? "", notes: item.notes ?? "" }}
          onSubmit={async (body) => { await request(`${base}/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify(body) }); router.refresh(); }}
          resetOnSave={false}
          submitLabel="Save item"
          submittingLabel="Saving…"
        />
      </details>
      <div className={`${styles.actions} ${styles.noPrint}`}>
        <button className="secondary-button" disabled={busy} onClick={() => { setError(""); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${item.name}`}</span>
        </button>
      </div>
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete item"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Delete ${item.name}?`}
      >
        <p>This deletes the item and its lending history. You can&apos;t delete it while any are out on loan. The change is recorded.</p>
      </ConfirmDialog>
    </li>
  );
}

export function ClubEquipment({ organizationId, list }: { organizationId: string; list: ClubEquipmentList }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/equipment`;
  return (
    <>
      <section aria-labelledby="equipment-overdue-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="equipment-overdue-heading">{`Overdue (${list.overdue.length})`}</h3>
        {list.overdue.length === 0 ? <p className={styles.meta}>Nothing is overdue.</p> : (
          <ul className={styles.loans}>
            {list.overdue.map((entry) => (
              <li className={styles.loan} key={entry.loanId}>
                <span>
                  {`${entry.quantity} ${entry.itemName} with ${entry.borrowerName}, due ${dayLabel(entry.dueDate)} `}
                  <strong className={styles.late}>{`(${lateText(entry.overdueDays)})`}</strong>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="equipment-add-heading" className={`${styles.section} ${styles.noPrint}`}>
        <h3 className={styles.sectionTitle} id="equipment-add-heading">Add an item</h3>
        <ItemForm
          idBase="equipment-new"
          initial={{ name: "", quantity: "1", condition: "GOOD", location: "", notes: "" }}
          onSubmit={async (body) => { await request(base, { method: "POST", body: JSON.stringify(body) }); router.refresh(); }}
          resetOnSave
          submitLabel="Add item"
          submittingLabel="Adding…"
        />
      </section>
      <section aria-labelledby="equipment-items-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="equipment-items-heading">{`Equipment (${list.items.length})`}</h3>
        {list.items.length === 0
          ? <p className="inline-notice">No equipment listed yet. Add your first item above.</p>
          : <ul className={styles.list}>{list.items.map((item) => <ItemCard base={base} item={item} key={item.id} list={list} />)}</ul>}
      </section>
    </>
  );
}
