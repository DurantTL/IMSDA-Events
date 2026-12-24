"use client";

import type { ReactNode } from "react";
import { EventSetupHelp } from "@/components/event-setup-help";
import { StaffPageHeader } from "@/components/staff-page-header";
import { SortOrderNote } from "@/components/list-sort";
import { sortOrderText } from "@/lib/list-sort";
import {
  AlertTriangle,
  CheckCircle2,
  ContactRound,
  KeyRound,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UsersRound,
  Wifi,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { formatPersonName } from "@/lib/person-name";
import { formatCents } from "@/modules/payments/format-cents";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { CheckInPaymentDue } from "@/components/check-in-payment-due";
import { BackgroundCheckBadge } from "@/components/background-check-flags";
import { SterlingCheckInOverride } from "@/components/sterling-check-in-override";
import { CheckInScanner } from "@/components/check-in-scanner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  CheckInSelectedPanel,
  CheckInSelectedSheet,
  selectPersonButtonId,
} from "@/components/check-in-selected-panel";
import { ListPager } from "@/components/list-pager";
import { paginate } from "@/lib/pagination";
import {
  ClubCheckInPanel,
  type ClubCheckInProgress,
} from "@/components/club-check-in-panel";
import { useOfflineCheckInQueue } from "@/components/use-offline-check-in-queue";
import {
  checkInSequentially,
  sequentialCheckInSummary,
  type SequentialCheckInStatus,
} from "@/modules/checkin/bulk-check-in";
import { arrivalMatchesSearch, mergeSterlingHeldIds, offlineCheckInErrorMessage } from "@/modules/checkin/domain";
import type { CheckInArrival } from "@/modules/checkin/arrival-view";
import {
  applyLiveBalanceChanges,
  applyLiveCheckInChanges,
  nextLiveSince,
  nextLivePollDelay,
  parseLiveCheckInChanges,
} from "@/modules/checkin/live-changes";
import type { ClubCheckInInfo } from "@/modules/club-registrations/repository";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import styles from "@/components/check-in-workspace.module.css";

/** Arrivals rendered per page; search always runs across the whole roster (#702). */
export const ARRIVALS_PAGE_SIZE = 50;

/** The tally label for people not yet checked in; matches the row status text. */
export const AWAITING_ARRIVAL_LABEL = "Awaiting arrival";

type Arrival = CheckInArrival;

/** From this width the selected person's panel sits beside the list; below it opens as a sheet (#1577). */
const PANEL_BESIDE_QUERY = "(min-width: 1024px)";
function subscribePanelBeside(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const list = window.matchMedia(PANEL_BESIDE_QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}
function panelBesideSnapshot() {
  return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(PANEL_BESIDE_QUERY).matches;
}

export function CheckInWorkspace({
  eventName,
  eventId,
  initialArrivals,
  canCheckIn,
  backgroundFlaggedAttendeeIds = [],
  clubs = [],
  locationName,
  loadedAt,
  locationSlot,
}: {
  eventName: string;
  eventId: string;
  /** Server-projected arrivals (#757): only what this screen renders, never form answers. Balances are already 0 for events billed to an organization. */
  initialArrivals: CheckInArrival[];
  canCheckIn: boolean;
  /** Adults at a youth or children's event without a current check (#388). Held from check-in until staff override (#874). */
  backgroundFlaggedAttendeeIds?: string[];
  /** Active club registrations for this event (#412): who to check in as a group, and what their church owes. */
  clubs?: ClubCheckInInfo[];
  /** The location the desk is filtered to (#413), named in the roster heading so staff can see the list is filtered. */
  locationName?: string;
  /** The server's clock when this page was rendered (#825): where the live list starts asking for other devices' changes. */
  loadedAt?: string;
  /** The desk location select, drawn by the page; it sits at the start of the status bar (#1577). */
  locationSlot?: ReactNode;
}) {
  const [arrivals, setArrivals] = useState<Arrival[]>(initialArrivals);
  // Built from the live arrivals, so a payment taken at a check-in station or on the Money tab updates the owing count
  // and every badge without a reload (#1577).
  const paymentDueByConfirmationCode = useMemo(() => Object.fromEntries(
    arrivals
      .filter((arrival) => arrival.balanceCents > 0)
      .map((arrival) => [arrival.confirmationCode, {
        balanceCents: arrival.balanceCents,
        partySize: arrival.partySize,
      }]),
  ), [arrivals]);
  const owingCount = Object.keys(paymentDueByConfirmationCode).length;
  const search = useClientSearch();
  const query = search.term;
  const [rosterPage, setRosterPageState] = useState(1);
  const rosterHeadingRef = useRef<HTMLHeadingElement>(null);
  const setRosterPage = useCallback((page: number) => {
    setRosterPageState(page);
    rosterHeadingRef.current?.scrollIntoView?.({ block: "start" });
  }, []);
  // A new search shows the first page, once the list has changed (not on every keystroke).
  const [queryPageSeen, setQueryPageSeen] = useState(query);
  if (queryPageSeen !== query) {
    setQueryPageSeen(query);
    setRosterPageState(1);
  }
  const [undoPendingId, setUndoPendingId] = useState<string | null>(null);
  // The person whose details panel is open (#1577). It follows the live list: arrivals is read at render.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const panelBeside = useSyncExternalStore(subscribePanelBeside, panelBesideSnapshot, () => false);
  const searchFieldRef = useRef<HTMLLabelElement>(null);
  const focusSearchOnCloseRef = useRef(false);
  const panelHeadingId = useId();
  const [message, setMessage] = useState("");
  // Review before discarding saved offline data (#471): both are local,
  // device-only discards, so there's nothing to await and no busy guard
  // needed — the dialog still confirms in-page rather than via
  // `window.confirm()`, which iOS Safari can silently fail to show.
  const [discardTarget, setDiscardTarget] = useState<{ idempotencyKey: string; attendeeId: string; attendeeLabel: string } | null>(null);
  const [confirmingDiscardUnreadable, setConfirmingDiscardUnreadable] = useState(false);
  // This device's latest result per attendee from a club run, so a row that
  // failed reads "Needs review" even when nothing was saved to the queue.
  const [bulkResultById, setBulkResultById] = useState<
    Record<string, SequentialCheckInStatus>
  >({});

  // Q1 (#412) reviewer leftover: bulkResultById only ever grew, so a club
  // run's CONFLICT could keep marking someone "Needs review" long after it
  // was resolved another way. Clear an attendee's entry wherever their
  // outcome is superseded: a confirmed check-in (here), a successful undo,
  // and a discarded saved retry.
  const clearBulkResult = useCallback((attendeeId: string) => {
    setBulkResultById((current) => {
      if (!(attendeeId in current)) return current;
      const next = { ...current };
      delete next[attendeeId];
      return next;
    });
  }, []);

  // Live list (#825): other desk devices' check-ins and undos arrive as a
  // few bytes every few seconds. The ref holds attendees this device just
  // acted on, so a poll that was already in flight cannot overwrite them.
  const localActionsRef = useRef(new Set<string>());
  const [liveStale, setLiveStale] = useState(false);
  const [signedOutByIdle, setSignedOutByIdle] = useState(false);
  useEffect(() => {
    if (!loadedAt) return;
    let cancelled = false;
    // One poll at a time, one timer at a time: coming back to the tab while a
    // poll is in flight must not start a second loop.
    let inFlight = false;
    let timer: number | undefined;
    let failures = 0;
    let since = nextLiveSince(loadedAt);
    const schedule = (milliseconds: number) => {
      window.clearTimeout(timer);
      if (!cancelled) timer = window.setTimeout(poll, milliseconds);
    };
    async function poll() {
      if (cancelled || inFlight) return;
      if (document.visibilityState === "hidden" || !navigator.onLine || !since) {
        schedule(nextLivePollDelay(failures));
        return;
      }
      inFlight = true;
      const touchedBefore = new Set(localActionsRef.current);
      try {
        const response = await fetch(
          `/api/events/${encodeURIComponent(eventId)}/check-ins?since=${encodeURIComponent(since)}`,
          {
            cache: "no-store",
            signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
              ? AbortSignal.timeout(10_000)
              : undefined,
          },
        );
        if (response.status === 401) {
          // The poll does not count as activity (it never extends the session),
          // so an unattended tablet reaches the idle timeout like any other page.
          cancelled = true;
          setSignedOutByIdle(true);
          return;
        }
        const live = response.ok ? parseLiveCheckInChanges(await response.json()) : null;
        if (!live) throw new Error("live list unavailable");
        if (cancelled) return;
        if (live.truncated) {
          // More changed than one answer carries: reload the roster once, rather than show a partial list.
          let recent = false;
          try {
            const last = Number(window.sessionStorage.getItem("imsda-check-in-live-reload") ?? 0);
            recent = Date.now() - last < 60_000;
            if (!recent) window.sessionStorage.setItem("imsda-check-in-live-reload", String(Date.now()));
          } catch { /* storage may be unavailable; reload anyway */ }
          if (!recent) {
            cancelled = true;
            window.location.reload();
            return;
          }
        }
        const skip = new Set([...touchedBefore, ...localActionsRef.current]);
        setArrivals((current) => applyLiveBalanceChanges(
          applyLiveCheckInChanges(current, live.changes, skip),
          live.balances,
        ) as Arrival[]);
        since = nextLiveSince(live.now);
        failures = 0;
        setLiveStale(false);
      } catch {
        failures = Math.min(failures + 1, 4);
        // One missed poll is normal on cellular; say so only when it persists.
        if (failures >= 3) setLiveStale(true);
      } finally {
        inFlight = false;
      }
      schedule(nextLivePollDelay(failures));
    }
    schedule(nextLivePollDelay(0));
    const wake = () => {
      if (document.visibilityState === "visible" && !inFlight) schedule(250);
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [eventId, loadedAt]);

  const applyConfirmedCheckIn = useCallback((
    attendeeId: string,
    checkedInAt: string,
  ) => {
    setArrivals((current) => current.map((item) => (
      item.id === attendeeId
        ? { ...item, checkedIn: true, checkedInAt }
        : item
    )));
    clearBulkResult(attendeeId);
    setMessage("A check-in saved on this device was confirmed by the server.");
    localActionsRef.current.add(attendeeId);
    window.setTimeout(() => localActionsRef.current.delete(attendeeId), 8_000);
  }, [clearBulkResult]);

  const {
    queue,
    connectionState,
    ready,
    storageError,
    unreadableItemCount,
    processingKeys,
    requestCheckIn,
    checkInAgain,
    requestSterlingOverrideCheckIn,
    heldAttendeeIds,
    syncNotice,
    dismissSyncNotice,
    retryQueueItem,
    retryAll,
    discardQueueItem,
    discardUnreadableItems,
  } = useOfflineCheckInQueue({
    eventId,
    onConfirmed: applyConfirmedCheckIn,
  });

  // Held at page load, plus anyone the server held since (#874), so Override shows without a reload.
  const sterlingHeldIds = useMemo(
    () => mergeSterlingHeldIds(backgroundFlaggedAttendeeIds, heldAttendeeIds),
    [backgroundFlaggedAttendeeIds, heldAttendeeIds],
  );

  const clubByConfirmationCode = useMemo(() => new Map(
    clubs.map((club) => [club.confirmationCode, club]),
  ), [clubs]);
  const visible = useMemo(() => arrivals.filter((arrival) => arrivalMatchesSearch(
    arrival,
    query,
    clubByConfirmationCode.get(arrival.confirmationCode)?.organizationName,
  )), [arrivals, query, clubByConfirmationCode]);
  // The saved-on-this-device list, oldest first: the order the check-ins were taken.
  const orderedQueue = useMemo(
    () => [...queue].sort((left, right) => new Date(left.queuedAt).getTime() - new Date(right.queuedAt).getTime()),
    [queue],
  );
  const rosterSlice = useMemo(
    () => paginate(visible, rosterPage, ARRIVALS_PAGE_SIZE),
    [visible, rosterPage],
  );
  const queueByAttendee = useMemo(() => new Map(
    queue.map((item) => [item.attendeeId, item]),
  ), [queue]);
  const processingKeySet = useMemo(
    () => new Set(processingKeys),
    [processingKeys],
  );
  const selectedArrival = selectedId ? arrivals.find((arrival) => arrival.id === selectedId) ?? null : null;
  // A selected person who is no longer in the list is cleared.
  if (selectedId && !selectedArrival) setSelectedId(null);
  const checkedIn = arrivals.filter((arrival) => arrival.checkedIn).length;
  const queued = queue.filter((item) => item.state === "QUEUED").length;
  const conflicts = queue.length - queued;
  const online = connectionState === "ONLINE";

  // Q1 (#412): search by club name or confirmation code opens the same club
  // view as scanning the club's code. Only clubs the query actually matches,
  // so an empty search stays uncluttered.
  const matchedClubs = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return [];
    return clubs.filter((club) => (
      club.organizationName.toLowerCase().includes(trimmed)
      || club.confirmationCode.toLowerCase().includes(trimmed)
    ));
  }, [clubs, query]);
  const [bulkBusyCode, setBulkBusyCode] = useState<string | null>(null);
  const [bulkProgress, setBulkProgress] = useState<ClubCheckInProgress | null>(null);

  async function checkInMany(confirmationCode: string, clubLabel: string, attendeeIds: string[]) {
    if (!canCheckIn || attendeeIds.length === 0 || bulkBusyCode) return;
    setBulkBusyCode(confirmationCode);
    setBulkProgress({ current: 0, total: attendeeIds.length });
    setMessage("");
    try {
      const outcome = await checkInSequentially(
        attendeeIds,
        requestCheckIn,
        ({ current, total }) => setBulkProgress({ current, total }),
      );
      setBulkResultById((current) => ({
        ...current,
        ...Object.fromEntries(Object.entries(outcome.perAttendee).map(
          ([attendeeId, result]) => [attendeeId, result.status],
        )),
      }));
      setMessage(`${clubLabel}: ${sequentialCheckInSummary(attendeeIds, outcome, attendeeLabel)}`);
    } finally {
      setBulkBusyCode(null);
      setBulkProgress(null);
    }
  }

  async function toggleCheckIn(arrival: Arrival) {
    if (!canCheckIn) return;
    setMessage("");

    if (!arrival.checkedIn) {
      const result = queueByAttendee.get(arrival.id)?.lastErrorCode === "CHECK_IN_UNDONE_SINCE"
        ? await checkInAgain(arrival.id)
        : await requestCheckIn(arrival.id);
      // A balance is not a reason to refuse a check-in, but staff should see it in the one line they read (#1411).
      const owes = result.status === "CONFIRMED" && arrival.balanceCents > 0
        ? ` This registration still owes ${formatCents(arrival.balanceCents)}.`
        : "";
      setMessage(
        `${arrival.firstName} ${arrival.lastName}: ${result.message}${owes}`,
      );
      return;
    }

    if (!online) {
      setMessage(
        "Undo is not available offline. Reconnect before changing a confirmed check-in.",
      );
      return;
    }

    setUndoPendingId(arrival.id);
    localActionsRef.current.add(arrival.id);
    try {
      const response = await fetch(
        `/api/events/${encodeURIComponent(eventId)}/attendees/${encodeURIComponent(arrival.id)}/check-in`,
        {
          method: "DELETE",
          cache: "no-store",
          signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
            ? AbortSignal.timeout(12_000)
            : undefined,
        },
      );
      const result = await response.json().catch(() => null) as {
        error?: string;
        message?: string;
      } | null;
      // Another device already undid it: the attendee is not checked in, which is what was asked for.
      if (!response.ok && result?.error !== "ACTIVE_CHECK_IN_NOT_FOUND") {
        throw new Error(
          result?.message ?? "The server could not undo this check-in.",
        );
      }
      setArrivals((current) => current.map((item) => (
        item.id === arrival.id
          ? { ...item, checkedIn: false, checkedInAt: null }
          : item
      )));
      clearBulkResult(arrival.id);
      setMessage(
        `Check-in undone for ${arrival.firstName} ${arrival.lastName}.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `${error.message} Undo was not queued; reconnect and try again.`
          : "Undo was not saved or queued. Reconnect and try again.",
      );
    } finally {
      setUndoPendingId(null);
      window.setTimeout(() => localActionsRef.current.delete(arrival.id), 8_000);
    }
  }

  function discardSavedItem(idempotencyKey: string, attendeeId: string, attendeeLabel: string) {
    setDiscardTarget({ idempotencyKey, attendeeId, attendeeLabel });
  }

  function confirmDiscardSavedItem() {
    if (!discardTarget) return;
    if (discardQueueItem(discardTarget.idempotencyKey)) {
      clearBulkResult(discardTarget.attendeeId);
      setMessage(`Discarded the saved retry for ${discardTarget.attendeeLabel}.`);
    }
    setDiscardTarget(null);
  }

  function discardUnreadableSavedData() {
    setConfirmingDiscardUnreadable(true);
  }

  function confirmDiscardUnreadableSavedData() {
    if (discardUnreadableItems()) {
      setMessage("Discarded the unreadable saved queue data.");
    }
    setConfirmingDiscardUnreadable(false);
  }

  // One rule for whether a person's check-in / undo / retry button is disabled, shared by the roster row and the panel.
  function actionDisabledFor(arrival: Arrival, processing: boolean) {
    return !canCheckIn
      || processing
      || undoPendingId === arrival.id
      || (arrival.checkedIn && !online)
      || (!arrival.checkedIn && unreadableItemCount > 0)
      // A club run in progress already sends this attendee's
      // check-in through checkInSequentially if they're in that
      // club; a second, independent request from this row would
      // race it (reviewer leftover).
      || (!arrival.checkedIn && bulkBusyCode !== null);
  }

  function overrideDisabledFor(processing: boolean) {
    return processing || bulkBusyCode !== null || unreadableItemCount > 0 || !online;
  }

  function overrideFor(arrival: Arrival) {
    return (reason: string) => requestSterlingOverrideCheckIn(arrival.id, reason).then((result) => {
      setMessage(`${arrival.firstName} ${arrival.lastName}: ${result.message}`);
      return result;
    });
  }

  function selectPerson(attendeeId: string) {
    focusSearchOnCloseRef.current = false;
    setSelectedId(attendeeId);
  }

  function closePanel() {
    setSelectedId(null);
  }

  // "Next person": clear the selection and go back to the search box for the next one in line.
  function nextPerson() {
    focusSearchOnCloseRef.current = true;
    setSelectedId(null);
    if (panelBeside) {
      focusSearchOnCloseRef.current = false;
      searchFieldRef.current?.querySelector("input")?.focus();
    }
  }

  function sheetReturnFocus() {
    if (focusSearchOnCloseRef.current) {
      focusSearchOnCloseRef.current = false;
      return searchFieldRef.current?.querySelector("input");
    }
    const rowButton = selectedId ? document.getElementById(selectPersonButtonId(selectedId)) : null;
    // The row may have left the page (a new search or page); fall back to Search.
    return rowButton ?? searchFieldRef.current?.querySelector("input");
  }

  function attendeeLabel(attendeeId: string) {
    const attendee = arrivals.find((arrival) => arrival.id === attendeeId);
    return attendee
      ? `${attendee.firstName} ${attendee.lastName}`
      : `Attendee reference …${attendeeId.slice(-6)}`;
  }

  const selectedSavedItem = selectedArrival ? queueByAttendee.get(selectedArrival.id) : undefined;
  const selectedProcessing = selectedSavedItem ? processingKeySet.has(selectedSavedItem.idempotencyKey) : false;
  const panel = selectedArrival ? (
    <CheckInSelectedPanel
      key={selectedArrival.id}
      checkedInTime={selectedArrival.checkedInAt
        ? new Date(selectedArrival.checkedInAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : ""}
      actionDisabled={actionDisabledFor(selectedArrival, selectedProcessing)}
      arrival={selectedArrival}
      canCheckIn={canCheckIn}
      eventId={eventId}
      focusHeading={panelBeside}
      headingId={panelHeadingId}
      held={sterlingHeldIds.includes(selectedArrival.id)}
      locationName={locationName}
      onNextPerson={nextPerson}
      onOverride={overrideFor(selectedArrival)}
      onToggle={() => void toggleCheckIn(selectedArrival)}
      online={online}
      overrideDisabled={overrideDisabledFor(selectedProcessing)}
      processing={selectedProcessing}
      sameRegistrationCount={arrivals.filter((item) => item.confirmationCode === selectedArrival.confirmationCode).length}
      savedAttempts={selectedSavedItem?.attempts}
      savedState={selectedSavedItem?.state}
      savedUndoneSince={selectedSavedItem?.lastErrorCode === "CHECK_IN_UNDONE_SINCE"}
      undoPending={undoPendingId === selectedArrival.id}
    />
  ) : null;

  return (
    <>
    <section className={`page-stack ${styles.page}`} data-quiet={connectionState !== "OFFLINE" && queue.length === 0 ? "" : undefined}>
      <StaffPageHeader
        description="Scan a pass or search, check the person, then confirm."
        tools={[
          { href: `/check-in/passes?event=${encodeURIComponent(eventId)}`, label: "Print attendee passes", icon: Printer },
          { href: `/check-in/badges?event=${encodeURIComponent(eventId)}`, label: "Print name badges", icon: ContactRound },
          { href: `/check-in/assets?event=${encodeURIComponent(eventId)}`, label: "Issue keys and items", icon: KeyRound },
        ]}
      />

      <section aria-label="Desk status" className={styles.bar}>
        {locationSlot}
        <div
          aria-live="polite"
          className={`${styles.status} ${connectionState === "CHECKING" ? styles.isChecking : online ? styles.isOnline : styles.isOffline}`}
          role="status"
        >
          {online
            ? <Wifi aria-hidden="true" size={18} />
            : <WifiOff aria-hidden="true" size={18} />}
          <div className={styles.statusText}>
            <strong>
              {connectionState === "CHECKING"
                ? "Checking the connection"
                : online
                  ? "Online"
                  : "Offline"}
            </strong>
            <span>
              {connectionState === "CHECKING"
                ? "Saved actions will appear here after this page loads."
                : online
                  ? queue.length > 0
                    ? "Check-ins saved on this device can now be retried and retry automatically while online. They are not confirmed until the server accepts them."
                    : "New check-ins are confirmed with the server immediately. Offline check-ins stay queued until the server confirms them."
                  : "New check-ins are saved on this device only and are queued, not confirmed. Undo is unavailable."}
            </span>
          </div>
          {ready && queue.length > 0 && (
            <button
              className="secondary-button"
              disabled={
                !online
                || processingKeys.length > 0
                || unreadableItemCount > 0
              }
              onClick={() => void retryAll(true)}
              type="button"
            >
              <RefreshCw
                aria-hidden="true"
                className={processingKeys.length > 0 ? "is-spinning" : ""}
                size={16}
              />
              Retry all
            </button>
          )}
        </div>
        <div aria-label={`Arrivals for ${eventName}`} className={styles.tallies} role="group">
          <span><strong>{checkedIn}</strong><small>Confirmed</small></span>
          <span><strong>{arrivals.length - checkedIn}</strong><small>{AWAITING_ARRIVAL_LABEL}</small></span>
          <span><strong>{queue.length}</strong><small>Saved on this device</small></span>
        </div>
      </section>

      {queue.length > 0 && (
        <p className={styles.waiting}>
          <span>
            {queue.length} {queue.length === 1 ? "check-in" : "check-ins"} saved on this device, not confirmed yet.
            {conflicts > 0 ? ` ${conflicts} ${conflicts === 1 ? "needs" : "need"} review.` : ""}
          </span>
          <a href="#saved-check-ins-title">Review saved check-ins</a>
        </p>
      )}

      <div className={styles.alerts}>
      {signedOutByIdle && (
        <div className="inline-notice error" role="alert">
          <AlertTriangle aria-hidden="true" size={17} />
          <span>
            Signed out for inactivity &mdash;{" "}
            <Link href={`/login?next=${encodeURIComponent(`/check-in?event=${eventId}`)}`}>sign in again</Link>.
            Check-ins saved on this device stay queued and retry on their own once you are signed in.
          </span>
        </div>
      )}

      {liveStale && !signedOutByIdle && (
        <div className="inline-notice" role="status">
          <WifiOff aria-hidden="true" size={17} />
          <span>
            Other devices&rsquo; check-ins are not updating right now. Your own
            check-ins still save. This list keeps trying.
          </span>
        </div>
      )}

      {storageError && (
        <div className="inline-notice error check-in-storage-warning" role="alert">
          <AlertTriangle aria-hidden="true" size={17} />
          <span>{storageError}</span>
          {unreadableItemCount > 0 && (
            <button
              className="text-button danger-text"
              onClick={discardUnreadableSavedData}
              type="button"
            >
              <Trash2 aria-hidden="true" size={15} />
              Discard unreadable data
            </button>
          )}
        </div>
      )}

      {/* Search and Scan sit right under the status bar and alerts (#1577): the two things staff do all day. */}
      <div className={`checkin-tools ${styles.tools}`}>
        <CheckInScanner
          conflictAttendeeIds={queue
            .filter((item) => item.state === "CONFLICT")
            .map((item) => item.attendeeId)}
          arrivals={arrivals}
          locationName={locationName}
          eventId={eventId}
          paymentDueByConfirmationCode={paymentDueByConfirmationCode}
          backgroundFlaggedAttendeeIds={sterlingHeldIds}
          canCheckIn={canCheckIn}
          clubsByConfirmationCode={Object.fromEntries(clubByConfirmationCode)}
          onConfirmCheckIn={(attendee, reason) => (
            reason ? requestSterlingOverrideCheckIn(attendee.id, reason) : requestCheckIn(attendee.id)
          )}
          savedQueueUnreadable={unreadableItemCount > 0}
          queuedAttendeeIds={queue
            .filter((item) => item.state === "QUEUED")
            .map((item) => item.attendeeId)}
        />
        <label className="search-field panel" ref={searchFieldRef}>
          <Search aria-hidden="true" size={18} />
          <span className="sr-only">Search arrivals</span>
          <input
            {...search.inputProps}
            placeholder="Search name, club, or confirmation code"
          />
        </label>
      </div>
      <SearchResultStatus message={query.trim() === "" ? "" : `${visible.length} of ${arrivals.length} ${arrivals.length === 1 ? "arrival" : "arrivals"} shown.`} />

      {/* Results and messages sit right under the search that produced them. */}
      {message && (
        <div aria-live="polite" className="inline-notice" role="status">
          {message}
        </div>
      )}

      {syncNotice && (
        <div className="inline-notice error" role="alert">
          {syncNotice}{" "}
          <button className="secondary-button" onClick={dismissSyncNotice} type="button">Dismiss</button>
        </div>
      )}

      {matchedClubs.map((club) => {
        const clubAttendees = arrivals
          .filter((arrival) => arrival.confirmationCode === club.confirmationCode)
          .map((arrival) => {
            const savedItem = queueByAttendee.get(arrival.id);
            return {
              id: arrival.id,
              firstName: arrival.firstName,
              lastName: arrival.lastName,
              attendeeType: arrival.attendeeType,
              checkedIn: arrival.checkedIn,
              backgroundFlagged: sterlingHeldIds.includes(arrival.id),
              savedState: savedItem?.state,
              lastResult: bulkResultById[arrival.id],
            };
          });
        return (
          <ClubCheckInPanel
            attendees={clubAttendees}
            busy={bulkBusyCode !== null}
            progress={bulkBusyCode === club.confirmationCode ? bulkProgress : null}
            savedQueueUnreadable={unreadableItemCount > 0}
            canCheckIn={canCheckIn}
            amountOwedCents={club.amountOwedCents}
            confirmationCode={club.confirmationCode}
            key={club.confirmationCode}
            onCheckInMany={(attendeeIds) => checkInMany(
              club.confirmationCode,
              club.organizationName,
              attendeeIds,
            )}
            organizationName={club.organizationName}
            locationName={club.locationName ?? null}
          />
        );
      })}
      </div>

      {queue.length > 0 && (
        <section
          aria-labelledby="saved-check-ins-title"
          className="panel check-in-queue-panel"
        >
          <div className="section-heading">
            <div>
              <p className="eyebrow">Saved on this device</p>
              <h2 id="saved-check-ins-title">Check-ins needing confirmation</h2>
              <p>
                These are saved on this device and are not counted as checked in
                until the server confirms them. Keep conflicts here until staff resolve or discard them.
              </p>
            </div>
            <span className="count-badge">
              {queued} queued{conflicts > 0 ? ` · ${conflicts} need review` : ""}
            </span>
          </div>
          <SortOrderNote>{sortOrderText("time saved", "asc", "date")}</SortOrderNote>
          <div className="check-in-queue-list">
            {orderedQueue.map((item) => {
              const label = attendeeLabel(item.attendeeId);
              const processing = processingKeySet.has(item.idempotencyKey);
              return (
                <article
                  className={`check-in-queue-item is-${item.state.toLowerCase()}`}
                  key={item.idempotencyKey}
                >
                  <span aria-hidden="true">
                    {item.state === "CONFLICT"
                      ? <AlertTriangle size={19} />
                      : <RefreshCw size={19} />}
                  </span>
                  <div>
                    <strong>{label}</strong>
                    <small>
                      {item.state === "CONFLICT"
                        ? "Needs staff review"
                        : "Queued — not confirmed"}
                      {" · saved "}
                      {new Date(item.queuedAt).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </small>
                    <p>{offlineCheckInErrorMessage(item.lastErrorCode)}</p>
                  </div>
                  <div className="check-in-queue-actions">
                    {item.lastErrorCode === "CHECK_IN_UNDONE_SINCE" ? (
                      <button
                        className="secondary-button"
                        disabled={!canCheckIn || processing || unreadableItemCount > 0 || bulkBusyCode !== null}
                        onClick={() => void checkInAgain(item.attendeeId).then((result) => setMessage(`${label}: ${result.message}`))}
                        type="button"
                      >
                        <CheckCircle2 aria-hidden="true" size={15} />
                        Check in again
                      </button>
                    ) : (
                      <button
                        className="secondary-button"
                        disabled={
                          !online
                          || processing
                          || unreadableItemCount > 0
                        }
                        onClick={() => void retryQueueItem(item.idempotencyKey)}
                        type="button"
                      >
                        <RefreshCw
                          aria-hidden="true"
                          className={processing ? "is-spinning" : ""}
                          size={15}
                        />
                        {processing ? (item.attempts === 0 ? "Confirming…" : "Retrying…") : "Retry"}
                      </button>
                    )}
                    <button
                      className="text-button danger-text"
                      disabled={processing}
                      onClick={() => discardSavedItem(
                        item.idempotencyKey,
                        item.attendeeId,
                        label,
                      )}
                      type="button"
                    >
                      <Trash2 aria-hidden="true" size={15} />
                      Discard
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className={`panel dense-rows ${styles.roster}`}>
        <div className="section-heading">
          <div>
            <p className="eyebrow">{locationName ? `Arrivals \u00b7 ${locationName}` : "Arrival roster"}</p>
            <h2 ref={rosterHeadingRef}>Expected attendees</h2>
            {owingCount > 0 && (
              <>
                <small className="checkin-balance-note">
                  {owingCount} {owingCount === 1 ? "registration still owes" : "registrations still owe"} money.
                </small>
                <details className={styles.paymentHelp}>
                  <summary>How to take a card payment in the Square app</summary>
                  <p>
                    A balance covers everyone on the registration. The card amount includes Square&rsquo;s in-person fee (2.6% + 15&cent;):
                    key that amount into the Square app and put the registration&rsquo;s confirmation code in the Square note, so finance
                    can attach the payment afterwards. Open a person&rsquo;s details to see their card amount, fee and code. Cash or check
                    is the balance shown.
                  </p>
                  <p>Balances are as of when this page loaded. Refresh after finance records a payment.</p>
                </details>
              </>
            )}
          </div>
          <span className="count-badge">
            <UsersRound aria-hidden="true" size={16} /> {visible.length} match
          </span>
        </div>
        <SortOrderNote>{sortOrderText("registration", "desc", "date")}</SortOrderNote>
        <div className={`${styles.split}${panelBeside ? ` ${styles.splitBeside}` : ""}`}>
        <div className={styles.list}>
        {rosterSlice.items.map((arrival) => {
          const savedItem = queueByAttendee.get(arrival.id);
          const processing = savedItem
            ? processingKeySet.has(savedItem.idempotencyKey)
            : false;
          return (
            <div
              className={`arrival-row ${styles.row} ${
                arrival.checkedInAt || arrival.checkedIn
                  ? styles.rowConfirmed
                  : savedItem?.state === "CONFLICT"
                    ? styles.rowReview
                    : savedItem
                      ? styles.rowQueued
                      : styles.rowPending
              }${selectedId === arrival.id ? ` ${styles.rowSelected}` : ""}`}
              key={arrival.id}
            >
              <span className={`person-avatar ${arrival.checkedIn ? "green" : "purple"}`}>
                {arrival.photoUrl
                  // eslint-disable-next-line @next/next/no-img-element -- a signed-in route, not a static asset
                  ? <img alt="" className="person-avatar-photo" height={38} loading="lazy" src={arrival.photoUrl} width={38} />
                  : <>{arrival.firstName[0]}{arrival.lastName[0]}</>}
              </span>
              <span className="meta-stack">
                <strong translate="no">{arrival.firstName} {arrival.lastName}</strong>
                <small>
                  <span translate="no">{arrival.confirmationCode}</span> ·{" "}
                  {arrival.attendeeType.toLowerCase()}
                </small>
                {sterlingHeldIds.includes(arrival.id) && <BackgroundCheckBadge />}
                <CheckInPaymentDue
                  compact
                  balanceCents={arrival.balanceCents}
                  confirmationCode={arrival.confirmationCode}
                  partySize={arrival.partySize}
                />
                {arrival.checkedIn && (
                  <small>
                    <Link href={`/check-in/assets?event=${encodeURIComponent(eventId)}&attendee=${encodeURIComponent(arrival.id)}`}>
                      Issue keys and items
                    </Link>
                  </small>
                )}
                <button
                  aria-label={`Details for ${formatPersonName(arrival)}`}
                  aria-pressed={selectedId === arrival.id}
                  className={`text-button ${styles.detailsButton}`}
                  id={selectPersonButtonId(arrival.id)}
                  onClick={() => (selectedId === arrival.id ? closePanel() : selectPerson(arrival.id))}
                  type="button"
                >
                  Details
                </button>
              </span>
              <span className={`arrival-time${!arrival.checkedInAt && savedItem ? " is-queue-state" : ""}`}>
                {arrival.checkedInAt
                  ? new Date(arrival.checkedInAt).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })
                  : savedItem?.state === "CONFLICT"
                    ? "Needs review"
                    : savedItem
                      ? (processing ? (savedItem.attempts === 0 ? "Confirming…" : "Retrying…") : "Queued — not confirmed")
                      : AWAITING_ARRIVAL_LABEL}
              </span>
              {canCheckIn && !arrival.checkedIn && sterlingHeldIds.includes(arrival.id) && panelBeside && selectedId === arrival.id ? (
                <small>Use the panel to override.</small>
              ) : !arrival.checkedIn && sterlingHeldIds.includes(arrival.id) ? (
                <SterlingCheckInOverride
                  canOverride={canCheckIn}
                  disabled={overrideDisabledFor(processing)}
                  onOverride={overrideFor(arrival)}
                  personLabel={`${arrival.firstName} ${arrival.lastName}`}
                />
              ) : (
              <button
                className={arrival.checkedIn ? "undo-button" : ""}
                disabled={actionDisabledFor(arrival, processing)}
                onClick={() => void toggleCheckIn(arrival)}
                title={arrival.checkedIn && !online
                  ? "Reconnect before undoing a confirmed check-in."
                  : undefined}
                type="button"
              >
                {arrival.checkedIn
                  ? <RotateCcw aria-hidden="true" size={17} />
                  : savedItem?.state === "CONFLICT"
                    ? <AlertTriangle aria-hidden="true" size={17} />
                    : savedItem
                      ? <RefreshCw aria-hidden="true" size={17} />
                      : <CheckCircle2 aria-hidden="true" size={17} />}
                {undoPendingId === arrival.id
                  ? "Saving…"
                  : processing
                    ? (savedItem && savedItem.attempts === 0 ? "Confirming…" : "Retrying…")
                    : arrival.checkedIn
                      ? online ? "Undo" : "Reconnect to undo"
                      : savedItem?.lastErrorCode === "CHECK_IN_UNDONE_SINCE"
                        ? "Check in again"
                      : savedItem?.state === "CONFLICT"
                        ? "Retry check-in"
                        : savedItem
                          ? "Retry saved check-in"
                          : "Check in"}
              </button>              )}
            </div>
          );
        })}
        </div>
        {panelBeside && (
          <aside aria-label="Selected person" className={styles.panelColumn}>
            {panel
              ?? <p className={styles.panelEmpty}>Select Details on a row to see the person here. A row&rsquo;s own button still checks them in.</p>}
          </aside>
        )}
        </div>
        <ListPager label="Arrival roster pages" noun="arrivals" nounOne="arrival" onPage={setRosterPage} slice={rosterSlice} />
        {visible.length === 0 && (
          <>
            {arrivals.length === 0
              ? <EmptyState hint="Registrations appear here once people submit the public form." icon={<Search aria-hidden="true" size={24} />} title="No expected attendees yet">Nobody is registered for this event, so there is no one to check in.</EmptyState>
              : <NoMatchesState clear={{ onClick: () => search.setValue("") }} known={`${arrivals.length} ${arrivals.length === 1 ? "person is" : "people are"} expected.`} noun="arrivals" query={query} />}
            {arrivals.length === 0 && <EventSetupHelp context="check-in" id="check-in-no-arrivals" />}
          </>
        )}
      </section>
    </section>

    {!panelBeside && selectedArrival && (
      <CheckInSelectedSheet headingId={panelHeadingId} onClose={closePanel} returnFocus={sheetReturnFocus}>
        {panel}
      </CheckInSelectedSheet>
    )}

    <ConfirmDialog
      busy={false}
      confirmLabel={discardTarget ? `Discard retry for ${discardTarget.attendeeLabel}` : "Discard retry"}
      destructive
      error=""
      onCancel={() => setDiscardTarget(null)}
      onConfirm={confirmDiscardSavedItem}
      open={discardTarget !== null}
      title={discardTarget ? `Discard the saved retry for ${discardTarget.attendeeLabel}?` : "Discard the saved retry?"}
    >
      <p>This only removes the retry from this device. It does not undo a server check-in.</p>
    </ConfirmDialog>

    <ConfirmDialog
      busy={false}
      confirmLabel="Discard unreadable data"
      destructive
      error=""
      onCancel={() => setConfirmingDiscardUnreadable(false)}
      onConfirm={confirmDiscardUnreadableSavedData}
      open={confirmingDiscardUnreadable}
      title={`Discard ${unreadableItemCount} unreadable saved queue ${unreadableItemCount === 1 ? "item" : "items"}?`}
    >
      <p>This cannot undo or change any check-in already received by the server.</p>
    </ConfirmDialog>
    </>
  );
}
