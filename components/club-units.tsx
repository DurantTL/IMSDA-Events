"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Plus, Printer, Trash2, UserMinus, UserPlus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { UNIT_NAME_MAX, UNIT_ROLES, UNIT_SIZE_HINT, UNITS_PER_CLUB_MAX, normalizeUnitName, unitRoleLabels, unitSizeHint, type UnitRole } from "@/modules/club-units/domain";
import type { ClubUnitList, ClubUnitPerson, ClubUnitView } from "@/modules/club-units/repository";
import styles from "./club-units.module.css";

/**
 * The units page (#1690): add, rename and delete units, choose a counselor, captain and scribe from the roster, and place
 * members. The three roles are labels only; no one gets a login. The routes check the role and the feature again and record
 * every change. Deleting a unit never deletes anyone: its members become unplaced.
 */

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const result = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
}

const roleColumn = { counselor: "counselorMemberId", captain: "captainMemberId", scribe: "scribeMemberId" } as const;

function AddUnitForm({ organizationId, atLimit }: { organizationId: string; atLimit: boolean }) {
  const messageRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [nameError, setNameError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  useUnsavedChangesGuard(name.trim() !== "", "You typed a unit name but have not added it. Leave this page and discard it?");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    setNameError("");
    if (!normalizeUnitName(name)) {
      setNameError("Enter a unit name.");
      nameInput.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/units`, { method: "POST", body: JSON.stringify({ name }) });
      setName("");
      setSaved(savedMessage());
      router.refresh();
      // The button was disabled while saving, so focus fell to the page: put it on the confirmation.
      window.setTimeout(() => messageRef.current?.focus(), 50);
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }
  if (atLimit) return <p className="inline-notice">{`A club can have at most ${UNITS_PER_CLUB_MAX} units. Delete one to add another.`}</p>;
  return (
    <form className={`${styles.form} ${styles.noPrint}`} noValidate onSubmit={(event) => void submit(event)}>
      <div className={styles.row}>
        <div className={`${styles.field} ${styles.grow}`}>
          <label htmlFor="unit-new-name">New unit name</label>
          <input id="unit-new-name" {...fieldErrorProps("unit-new-name-error", nameError)} maxLength={UNIT_NAME_MAX} onChange={(event) => { setName(event.target.value); setNameError(""); }} ref={nameInput} value={name} />
          <FieldError id="unit-new-name-error">{nameError}</FieldError>
        </div>
        <SubmitButton icon={<Plus aria-hidden="true" size={16} />} label="Add unit" submitting={busy} submittingLabel="Adding…" />
      </div>
      <div ref={messageRef} tabIndex={-1}>
        <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
      </div>
    </form>
  );
}

function PersonSelect({ id, label, people, value, onChange }: { id: string; label: string; people: ClubUnitPerson[]; value: string; onChange: (value: string) => void }) {
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <select id={id} onChange={(event) => onChange(event.target.value)} value={value}>
        <option value="">Not set</option>
        {people.map((person) => <option key={person.id} value={person.id}>{`${person.name} (${person.typeLabel})`}</option>)}
      </select>
    </div>
  );
}

function UnitCard({ organizationId, unit, people, unplaced, onDeleted }: { organizationId: string; unit: ClubUnitView; people: ClubUnitPerson[]; unplaced: ClubUnitPerson[]; onDeleted: (name: string) => void }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/units`;
  const [name, setName] = useState(unit.name);
  const [roles, setRoles] = useState<Record<UnitRole, string>>({ counselor: unit.counselor?.id ?? "", captain: unit.captain?.id ?? "", scribe: unit.scribe?.id ?? "" });
  const [toPlace, setToPlace] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [nameError, setNameError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  // A refresh hands this card fresh unit data without remounting it (so messages and focus stay): take the saved name and roles as the form's values again.
  const savedSignature = `${unit.name}|${UNIT_ROLES.map((role) => unit[role]?.id ?? "").join("|")}`;
  const [signatureFrom, setSignatureFrom] = useState(savedSignature);
  if (signatureFrom !== savedSignature) {
    setSignatureFrom(savedSignature);
    setName(unit.name);
    setRoles({ counselor: unit.counselor?.id ?? "", captain: unit.captain?.id ?? "", scribe: unit.scribe?.id ?? "" });
  }
  const hint = unitSizeHint(unit.members.length);
  const dirty = name !== unit.name || UNIT_ROLES.some((role) => roles[role] !== (unit[role]?.id ?? ""));
  useUnsavedChangesGuard(dirty, `You have unsaved changes to ${unit.name}. Leave this page and discard them?`);

  /** Puts focus on a heading that stays on the page, after the control that had it has gone. */
  function focusLater(id: string) {
    window.setTimeout(() => document.getElementById(id)?.focus(), 50);
  }

  async function run(work: () => Promise<void>, done: string, focusId?: string) {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      await work();
      setSaved(done);
      router.refresh();
      if (focusId) focusLater(focusId);
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  function saveDetails(event: FormEvent) {
    event.preventDefault();
    setNameError("");
    if (!normalizeUnitName(name)) {
      setNameError("Enter a unit name.");
      nameInput.current?.focus();
      return;
    }
    const body: Record<string, string | null> = { name };
    for (const role of UNIT_ROLES) body[roleColumn[role]] = roles[role] || null;
    void run(() => request(`${base}/${encodeURIComponent(unit.id)}`, { method: "PATCH", body: JSON.stringify(body) }), savedMessage());
  }

  const idBase = `unit-${unit.id}`;
  const placeIn = (memberId: string, unitId: string | null, done: string) =>
    run(() => request(`${base}/assign`, { method: "PUT", body: JSON.stringify({ memberId, unitId }) }), done, `${idBase}-heading`);

  return (
    <li className={styles.card}>
      <h4 className={styles.cardTitle} id={`${idBase}-heading`} tabIndex={-1}>{unit.name}</h4>
      <p className={`${styles.hint} ${hint.level === "small" || hint.level === "large" ? styles.hintWarn : ""}`}>{hint.text}</p>
      <dl className={styles.roles}>
        {UNIT_ROLES.map((role) => (
          <div key={role}>
            <dt>{unitRoleLabels[role]}</dt>
            <dd>{unit[role]?.name ?? "Not set"}</dd>
          </div>
        ))}
      </dl>
      {unit.members.length > 0 ? (
        <ul aria-label={`Members of ${unit.name}`} className={styles.members}>
          {unit.members.map((member) => (
            <li className={styles.member} key={member.id}>
              <span className={styles.memberName}>{member.name}</span>
              <button className={`secondary-button ${styles.noPrint}`} disabled={busy} onClick={() => void placeIn(member.id, null, "Taken out of the unit.")} type="button">
                <UserMinus aria-hidden="true" size={16} /> Take out<span className="sr-only">{` ${member.name}`}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {unplaced.length > 0 && (
        <div className={`${styles.row} ${styles.noPrint}`}>
          <div className={`${styles.field} ${styles.grow}`}>
            <label htmlFor={`${idBase}-place`}>{`Add a member to ${unit.name}`}</label>
            <select id={`${idBase}-place`} onChange={(event) => setToPlace(event.target.value)} value={toPlace}>
              <option value="">Choose someone</option>
              {unplaced.map((person) => <option key={person.id} value={person.id}>{`${person.name} (${person.typeLabel})`}</option>)}
            </select>
          </div>
          <button className="secondary-button" disabled={busy || !toPlace} onClick={() => { const id = toPlace; setToPlace(""); void placeIn(id, unit.id, "Placed in the unit."); }} type="button">
            <UserPlus aria-hidden="true" size={16} /> Add<span className="sr-only">{` to ${unit.name}`}</span>
          </button>
        </div>
      )}
      <details className={`${styles.details} ${styles.noPrint}`}>
        <summary>{`Rename or change roles for ${unit.name}`}</summary>
        <form className={styles.form} noValidate onSubmit={saveDetails}>
          <div className={styles.field}>
            <label htmlFor={`${idBase}-name`}>Unit name</label>
            <input id={`${idBase}-name`} {...fieldErrorProps(`${idBase}-name-error`, nameError)} maxLength={UNIT_NAME_MAX} onChange={(event) => { setName(event.target.value); setNameError(""); }} ref={nameInput} value={name} />
            <FieldError id={`${idBase}-name-error`}>{nameError}</FieldError>
          </div>
          {UNIT_ROLES.map((role) => (
            <PersonSelect id={`${idBase}-${role}`} key={role} label={unitRoleLabels[role]} onChange={(value) => setRoles((current) => ({ ...current, [role]: value }))} people={people} value={roles[role]} />
          ))}
          <p className={styles.meta}>These are labels. Nobody gets a login or any new access from being a counselor, captain or scribe.</p>
          <div><SubmitButton label="Save unit" submitting={busy} submittingLabel="Saving…" /></div>
        </form>
      </details>
      <div className={`${styles.actions} ${styles.noPrint}`}>
        <button className="secondary-button" disabled={busy} onClick={() => { setError(""); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${unit.name}`}</span>
        </button>
      </div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete unit"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void run(async () => { await request(`${base}/${encodeURIComponent(unit.id)}`, { method: "DELETE" }); setConfirming(false); onDeleted(unit.name); }, "Deleted.", "units-unplaced-heading")}
        open={confirming}
        title={`Delete ${unit.name}?`}
      >
        <p>{`This deletes the unit. Its ${unit.members.length === 1 ? "1 member is" : `${unit.members.length} members are`} not deleted: they stay on your roster and become unplaced. The change is recorded.`}</p>
        {unit.scoreCount > 0 && <p>{`It also deletes the ${unit.scoreCount === 1 ? "1 score" : `${unit.scoreCount} scores`} this unit has earned at meetings, and the unit rankings change to match.`}</p>}
      </ConfirmDialog>
    </li>
  );
}

export function ClubUnits({ organizationId, list }: { organizationId: string; list: ClubUnitList }) {
  const [deleted, setDeleted] = useState("");
  return (
    <>
      <AddUnitForm atLimit={list.units.length >= UNITS_PER_CLUB_MAX} organizationId={organizationId} />
      {list.units.length === 0 ? (
        <p className="inline-notice">{`No units yet. Add one above, then place your members in it. NAD suggests about ${UNIT_SIZE_HINT.min} to ${UNIT_SIZE_HINT.max} members per unit.`}</p>
      ) : (
        <>
          <p className={styles.noPrint}>
            <button className="secondary-button" onClick={() => window.print()} type="button"><Printer aria-hidden="true" size={16} /> Print units</button>
          </p>
          <ul className={styles.list}>
            {list.units.map((unit) => <UnitCard key={unit.id} organizationId={organizationId} people={list.people} unit={unit} unplaced={list.unplaced} onDeleted={(name) => setDeleted(`Deleted ${name}.`)} />)}
          </ul>
        </>
      )}
      <section aria-labelledby="units-unplaced-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="units-unplaced-heading" tabIndex={-1}>{`Not in a unit (${list.unplaced.length})`}</h3>
        {/* Stays mounted when a deleted unit's card goes, so the confirmation is announced. */}
        <FormMessage alwaysMounted message={deleted} tone="success" />
        {list.unplaced.length === 0
          ? <p className={styles.meta}>Everyone on this year&apos;s roster is in a unit.</p>
          : <ul className={styles.members}>{list.unplaced.map((person) => <li className={styles.member} key={person.id}><span className={styles.memberName}>{`${person.name} (${person.typeLabel})`}</span></li>)}</ul>}
      </section>
    </>
  );
}
