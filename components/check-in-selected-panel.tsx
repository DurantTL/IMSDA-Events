"use client";

import { AlertTriangle, CheckCircle2, RefreshCw, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { BackgroundCheckBadge } from "@/components/background-check-flags";
import { CheckInGroups } from "@/components/check-in-groups";
import { CheckInPaymentDue } from "@/components/check-in-payment-due";
import { NameLabelLink } from "@/components/name-label-link";
import { SterlingCheckInOverride } from "@/components/sterling-check-in-override";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { formatPersonName } from "@/lib/person-name";
import type { CheckInArrival } from "@/modules/checkin/arrival-view";
import styles from "@/components/check-in-workspace.module.css";

/** The id of a roster row's Details button, so focus can go back to it when the panel closes (#1577). */
export function selectPersonButtonId(attendeeId: string) {
  return `check-in-select-${attendeeId}`;
}

export type SelectedPanelOverrideResult = { status: "CONFIRMED" | "QUEUED" | "CONFLICT"; message: string };

export type SelectedPanelProps = {
  arrival: CheckInArrival;
  /** Held from check-in until staff override (#874). */
  held: boolean;
  /** The saved-on-this-device state for this person, if any. */
  savedState?: "QUEUED" | "CONFLICT";
  /** The saved check-in was refused because the arrival was undone after it: the button checks them in again. */
  savedUndoneSince?: boolean;
  /** First try (0 attempts) reads "Confirming…", later tries "Retrying…". */
  savedAttempts?: number;
  processing: boolean;
  undoPending: boolean;
  online: boolean;
  canCheckIn: boolean;
  /** The same disabled rule the roster row uses for its action button. */
  actionDisabled: boolean;
  /** The same disabled rule the roster row uses for the override. */
  overrideDisabled: boolean;
  locationName?: string;
  /** The checked-in time, already formatted by the workspace (the one place the desk formats it). */
  checkedInTime?: string;
  sameRegistrationCount: number;
  eventId: string;
  headingId: string;
  /** Move focus to the heading (the wide layout; the phone sheet places focus itself). */
  focusHeading: boolean;
  /** The workspace's own check-in / undo / retry handler for this person (the row's handler). */
  onToggle: () => void;
  /** The workspace's own override handler for this person (the row's handler). */
  onOverride: (reason: string) => Promise<SelectedPanelOverrideResult>;
  onNextPerson: () => void;
};

/** What the person's panel says about the arrival, from the data the desk already holds. */
export function CheckInSelectedPanel({
  arrival,
  held,
  savedState,
  savedUndoneSince,
  savedAttempts = 0,
  processing,
  undoPending,
  online,
  canCheckIn,
  actionDisabled,
  overrideDisabled,
  locationName,
  checkedInTime = "",
  sameRegistrationCount,
  eventId,
  headingId,
  focusHeading,
  onToggle,
  onOverride,
  onNextPerson,
}: SelectedPanelProps) {
  const name = formatPersonName(arrival);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) headingRef.current?.focus({ preventScroll: true });
  }, [focusHeading, arrival.id]);

  const busyLabel = savedAttempts === 0 ? "Confirming…" : "Retrying…";
  const readyLine = arrival.checkedIn
    ? `Checked in${checkedInTime ? ` at ${checkedInTime}` : ""}.`
    : savedUndoneSince
      ? "Not checked in: their arrival was undone after this was saved."
      : savedState === "CONFLICT"
      ? "Needs review: the saved check-in was not accepted."
      : savedState
        ? "Saved on this device, not confirmed yet."
        : "Not checked in yet.";

  let action;
  if (!arrival.checkedIn && held) {
    action = (
      <SterlingCheckInOverride
        canOverride={canCheckIn}
        disabled={overrideDisabled}
        onOverride={onOverride}
        personLabel={name}
      />
    );
  } else if (arrival.checkedIn) {
    action = (
      <button
        className={`undo-button ${styles.panelPrimary}`}
        disabled={actionDisabled}
        onClick={onToggle}
        title={!online ? "Reconnect before undoing a confirmed check-in." : undefined}
        type="button"
      >
        <RotateCcw aria-hidden="true" size={17} />
        {undoPending ? "Saving…" : online ? `Undo check-in for ${name}` : "Reconnect to undo"}
      </button>
    );
  } else {
    action = (
      <button className={`primary-button ${styles.panelPrimary}`} disabled={actionDisabled} onClick={onToggle} type="button">
        {savedState === "CONFLICT"
          ? <AlertTriangle aria-hidden="true" size={17} />
          : savedState
            ? <RefreshCw aria-hidden="true" size={17} />
            : <CheckCircle2 aria-hidden="true" size={17} />}
        {processing
          ? busyLabel
          : savedUndoneSince
            ? `Check in again for ${name}`
          : savedState === "CONFLICT"
            ? `Retry check-in for ${name}`
            : savedState
              ? `Retry saved check-in for ${name}`
              : `Confirm check-in for ${name}`}
      </button>
    );
  }

  return (
    <div className={styles.panelBody}>
      <p className="eyebrow">Selected person</p>
      <h2 className={styles.panelName} id={headingId} ref={headingRef} tabIndex={-1} translate="no">{name}</h2>
      <dl className={styles.panelFacts}>
        <div><dt>Type</dt><dd>{arrival.attendeeType.toLowerCase()}</dd></div>
        <div><dt>Confirmation code</dt><dd translate="no">{arrival.confirmationCode}</dd></div>
        {locationName && <div><dt>Desk location</dt><dd>{locationName}</dd></div>}
        <div>
          <dt>Same registration</dt>
          <dd>{sameRegistrationCount} {sameRegistrationCount === 1 ? "person" : "people"}</dd>
        </div>
        {arrival.groups && <div><dt>Groups</dt><dd><CheckInGroups groups={arrival.groups} /></dd></div>}
      </dl>
      <section aria-label="Ready to check in?" className={styles.panelReady}>
        <h3>Ready to check in?</h3>
        {!arrival.checkedIn && held && <BackgroundCheckBadge />}
        <CheckInPaymentDue
          balanceCents={arrival.balanceCents}
          confirmationCode={arrival.confirmationCode}
          partySize={arrival.partySize}
        />
        <p className={styles.panelState}>{readyLine}</p>
        {action}
        {arrival.checkedIn && (
          <Link
            className={styles.panelLink}
            href={`/check-in/assets?event=${encodeURIComponent(eventId)}&attendee=${encodeURIComponent(arrival.id)}`}
          >
            Issue keys and items
          </Link>
        )}
        <NameLabelLink attendeeId={arrival.id} eventId={eventId} name={name} />
      </section>
      <button className={`secondary-button ${styles.panelNext}`} onClick={onNextPerson} type="button">Next person</button>
      <p className={styles.panelNote}>A scanned form, roster, session or meal code never checks anyone in.</p>
    </div>
  );
}

/** The phone layout: the same panel as a bottom sheet over the list. Escape, the backdrop and the X close it. */
export function CheckInSelectedSheet({
  children,
  headingId,
  onClose,
  returnFocus,
}: {
  children?: React.ReactNode;
  headingId: string;
  onClose: () => void;
  returnFocus: () => HTMLElement | null | undefined;
}) {
  const dialogRef = useAccessibleDialog<HTMLElement>(true, onClose, {
    initialFocus: () => document.getElementById(headingId),
    returnFocus,
  });
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      role="presentation"
    >
      <section aria-labelledby={headingId} aria-modal="true" className={`modal-card ${styles.sheet}`} ref={dialogRef} role="dialog" tabIndex={-1}>
        <button aria-label="Close details" className={`icon-button modal-close-button ${styles.sheetClose}`} onClick={onClose} type="button">
          <X aria-hidden="true" size={18} />
        </button>
        {children}
      </section>
    </div>
  );
}
