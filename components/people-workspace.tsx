"use client";

import { choiceDisplayLabel } from "@/modules/forms/definition";
import { useBranding } from "@/components/branding-provider";
import { dateTimeInZone } from "@/lib/format-date-time";
import { ListPager } from "@/components/list-pager";
import { ExactValue, Money } from "@/components/exact-value";
import { formatCents } from "@/modules/payments/format-cents";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { PendingTeamsNotice, pendingTeamsLabel } from "@/components/pending-teams-notice";
import { SortOrderNote } from "@/components/list-sort";
import { sortOrderText } from "@/lib/list-sort";
import { BackgroundCheckBadge } from "@/components/background-check-flags";
import { suppressionExplanation, suppressionLabel } from "@/modules/communications/suppression-labels";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SearchResultStatus, useClientSearch, writeAddressParams } from "@/components/search-as-you-type";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { NO_TIMELINE_FILTERS, REGISTRATION_FILTER_PARAMS, registrationFilterAddress } from "@/modules/communications/timeline-domain";
import { closeRegistrationUrlAction, followRegistrationParam, withoutRegistrationParam, type ParamOpened } from "@/lib/registration-param";
import {
  ArrowLeft,
  ArrowRightLeft,
  Banknote,
  Ban,
  ChevronRight,
  Download,
  MailPlus,
  Filter,
  ListPlus,
  PencilLine,
  Plus,
  RotateCcw,
  Search,
  UserCheck,
  UserRoundPen,
  UsersRound,
  X,
} from "lucide-react";
import { RegistrationAmendmentEditor } from "@/components/registration-amendment-editor";
import { RegistrationNotesTagsPanel } from "@/components/registration-notes-tags-panel";
import { RegistrationCommunicationsPanel, canResendConfirmationMessage } from "@/components/registration-communications-panel";
import type { RegistrationTimelineRow } from "@/modules/communications/timeline-repository";
import { RegistrationFilesPanel } from "@/components/registration-files-panel";
import { RegistrationSignaturesPanel } from "@/components/registration-signatures-panel";
import { SelectedAudienceDialog } from "@/components/selected-audience-dialog";
import { DangerZone, DangerZoneItem } from "@/components/danger-zone";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { attendeeCountPhrase, lifecycleActionButtonClass, registrationLifecycleLabel } from "@/lib/confirmation-copy";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import type { RegistrationRecord } from "@/modules/registrations/repository";
import { findRegistrationToOpen, registrationMatchesSearch } from "@/modules/registrations/search";
import { attendeeBalanceCents } from "@/modules/registrations/finance-view";
import { registrationAwaitingApproval, registrationMoneyStatus, registrationStatusWord, waitlistStatusText } from "@/modules/registrations/status-words";
import { PhoneInput, phoneBlocks } from "@/components/phone-input";
import listStyles from "@/components/people-list.module.css";
import { samePhoneNumber } from "@/components/form-has-edits";
import { useEditedForms } from "@/components/use-edited-forms";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";

type LifecycleAction = "cancel" | "reactivate" | "waitlist" | "promote";
type RegistrationOperationDraft = {
  kind: "transfer" | "substitution";
  step: "details" | "review";
  attendeeId: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  reason: string;
  /** A substitute's age on a team event's age date, for someone not on the club roster (#809); blank otherwise. */
  age: string;
  clientRequestId: string;
};

/** A transfer or substitution that holds typed work: any detail filled in, or (for a substitution) a name changed from the attendee's own (#1468). */
function operationHasWork(draft: RegistrationOperationDraft, current: { firstName: string; lastName: string } | undefined) {
  if ([draft.email, draft.phone, draft.reason, draft.age].some((value) => value.trim() !== "")) return true;
  const first = draft.kind === "substitution" ? current?.firstName ?? "" : "";
  const last = draft.kind === "substitution" ? current?.lastName ?? "" : "";
  return draft.firstName.trim() !== first.trim() || draft.lastName.trim() !== last.trim();
}

const lifecycleCopy: Record<LifecycleAction, { eyebrow: string; title: string; detail: string; submit: string }> = {
  cancel: {
    eyebrow: "Release this registration",
    title: "Cancel registration?",
    detail: "The registration remains in your records, but its attendee and room choices stop using available capacity. Payment history and balances are preserved.",
    submit: "Cancel registration",
  },
  reactivate: {
    eyebrow: "Return to the active roster",
    title: "Reactivate registration?",
    detail: "Capacity and limited choices are checked again before this registration is restored.",
    submit: "Reactivate registration",
  },
  waitlist: {
    eyebrow: "Release reserved space",
    title: "Move to the waitlist?",
    detail: "The registration keeps its submitted information and balance, but stops reserving event and choice capacity.",
    submit: "Move to waitlist",
  },
  promote: {
    eyebrow: "Reserve available space",
    title: "Promote from the waitlist?",
    detail: "Event and choice capacity are checked before the registration joins the active roster.",
    submit: "Promote registration",
  },
};

function answerLabel(key: string) {
  return key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function answerValue(value: unknown) {
  if (Array.isArray(value)) return value.map((entry) => choiceDisplayLabel(String(entry))).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null || value === undefined || value === "") return "Not provided";
  return String(value);
}

const dateTime = dateTimeInZone;

function submittedDateTime(value: string | null, timeZone: string) {
  return value ? dateTime(value, timeZone) : "Not yet";
}

/** The labelled date on a list card: when it was submitted, or that it has not been. */
export function submittedCardText(value: string | null, timeZone: string) {
  return value ? `Submitted ${dateTime(value, timeZone)}` : "Not submitted yet";
}

function paymentMethodLabel(value: string) {
  if (value === "CARD_REFERENCE") return "Square card";
  if (value === "CASH") return "Cash";
  if (value === "CHECK") return "Check";
  if (value === "MANUAL") return "Manual";
  return answerLabel(value);
}

function fieldLabelsFromDefinition(definition: Record<string, unknown>) {
  const labels = new Map<string, string>();
  if (!Array.isArray(definition.sections)) return labels;
  for (const section of definition.sections) {
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    const fields = (section as Record<string, unknown>).fields;
    if (!Array.isArray(fields)) continue;
    for (const field of fields) {
      if (!field || typeof field !== "object" || Array.isArray(field)) continue;
      const record = field as Record<string, unknown>;
      if (typeof record.key === "string" && typeof record.label === "string") labels.set(record.key, record.label);
    }
  }
  return labels;
}

function pricingSnapshotSummary(snapshot: Record<string, unknown>) {
  const amount = (key: string) => (
    typeof snapshot[key] === "number"
      ? Math.max(0, Math.round(snapshot[key]))
      : 0
  );
  const discountAmountCents = amount("discountAmountCents");
  if (discountAmountCents <= 0) return null;
  const subtotalCents = amount("subtotalCents");
  return {
    promoCode: typeof snapshot.promoCode === "string"
      ? snapshot.promoCode
      : "Saved code",
    preDiscountSubtotalCents:
      typeof snapshot.preDiscountSubtotalCents === "number"
        ? amount("preDiscountSubtotalCents")
        : subtotalCents + discountAmountCents,
    discountAmountCents,
    subtotalCents,
    processingFeeCents: amount("processingFeeCents"),
    totalCents: amount("totalCents"),
  };
}

function waitingForApproval(record: RegistrationRecord) {
  return registrationAwaitingApproval(record);
}

const staffGroupLabel = { STAFF: "Staff", PASTOR: "Pastor", VOLUNTEER: "Volunteer" } as const;

function statusTone(record: RegistrationRecord) {
  if (waitingForApproval(record)) return "gold";
  if (record.status === "CANCELLED" || record.status === "WAITLISTED") return "purple";
  if (attendeeBalanceCents(record) > 0) return "gold";
  return "green";
}

function statusContext(record: RegistrationRecord) {
  return {
    status: record.status,
    awaitingApproval: waitingForApproval(record),
    attendeeBalanceCents: attendeeBalanceCents(record),
    deferredBilling: record.isDeferredOrganizationBilling,
  };
}

/** The shared status word (#1453). A club waitlisted at a location adds "at <location>, position N" (#599). */
export function statusLabel(record: RegistrationRecord) {
  if (record.status === "WAITLISTED") return waitlistStatusText({ position: record.locationWaitlistPlace, place: record.location?.name });
  return registrationStatusWord(statusContext(record));
}

/** The money state beside the status word, for registrations that can owe or hold money; null for the rest. */
function moneyLabel(record: RegistrationRecord) {
  if (record.status !== "SUBMITTED" && record.status !== "CONFIRMED") return null;
  return registrationMoneyStatus({
    totalCents: record.totalAmountCents,
    balanceCents: attendeeBalanceCents(record),
    deferredBilling: record.isDeferredOrganizationBilling,
    isGroup: record.isGroup,
    audience: "staff",
    formatAmount: (cents) => formatCents(cents, { wholeDollars: true }),
  });
}

/** The plain list: the server lists registrations by when they were submitted (modules/registrations/repository.ts), newest first. */
const registrationListOrderText = sortOrderText("submitted date", "desc", "date");

export function PeopleWorkspace({
  eventId,
  eventSlug,
  eventTimezone,
  waitlistEnabled,
  initialRegistrations,
  canEdit,
  canEmail,
  bulkActionsHref,
  canBulk = false,
  initialFilter = "ALL",
  initialRegistrationId,
  backgroundFlaggedAttendeeIds = [],
  announcementOptOuts = {},
  emailSuppressions = { registrations: {}, attendees: {} },
  responsibleAdults = {},
  filtersAfterSearch,
  locationId = null,
  matchingPersonFilter = false,
  pageScoped = false,
  openOnlyRegistration = null,
  resultOrderText,
  pendingTeamCount = 0,
  pendingUsesTeams = true,
  serverFiltered = false,
  serverQuery = "",
}: {
  eventId: string;
  eventSlug: string;
  eventTimezone: string;
  waitlistEnabled: boolean;
  initialRegistrations: RegistrationRecord[];
  canEdit: boolean;
  canEmail: boolean;
  /** The bulk actions page with this list's filters (#182). The ticked rows go there through the browser's session storage, never the URL. */
  bulkActionsHref?: string;
  /** The person has at least one bulk action (tags, export or messages): shows the tick boxes and the bulk link. */
  canBulk?: boolean;
  /** MANAGE_IMPORTS: shows the Imports link, which left the sidebar (#964). */
  /** System administrators only: the cross-event queue of possible duplicate people (#126). */
  initialFilter?: string;
  initialRegistrationId?: string;
  /** Adults at a youth or children's event without a current check (#388). */
  backgroundFlaggedAttendeeIds?: string[];
  /** Registrations whose contact address opted out of announcements (#838), by registration id. */
  announcementOptOuts?: Record<string, "EVENT" | "ALL">;
  /** Who is not being sent to after a hard bounce or a spam complaint (#863), by registration contact and by attendee. */
  emailSuppressions?: { registrations: Record<string, "BOUNCE" | "COMPLAINT">; attendees: Record<string, "BOUNCE" | "COMPLAINT"> };
  /** Minors by attendee id with who is responsible for them (#131): a name, "None of us", or not recorded. */
  responsibleAdults?: Record<string, { adultName: string | null; noneOfUs: boolean; ageUnknown: boolean }>;
  /** Advanced search and the other filters, shown right after the simple search box (#1747). */
  filtersAfterSearch?: ReactNode;
  /** The page's Help button, shown beside Start registration so it takes no row of its own (#1747). */
  /** The location filter (#413) the CSV export follows; null exports every location. */
  locationId?: string | null;
  /** The list was narrowed by a choice answer (#739): each row holds at least one matching person. */
  matchingPersonFilter?: boolean;
  /** The rows are one page of a server-side search (#180): this box, filter and count cover that page only, and say so. */
  pageScoped?: boolean;
  /** A registration opened by link (?registration=) that is not on this page of a search: it opens the detail and is never a row, a count or a selection. */
  openOnlyRegistration?: RegistrationRecord | null;
  /** What a server search actually ordered by (describeSearchOrder). Omitted: the plain list. Null: no order to claim. */
  resultOrderText?: string | null;
  /** Teams from the general registration link waiting for staff to confirm a club (#931): not registrations, so not in any count here. */
  pendingTeamCount?: number;
  /** False for an event with no teams (#1517): what waits is a sign-up, not a team. */
  pendingUsesTeams?: boolean;
  /** The server already narrowed `initialRegistrations` (search, location or a choice answer), so an empty list may be "nothing matches", and Clear filters must reload the page. */
  serverFiltered?: boolean;
  /** The text of the server-side search, for the "nothing matches" heading. */
  serverQuery?: string;
}) {
  const { productName } = useBranding();
  const orderText = resultOrderText === undefined ? registrationListOrderText : resultOrderText;
  const initialSelected = findRegistrationToOpen(initialRegistrations, openOnlyRegistration, initialRegistrationId);
  const [registrations, setRegistrations] = useState(initialRegistrations);
  const search = useClientSearch();
  const query = search.term;
  const [filter, setFilter] = useState(initialFilter);
  const [modal, setModal] = useState<"detail" | "edit" | null>(initialSelected ? "detail" : null);
  const [selected, setSelected] = useState<RegistrationRecord | null>(initialSelected);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Which form has had a save attempt (#871), so a phone message shows at once only on that form, and not on one opened later.
  const [phoneAttempt, setPhoneAttempt] = useState<"edit" | "add" | "operation" | null>(null);
  const [saving, setSaving] = useState(false);
  const [addingAttendee, setAddingAttendee] = useState(false);
  const [editingAttendeeEmailId, setEditingAttendeeEmailId] = useState<string | null>(null);
  const [savingAttendeeEmail, setSavingAttendeeEmail] = useState(false);
  const [amending, setAmending] = useState(false);
  const [lifecycleAction, setLifecycleAction] = useState<LifecycleAction | null>(null);
  // The optional staff note in the lifecycle dialog; the dialog's field is uncontrolled, so each opening starts blank.
  const lifecycleReasonRef = useRef("");
  // Meal limits and stock a promotion or reactivation would go over, for the registration and action asked about; the
  // next Confirm continues anyway.
  const [limitWarning, setLimitWarning] = useState<{ key: string; lines: string[] } | null>(null);
  // Focus rests on the warning, not the button, so pressing Enter again does not continue by itself.
  const limitWarningRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (limitWarning) limitWarningRef.current?.focus();
  }, [limitWarning]);
  /** The registration just cancelled whose registrant got no email: the warning stays with it. */
  const [notEmailedId, setNotEmailedId] = useState<string | null>(null);
  const notEmailedRef = useRef<HTMLDivElement>(null);
  // The cancel button is at the bottom of a long panel, so the warning is brought into view.
  useEffect(() => {
    if (!notEmailedId) return;
    notEmailedRef.current?.scrollIntoView({ block: "center" });
    notEmailedRef.current?.focus({ preventScroll: true });
  }, [notEmailedId]);
  const edits = useEditedForms();
  const { mark } = edits;
  useEffect(() => { lifecycleReasonRef.current = ""; mark("lifecycleNote", false); }, [lifecycleAction, mark]);
  const [operationDraft, setOperationDraft] = useState<RegistrationOperationDraft | null>(null);
  // Unsaved work in the open registration: the contact form, the add-attendee form, an attendee's email edit and the
  // transfer or substitution details (each against what it opened with; a phone is compared from its own value), a transfer
  // or substitution carried to its review step, and a note typed in the status dialog. Saving, Back, Cancel, or closing the
  // registration takes the form off the page and clears it (#1468).
  const operationEdited = operationDraft !== null && operationHasWork(operationDraft, selected?.attendees.find((attendee) => attendee.id === operationDraft.attendeeId));
  useUnsavedChangesGuard(edits.dirty || operationEdited);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [emailingSelection, setEmailingSelection] = useState(false);
  const [resendingMessageId, setResendingMessageId] = useState<string | null>(null);
  const [timelineRefresh, setTimelineRefresh] = useState(0);
  // The location links (#413) keep this mounted, so keyboard focus, the search box and the status filter stay. The rows
  // are held in state, so take the new location's rows here; ticks from the old location are dropped.
  const [shownLocationId, setShownLocationId] = useState(locationId);
  if (shownLocationId !== locationId) {
    setShownLocationId(locationId);
    setRegistrations(initialRegistrations);
    setSelectedIds(new Set());
  }
  const dialogRef = useAccessibleDialog<HTMLElement>(Boolean(modal), closeModal);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // A result in "Filter by answer" links to ?registration=<id> (#783). The page
  // keeps this workspace mounted across that navigation (a remount would lose
  // the search, status filter and ticked rows), so the URL is the source of
  // truth for a detail opened this way: the parameter appearing opens it, and
  // disappearing (back/forward) closes it, state only.
  const registrationsRef = useRef(registrations);
  useEffect(() => { registrationsRef.current = registrations; }, [registrations]);
  const openOnlyRef = useRef(openOnlyRegistration);
  useEffect(() => { openOnlyRef.current = openOnlyRegistration; }, [openOnlyRegistration]);
  const openedFromParamRef = useRef<ParamOpened>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    const firstRun = !mountedRef.current;
    mountedRef.current = true;
    const action = followRegistrationParam(initialRegistrationId, openedFromParamRef.current);
    if (action === "close-state") {
      openedFromParamRef.current = null;
      resetModalState();
    } else if (action === "open") {
      const record = findRegistrationToOpen(registrationsRef.current, openOnlyRef.current, initialRegistrationId);
      if (!record) return;
      openedFromParamRef.current = { id: record.id, hardLoad: firstRun };
      openDetail(record);
    }
    // The helpers only call state setters, so they are deliberately not dependencies.
  }, [initialRegistrationId]);
  // Bring a newly opened detail to the top; focus is handled by useAccessibleDialog.
  useEffect(() => {
    if (modal !== "detail") return;
    dialogRef.current?.scrollIntoView({ block: "start" });
  }, [modal, selected?.id, dialogRef]);

  const filtersActive = query.trim() !== "" || filter !== "ALL" || serverFiltered;
  // Server-side narrowing needs a reload to undo; the client search and status filter are cleared either way.
  /** Hands the ticked ids to the bulk actions page. They travel in session storage under a key for this event; the URL only says "ticked". */
  function openBulkActionsForSelected() {
    if (!bulkActionsHref) return;
    try {
      window.sessionStorage.setItem(`bulk-selection:${eventId}`, JSON.stringify([...selectedIds]));
    } catch {
      // Storage can be blocked. The bulk page then says the ticked rows were not carried and uses the whole filter.
    }
    router.push(`${bulkActionsHref}${bulkActionsHref.includes("?") ? "&" : "?"}selection=ticked`);
  }

  const clearHref = serverFiltered ? `/people?event=${encodeURIComponent(eventId)}` : undefined;
  // Nothing matches only when something narrowed a list that has rows; an empty event with a stray filter is just empty.
  const nothingYet = !filtersActive || (!serverFiltered && registrations.length === 0);
  const clearFilters = () => { search.setValue(""); setFilter("ALL"); };
  // The link reloads the server's list but can leave this mounted (a location does), so the box and status clear here too.
  const clearAction = { href: clearHref, onClick: clearFilters };

  const visible = useMemo(() => registrations.filter((registration) => {
    const matchesQuery = registrationMatchesSearch(registration, query);
    const isActive = registration.status === "SUBMITTED" || registration.status === "CONFIRMED";
    const matchesFilter = filter === "ALL"
      || (filter === "BALANCE" && isActive && attendeeBalanceCents(registration) > 0)
      || (filter === "PAID" && isActive && !registration.isDeferredOrganizationBilling && registration.balanceCents === 0 && registration.totalAmountCents > 0)
      || (filter === "WAITING_APPROVAL" && waitingForApproval(registration))
      || registration.status === filter;
    return matchesQuery && matchesFilter;
  }), [registrations, query, filter]);
  // The toolbar control is for the client search and status filter while rows show; a server filter has the search bar's own Clear filters.
  const showToolbarClear = (query.trim() !== "" || filter !== "ALL") && !serverFiltered && visible.length > 0;
  // Selection is by identifier, not by row, so narrowing the search does not
  // silently drop people already chosen — and "select all" means the list in
  // front of you, which is the only set you actually reviewed.
  // A stable array identity: the dialog reloads its preview when the audience
  // changes, and a fresh array on every keystroke in the search box would make
  // "changes" mean "re-rendered".
  const selectedIdList = useMemo(() => [...selectedIds], [selectedIds]);
  const visibleSelectedCount = visible.filter(
    (registration) => selectedIds.has(registration.id),
  ).length;
  function toggleSelected(registrationId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(registrationId)) next.add(registrationId);
      return next;
    });
  }
  function selectAllVisible() {
    setSelectedIds((current) => new Set([
      ...current,
      ...visible.map((registration) => registration.id),
    ]));
  }
  const expectedPeople = registrations
    .filter((registration) => registration.status === "SUBMITTED" || registration.status === "CONFIRMED")
    .reduce((total, registration) => total + registration.attendeeCount, 0);
  const selectedFieldLabels = useMemo(
    () => fieldLabelsFromDefinition(selected?.publicSubmission?.definition ?? {}),
    [selected],
  );
  // A typed signature (#1265) is shown by its record, not as a plain answer.
  const selectedSignatureKeys = useMemo(
    () => new Set(((selected?.publicSubmission?.definition as { sections?: Array<{ fields?: Array<{ key: string; type: string }> }> } | undefined)?.sections ?? [])
      .flatMap((section) => section.fields ?? []).filter((field) => field.type === "SIGNATURE").map((field) => field.key)),
    [selected],
  );
  const selectedPricing = useMemo(
    () => pricingSnapshotSummary(
      selected?.publicSubmission?.pricingSnapshot ?? {},
    ),
    [selected],
  );

  function openDetail(record: RegistrationRecord) {
    setPhoneAttempt(null);
    setSelected(record);
    setAddingAttendee(false);
    setAmending(false);
    setLifecycleAction(null);
    setOperationDraft(null);
    setError("");
    setNotice("");
    setModal("detail");
  }
  function resetModalState() {
    setPhoneAttempt(null);
    setModal(null);
    setAddingAttendee(false);
    setAmending(false);
    setLifecycleAction(null);
    setOperationDraft(null);
    setError("");
    setNotice("");
    setNotEmailedId(null);
  }
  function closeModal() {
    if (saving) return;
    const urlAction = closeRegistrationUrlAction(initialRegistrationId, openedFromParamRef.current);
    // Cleared first, so the parameter disappearing below is not mistaken for a back press.
    openedFromParamRef.current = null;
    resetModalState();
    // History filters add their own entries (and the registration) to the address, so "back" would not close it.
    const filtered = Object.values(REGISTRATION_FILTER_PARAMS).some((name) => new URLSearchParams(window.location.search).has(name));
    if (urlAction === "back" && !filtered) {
      router.back();
      // If a click on the same result raced the back navigation, the URL can still carry the
      // parameter with the detail closed, and a further click would change nothing. Settle it.
      window.setTimeout(() => {
        if (openedFromParamRef.current || !new URLSearchParams(window.location.search).has("registration")) return;
        const remaining = withoutRegistrationParam(window.location.search);
        router.replace(remaining ? `${pathname}?${remaining}` : pathname, { scroll: false });
      }, 600);
    } else if (urlAction !== "none") {
      // Keep every other parameter, the active answer filter included.
      const remaining = withoutRegistrationParam(searchParams.toString());
      router.replace(remaining ? `${pathname}?${remaining}` : pathname, { scroll: false });
    } else {
      // Opened by a click: only the history filters can have put the registration in the address.
      writeAddressParams({ registration: null, ...registrationFilterAddress(NO_TIMELINE_FILTERS) }, "replace");
    }
  }

  async function saveRegistration(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    setPhoneAttempt("edit");
    // The saved phone is the one the server compares with (#871); the same number never blocks.
    if (phoneBlocks("Phone", String(form.get("phone") ?? ""), selected?.accountHolder.phone)) {
      setSaving(false);
      setError("Fix the highlighted phone number and save again.");
      return;
    }
    const payload = {
      firstName: String(form.get("firstName") ?? ""),
      lastName: String(form.get("lastName") ?? ""),
      email: String(form.get("email") ?? ""),
      phone: String(form.get("phone") ?? ""),
      attendeeType: form.has("attendeeType") ? String(form.get("attendeeType") ?? "ATTENDEE") : undefined,
    };
    if (!selected) return;

    try {
      const response = await fetch(`/api/events/${eventId}/registrations/${selected.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to save the registration.");
      const saved = result.registration as RegistrationRecord;
      setRegistrations((current) => current.map((item) => item.id === saved.id ? saved : item));
      setSelected(saved);
      setNotice("Contact details saved.");
      setModal("detail");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the registration.");
    } finally {
      setSaving(false);
    }
  }

  const limitWarningKey = `${selected?.id}:${lifecycleAction}`;
  const overLimits = limitWarning?.key === limitWarningKey ? limitWarning.lines : [];

  async function updateLifecycle() {
    if (!selected || !lifecycleAction) return;
    setSaving(true);
    setError("");
    setNotice("");
    setNotEmailedId(null);
    try {
      const response = await fetch(
        `/api/events/${eventId}/registrations/${selected.id}/lifecycle/${lifecycleAction}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: lifecycleReasonRef.current, ...(lifecycleAction === "cancel" ? { emailNote: true } : {}), ...(overLimits.length > 0 ? { confirmOverLimits: true } : {}) }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        if (result.error === "ADMISSION_LIMITS_EXCEEDED") {
          setLimitWarning({ key: limitWarningKey, lines: (result.details?.overLimits ?? []) as string[] });
          return;
        }
        throw new Error(result.message ?? "Unable to update this registration.");
      }
      const updated = result.registration as RegistrationRecord;
      const promoted = (result.autoPromotedRegistration ?? null) as RegistrationRecord | null;
      setRegistrations((current) => current.map((record) => {
        if (record.id === updated.id) return updated;
        if (promoted && record.id === promoted.id) return promoted;
        return record;
      }));
      setSelected(updated);
      setLifecycleAction(null);
      setLimitWarning(null);
      const actionNotice = {
        cancel: "Registration cancelled and its reserved capacity was released.",
        reactivate: "Registration reactivated after a fresh capacity check.",
        waitlist: "Registration moved to the waitlist and its reserved capacity was released.",
        promote: "Registration promoted and its capacity is now reserved.",
      }[lifecycleAction];
      // Honors Weekend class picks that could not come back because the class filled up meanwhile (#880).
      const notRestored = [
        ...((result.classPicksNotRestored ?? []) as string[]),
        ...((result.autoPromotedClassPicksNotRestored ?? []) as string[]),
      ];
      const picksNotice = notRestored.length > 0
        ? ` Class picks not restored (the director was emailed): ${notRestored.join(" ")}`
        : "";
      setNotice((promoted
        ? `${actionNotice} ${promoted.accountHolder.firstName} ${promoted.accountHolder.lastName} was automatically promoted from the waitlist.`
        : actionNotice) + picksNotice);
      if (lifecycleAction === "cancel" && result.emailQueued === false) setNotEmailedId(updated.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update this registration.");
    } finally {
      setSaving(false);
    }
  }

  async function addAttendee(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    setPhoneAttempt("add");
    if (phoneBlocks("Phone", String(form.get("phone") ?? ""))) {
      setSaving(false);
      setError("Fix the highlighted phone number and add the attendee again.");
      return;
    }
    try {
      const response = await fetch(`/api/events/${eventId}/registrations/${selected.id}/attendees`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.get("firstName"),
          lastName: form.get("lastName"),
          email: form.get("email"),
          phone: form.get("phone"),
          attendeeType: form.get("attendeeType"),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to add the attendee.");
      const updated = result.registration as RegistrationRecord;
      setRegistrations((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelected(updated);
      setAddingAttendee(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to add the attendee.");
    } finally {
      setSaving(false);
    }
  }

  async function updateAttendeeEmail(event: React.FormEvent<HTMLFormElement>, attendeeId: string) {
    event.preventDefault();
    if (!selected) return;
    setSavingAttendeeEmail(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(
        `/api/events/${eventId}/registrations/${selected.id}/attendees/${attendeeId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: form.get("email") }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to update the attendee's email.");
      const updated = result.registration as RegistrationRecord;
      setRegistrations((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelected(updated);
      setEditingAttendeeEmailId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the attendee's email.");
    } finally {
      setSavingAttendeeEmail(false);
    }
  }

  async function resendConfirmationEmail(message: RegistrationTimelineRow) {
    if (!selected || !canResendConfirmationMessage(message)) return;
    setResendingMessageId(message.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `/api/events/${eventId}/messages/${message.id}/resend-confirmation`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientRequestId: crypto.randomUUID() }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? "Unable to resend the confirmation email.");
      const refreshed = await fetch(`/api/events/${eventId}/registrations/${selected.id}`, { cache: "no-store" });
      const refreshedResult = await refreshed.json().catch(() => ({}));
      if (refreshed.ok && refreshedResult.registration) {
        const updated = refreshedResult.registration as RegistrationRecord;
        setRegistrations((current) => current.map((item) => item.id === updated.id ? updated : item));
        setSelected(updated);
      }
      setTimelineRefresh((value) => value + 1);
      setNotice(result.operation?.replayed
        ? "This confirmation was already resent for this request."
        : `Confirmation email resent to ${result.operation?.recipientEmail ?? message.recipientEmail}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to resend the confirmation email.");
    } finally {
      setResendingMessageId(null);
    }
  }

  function beginTransfer() {
    setPhoneAttempt(null);
    setError("");
    setNotice("");
    setAddingAttendee(false);
    setEditingAttendeeEmailId(null);
    setLifecycleAction(null);
    setOperationDraft({
      kind: "transfer",
      step: "details",
      attendeeId: null,
      firstName: "",
      lastName: "",
      email: "",
      phone: "",
      reason: "",
      age: "",
      clientRequestId: "",
    });
  }

  function beginSubstitution(attendeeId: string) {
    setPhoneAttempt(null);
    setError("");
    setNotice("");
    setAddingAttendee(false);
    setEditingAttendeeEmailId(null);
    setLifecycleAction(null);
    // Start from the current name so a same-family swap only changes the first name (WR26).
    const current = selected?.attendees.find((attendee) => attendee.id === attendeeId);
    setOperationDraft({
      kind: "substitution",
      step: "details",
      attendeeId,
      firstName: current?.firstName ?? "",
      lastName: current?.lastName ?? "",
      email: "",
      phone: "",
      reason: "",
      age: "",
      clientRequestId: "",
    });
  }

  function reviewRegistrationOperation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operationDraft) return;
    const form = new FormData(event.currentTarget);
    setPhoneAttempt("operation");
    if (phoneBlocks("New phone", String(form.get("phone") ?? ""))) {
      setError("Fix the highlighted phone number to continue.");
      return;
    }
    setError("");
    setOperationDraft({
      ...operationDraft,
      step: "review",
      firstName: String(form.get("firstName") ?? "").trim(),
      lastName: String(form.get("lastName") ?? "").trim(),
      email: String(form.get("email") ?? "").trim().toLowerCase(),
      phone: String(form.get("phone") ?? "").trim(),
      reason: String(form.get("reason") ?? "").trim(),
      age: String(form.get("age") ?? "").trim(),
    });
  }

  async function confirmRegistrationOperation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !operationDraft) return;
    const requestId = operationDraft.clientRequestId || crypto.randomUUID();
    setOperationDraft((current) => current ? {
      ...current,
      clientRequestId: requestId,
    } : current);
    setSaving(true);
    setError("");
    setNotice("");

    const endpoint = operationDraft.kind === "transfer"
      ? `/api/events/${eventId}/registrations/${selected.id}/transfer`
      : `/api/events/${eventId}/registrations/${selected.id}/attendees/${operationDraft.attendeeId}/substitution`;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientRequestId: requestId,
          firstName: operationDraft.firstName,
          lastName: operationDraft.lastName,
          email: operationDraft.email,
          phone: operationDraft.phone,
          reason: operationDraft.reason,
          ...(operationDraft.kind === "substitution" && /^\d{1,3}$/.test(operationDraft.age) ? { age: Number(operationDraft.age) } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(
          result.message
          ?? result.issues?.[0]?.message
          ?? "Unable to complete this registration operation.",
        );
      }
      const updated = result.registration as RegistrationRecord;
      setRegistrations((current) => current.map((record) => (
        record.id === updated.id ? updated : record
      )));
      setSelected(updated);
      const operationLabel = operationDraft.kind === "transfer"
        ? "Registration transfer"
        : "Attendee substitution";
      const deliveryMode = result.operation?.deliveryMode;
      const noticeDetail = deliveryMode === "EXTERNAL_EMAIL"
        ? " Notices were handed to the configured email delivery path."
        : deliveryMode === "DISABLED"
          ? " Notices were recorded as suppressed because delivery is disabled."
          : " Notices were captured locally without contacting an email provider.";
      setNotice(`${operationLabel} completed.${noticeDetail}`);
      setOperationDraft(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to complete this registration operation.",
      );
    } finally {
      setSaving(false);
    }
  }

  const formRecord = modal === "edit" ? selected : null;
  const operationAttendee = operationDraft?.attendeeId
    ? selected?.attendees.find((attendee) => attendee.id === operationDraft.attendeeId) ?? null
    : null;
  const canAddAttendee = Boolean(
    canEdit
    && selected
    && !selected.publicSubmission
    && (selected.status === "SUBMITTED" || selected.status === "CONFIRMED"),
  );

  return (
    <section className="page-stack">
      <PendingTeamsNotice canManage={canEdit} count={pendingTeamCount} eventId={eventId} usesTeams={pendingUsesTeams} />
      {/* The titled header (Start registration, Actions) is drawn by the page above this list (#1574). */}
      <div className="toolbar panel">
        <label className="search-field"><Search aria-hidden="true" size={18} /><span className="sr-only">Search people</span><input {...search.inputProps} placeholder={pageScoped ? "Search this page by name, email, team, or code" : "Search name, email, team, or code"} /></label>
        <label className="filter-field"><Filter aria-hidden="true" size={17} /><span className="sr-only">{pageScoped ? "Filter this page" : "Filter registrations"}</span><select value={filter} onChange={(event) => setFilter(event.target.value)}><option value="ALL">All records</option><option value="BALANCE">Balance due</option><option value="PAID">Paid in full</option><option value="DRAFT">Draft</option><option value="WAITING_APPROVAL">Pending approval</option><option value="WAITLISTED">Waitlisted</option><option value="CANCELLED">Cancelled</option></select></label>
      </div>
      {showToolbarClear && <div><button className="text-button" onClick={clearFilters} type="button">Clear filters</button></div>}
      {/* Advanced search, the location and the answer filters: filters that come after the simple search (#1747). */}
      {filtersAfterSearch}
      <div className={listStyles.countLine}>
        <span className="count-badge"><UsersRound aria-hidden="true" size={17} /> {expectedPeople} expected{pageScoped ? " on this page" : ""}{canEdit && pendingTeamCount > 0 && !locationId && !pageScoped ? ` · ${pendingTeamsLabel(pendingTeamCount, pendingUsesTeams)}` : ""}</span>
      <ListPager
        label="Registrations shown"
        noun={`${matchingPersonFilter ? "registrations with a matching person" : "registrations"}${pageScoped ? " on this page of the search results" : ""}`}
        nounOne={`${matchingPersonFilter ? "registration with a matching person" : "registration"}${pageScoped ? " on this page of the search results" : ""}`}
        announce={false}
        slice={{ from: visible.length === 0 ? 0 : 1, to: visible.length, total: visible.length, page: 1, pageCount: 1 }}
      />
      <SearchResultStatus message={query.trim() === "" ? "" : `${visible.length} of ${registrations.length} ${registrations.length === 1 ? "registration" : "registrations"} shown.`} />
      {orderText && <SortOrderNote>{orderText}</SortOrderNote>}
      </div>
      {/* Always shown, so "Select all" is findable before anything is ticked. */}
      {(canEmail || canBulk) && (selectedIds.size > 0 || visible.length > 0) && (
        <div className="panel selection-bar">
          <span role="status">
            {selectedIds.size > 0
              ? <><strong>{selectedIds.size}</strong> selected{visibleSelectedCount !== selectedIds.size ? ` · ${visibleSelectedCount} in this view` : ""}</>
              : `Tick registrations ${canEmail && canBulk ? "to email them or use bulk actions" : canEmail ? "to email them" : "to use bulk actions"}, or use Select all.`}
          </span>
          <div className="selection-bar-actions">
            {visibleSelectedCount < visible.length && (
              <button className="text-button" type="button" onClick={selectAllVisible}>Select all {visible.length} shown</button>
            )}
            {selectedIds.size > 0 && (
              <>
                <button className="text-button" type="button" onClick={() => setSelectedIds(new Set())}>Clear selection</button>
                {canEmail && <button className="secondary-button outline-action" type="button" onClick={() => setEmailingSelection(true)}><MailPlus aria-hidden="true" size={16} /> Email selected</button>}
                {canBulk && bulkActionsHref && <button className="text-button" type="button" onClick={openBulkActionsForSelected}>Bulk actions for selected</button>}
              </>
            )}
          </div>
        </div>
      )}
      <div className={`dense-rows ${listStyles.cardList}`}>
        {visible.map((registration) => (
          <div className="record-card-shell" key={registration.id}>
          {(canEmail || canBulk) && (
            <label className="record-select">
              <input
                checked={selectedIds.has(registration.id)}
                onChange={() => toggleSelected(registration.id)}
                type="checkbox"
              />
              <span className="sr-only">Select {registration.confirmationCode} for {canEmail && canBulk ? "email or bulk actions" : canEmail ? "email" : "bulk actions"}</span>
            </label>
          )}
          <button className={`interactive-record ${listStyles.card}`} type="button" onClick={() => openDetail(registration)}>
            <span className={listStyles.cardCopy}>
              <strong className={listStyles.cardTitle}>{registration.accountHolder.firstName} {registration.accountHolder.lastName}</strong>
              <small><ExactValue>{registration.confirmationCode}</ExactValue> · {registration.attendeeCount} {registration.attendeeCount === 1 ? "person" : "people"}{registration.location ? ` · ${registration.location.name}` : ""}</small>
              {registration.clubTeamLabel && <small><ExactValue>{registration.clubTeamLabel}</ExactValue></small>}
              <small>{registration.attendeeCount > 1 ? registration.attendees.slice(0, 2).map((attendee) => `${attendee.firstName} ${attendee.lastName}`).join(", ") + (registration.attendeeCount > 2 ? ` +${registration.attendeeCount - 2} more` : "") : registration.accountHolder.email || "No email on file"}</small>
              <small>{submittedCardText(registration.submittedAt, eventTimezone)}</small>
            </span>
            <span className={listStyles.chips}>
              {registration.attendees.some((attendee) => backgroundFlaggedAttendeeIds.includes(attendee.id)) && <BackgroundCheckBadge />}
              {emailSuppressions.registrations[registration.id] && (
                <span className="status-chip coral" title={suppressionExplanation(emailSuppressions.registrations[registration.id]!)}>
                  {suppressionLabel(emailSuppressions.registrations[registration.id]!)}
                </span>
              )}
              {announcementOptOuts[registration.id] && (
                <span className="status-chip gold" title={announcementOptOuts[registration.id] === "ALL" ? `Opted out of all ${productName} announcements. Confirmations, receipts and reminders still go.` : "Opted out of this event's announcements. Confirmations, receipts and reminders still go."}>
                  Announcements off
                </span>
              )}
              {registration.staffInvitation && <span className="status-chip purple">{staffGroupLabel[registration.staffInvitation.group]}</span>}
              <span className={`status-chip ${statusTone(registration)}`}>{statusLabel(registration)}</span>
              {moneyLabel(registration) && <span className="status-chip neutral">{moneyLabel(registration)}</span>}
            </span>
            <ChevronRight aria-hidden="true" className={listStyles.chevron} size={20} />
          </button>
          </div>
        ))}
      </div>
      {visible.length === 0 && (nothingYet
        ? <EmptyState
            action={{ label: "Start registration", href: `/events/${eventSlug}` }}
            actionClass="secondary-button"
            canCreate={canEdit}
            className="empty-state panel"
            hint="Registrations appear here once someone submits the public form."
            icon={<UsersRound aria-hidden="true" size={24} />}
            title="No registrations yet"
          >
            {canEdit && pendingUsesTeams && pendingTeamCount > 0 && !locationId && !pageScoped
              ? `No team is registered yet, but ${pendingTeamsLabel(pendingTeamCount)}. Use the Review them link above to confirm the club; a team becomes a registration then.`
              : canEdit && pendingTeamCount > 0 && !locationId && !pageScoped
                ? `No club is registered yet, but ${pendingTeamsLabel(pendingTeamCount, false)}. Use the Review them link above to confirm the club; it becomes a registration then.`
              : "Nobody has registered for this event. Registrations show up here as people submit the public form; staff can also register someone from the public page."}
          </EmptyState>
        : <NoMatchesState
            clear={clearAction}
            known={serverFiltered ? undefined : `The event has ${registrations.length} ${registrations.length === 1 ? "registration" : "registrations"}.`}
            noun="registrations"
            query={query.trim() || serverQuery}
          />)}

      {emailingSelection && (
        <SelectedAudienceDialog
          eventId={eventId}
          onClose={() => setEmailingSelection(false)}
          registrationIds={selectedIdList}
        />
      )}

      {modal && (
        <div className={`modal-backdrop ${listStyles.backdrop}`} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <section className={`modal-card ${listStyles.dialog}`} ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="registration-modal-title" tabIndex={-1}>
            <div className={`modal-head ${listStyles.dialogHead}`}>
              {/* Phone only (640px and under): the same close path as the X, so the unsaved-changes guard, the ?registration= cleanup and focus return all apply. */}
              <button className={`secondary-button ${listStyles.backButton}`} type="button" onClick={closeModal}><ArrowLeft aria-hidden="true" size={18} /> Back to results</button>
              <div className={listStyles.dialogTitle}>
                <p className="eyebrow">Registration</p>
                <h2 id="registration-modal-title">{modal === "edit" ? "Edit contact details" : `${selected?.accountHolder.firstName} ${selected?.accountHolder.lastName}`}</h2>
                {selected && <p className={listStyles.phoneMeta}><ExactValue>{selected.confirmationCode}</ExactValue> <span className={`status-chip ${statusTone(selected)}`}>{statusLabel(selected)}</span></p>}
              </div>
              <button className={`icon-button modal-close-button ${listStyles.closeX}`} type="button" onClick={closeModal} aria-label="Close dialog"><X aria-hidden="true" size={18} /></button>
            </div>

            {modal === "detail" && selected ? (
              <div className="detail-stack">
                {notice && <div className="inline-notice success" role="status">{notice}</div>}
                {notEmailedId === selected.id && (
                  <div className="inline-notice error" ref={notEmailedRef} role="alert" tabIndex={-1}>
                    No cancellation email was sent, so the registrant has not been told, and any note you typed has not reached them. Check in Communications that this event&apos;s email and its cancellation message are turned on, and that the registration has an email address.
                  </div>
                )}
                {error && <p className="form-error" role="alert">{error}</p>}
                {amending ? (
                  <RegistrationAmendmentEditor
                    eventId={eventId}
                    registration={selected}
                    onCancel={() => { setAmending(false); setError(""); }}
                    onSaved={(saved, message) => {
                      setRegistrations((current) => current.map((item) => item.id === saved.id ? saved : item));
                      setSelected(saved);
                      setAmending(false);
                      setNotice(message);
                    }}
                  />
                ) : operationDraft ? (
                  operationDraft.step === "details" ? (
                    <form className="form-stack registration-operation" onChange={edits.track("operation", { ignore: ["phone"] })} onSubmit={reviewRegistrationOperation} ref={edits.gone("operation", "operation:phone")}>
                      <div className="operation-step-heading">
                        <p className="eyebrow">Step 1 of 2 · Enter details</p>
                        <h3>{operationDraft.kind === "transfer" ? "Who should manage this registration now?" : `Who is replacing ${operationAttendee?.firstName ?? "this attendee"}?`}</h3>
                        <p>{operationDraft.kind === "transfer"
                          ? "A transfer changes the account holder and future contact destination for this same registration. It does not create a new registration."
                          : "A substitution replaces only this attendee’s identity on the existing attendee record. You will review every preserved item before confirming."}</p>
                      </div>
                      <div className="form-grid two-column">
                        <label>New first name<input name="firstName" required maxLength={80} defaultValue={operationDraft.firstName} /></label>
                        <label>New last name<input name="lastName" required maxLength={80} defaultValue={operationDraft.lastName} /></label>
                      </div>
                      <div className="form-grid two-column">
                        <label>{operationDraft.kind === "transfer" ? "New contact email" : "Replacement email (optional)"}<input name="email" type="email" required={operationDraft.kind === "transfer"} maxLength={160} defaultValue={operationDraft.email} /></label>
                        <label>New phone (optional)<PhoneInput label="New phone" name="phone" defaultValue={operationDraft.phone} onValueChange={(value) => edits.mark("operation:phone", !samePhoneNumber(value, operationDraft.phone))} showNow={phoneAttempt === "operation"} /></label>
                      </div>
                      {operationDraft.kind === "substitution" && (
                        <label>Age on the event&apos;s age date (team events only)<input name="age" inputMode="numeric" pattern="[0-9]{1,3}" maxLength={3} defaultValue={operationDraft.age} /></label>
                      )}
                      <label>Reason or staff note<textarea name="reason" rows={3} maxLength={500} defaultValue={operationDraft.reason} placeholder="Optional — saved with the immutable operation history" /></label>
                      <div className="inline-notice">
                        {operationDraft.kind === "transfer"
                          ? "The old contact’s active private links will be revoked. A replacement private link is issued only after the transfer commits."
                          : "Checked-in attendees cannot be substituted. This attendee is currently eligible because no active check-in is recorded."}
                      </div>
                      <div className="form-actions">
                        <button className="secondary-button" type="button" onClick={() => { setOperationDraft(null); setError(""); }}>Keep as is</button>
                        <button className="primary-button" type="submit">Review changes</button>
                      </div>
                    </form>
                  ) : (
                    <form className="form-stack registration-operation" onSubmit={confirmRegistrationOperation}>
                      <div className="operation-step-heading">
                        <p className="eyebrow">Step 2 of 2 · Review and confirm</p>
                        <h3>{operationDraft.kind === "transfer" ? "Confirm registration transfer" : "Confirm attendee substitution"}</h3>
                        <p>Read both columns and the “stays the same” list. Nothing changes until you choose the final confirm button.</p>
                      </div>
                      <div className="operation-review-grid">
                        <section className="operation-review-card">
                          <small>{operationDraft.kind === "transfer" ? "Current account holder" : "Current attendee"}</small>
                          <strong>{operationDraft.kind === "transfer" ? `${selected.accountHolder.firstName} ${selected.accountHolder.lastName}` : `${operationAttendee?.firstName ?? ""} ${operationAttendee?.lastName ?? ""}`}</strong>
                          <span>{operationDraft.kind === "transfer" ? selected.accountHolder.email || "No email" : operationAttendee?.email || "No email"}</span>
                          <span>{operationDraft.kind === "transfer" ? selected.accountHolder.phone || "No phone" : operationAttendee?.phone || "No phone"}</span>
                        </section>
                        <span className="operation-review-arrow" aria-hidden="true"><ArrowRightLeft size={22} /></span>
                        <section className="operation-review-card next">
                          <small>{operationDraft.kind === "transfer" ? "New account holder" : "Replacement attendee"}</small>
                          <strong>{operationDraft.firstName} {operationDraft.lastName}</strong>
                          <span>{operationDraft.email || "No email"}</span>
                          <span>{operationDraft.phone || "No phone"}</span>
                        </section>
                      </div>
                      <section className="preservation-panel">
                        <p className="eyebrow">What changes</p>
                        <ul>
                          {operationDraft.kind === "transfer" ? (
                            <>
                              <li>The registration’s account holder and future contact destination.</li>
                              <li>Old active private management links are revoked; new access is created only after commit.</li>
                            </>
                          ) : (
                            <>
                              <li>The person and current profile identity attached to attendee {operationAttendee?.position !== undefined ? `position ${operationAttendee.position + 1}` : ""}.</li>
                              <li>Notices go to the registration contact, prior attendee, and replacement when each has a distinct valid email.</li>
                            </>
                          )}
                        </ul>
                      </section>
                      <section className="preservation-panel unchanged">
                        <p className="eyebrow">What stays exactly the same</p>
                        {operationDraft.kind === "transfer" ? (
                          <ul>
                            <li>Registration ID, confirmation code {selected.confirmationCode}, and {registrationStatusWord(statusContext(selected)).toLowerCase()} status.</li>
                            <li>All {selected.attendeeCount} attendees, their positions, types, and form choices.</li>
                            <li>The immutable submitted form and order snapshot, <Money cents={selected.totalAmountCents} /> total, payments, refunds, and <Money cents={selected.balanceCents} /> balance.</li>
                            <li>Promo redemption, capacity reservations, and waitlist position.</li>
                          </ul>
                        ) : (
                          <ul>
                            <li>Attendee ID, position, {operationAttendee?.attendeeType.toLowerCase()} type, submitted answers, and capacity reservations.</li>
                            <li>Pricing and the immutable original form/order snapshot.</li>
                            <li>Registration contact, confirmation code {selected.confirmationCode}, status, total, payments, refunds, promo redemption, and waitlist position.</li>
                            <li>Every other attendee in the party.</li>
                          </ul>
                        )}
                      </section>
                      {operationDraft.reason && <p className="quiet-copy"><strong>Staff note:</strong> {operationDraft.reason}</p>}
                      <div className="form-actions">
                        <button className="secondary-button" type="button" disabled={saving} onClick={() => { setOperationDraft((current) => current ? { ...current, step: "details" } : current); setError(""); }}>Back to edit</button>
                        <button className="primary-button" type="submit" disabled={saving}>{saving ? "Committing…" : operationDraft.kind === "transfer" ? "Confirm transfer" : "Confirm substitution"}</button>
                      </div>
                    </form>
                  )
                ) : (
                  <>
                <div className="detail-grid"><span><small>Confirmation</small><strong translate="no">{selected.confirmationCode}</strong></span>{selected.location && <span><small>Location</small><strong>{selected.location.name}</strong></span>}{selected.clubTeamLabel && <span><small>Club / team</small><strong translate="no">{selected.clubTeamLabel}</strong></span>}<span><small>Status</small><strong className="status-word-value">{statusLabel(selected)}</strong></span>{selected.staffInvitation && <span><small>Group</small><strong>{staffGroupLabel[selected.staffInvitation.group]}</strong></span>}<span><small>Submitted</small><strong>{submittedDateTime(selected.submittedAt, eventTimezone)}</strong></span><span><small>Last updated</small><strong>{dateTime(selected.updatedAt, eventTimezone)}</strong></span><span><small>Total</small><strong><Money cents={selected.totalAmountCents} /></strong></span><span><small>Balance</small><strong><Money cents={selected.balanceCents} /></strong></span></div>
                <p className="quiet-copy">Times are shown in {eventTimezone}.</p>
                {selected.waitlistNote && <div className="inline-notice warning" role="note">Waitlist note{selected.waitlistNoteAt ? ` (as of ${dateTime(selected.waitlistNoteAt, eventTimezone)})` : ""}: {selected.waitlistNote}</div>}
                <div className="contact-card"><strong>Contact</strong><p>{selected.accountHolder.email || "No email"}</p><p>{selected.accountHolder.phone || "No phone"}</p>{announcementOptOuts[selected.id] && <p>{announcementOptOuts[selected.id] === "ALL" ? `Opted out of all ${productName} announcements.` : "Opted out of this event's announcements."} Confirmations, receipts and reminders still go.</p>}{emailSuppressions.registrations[selected.id] && <p className="inline-notice error" data-email-suppressed="contact" role="alert"><strong>{suppressionLabel(emailSuppressions.registrations[selected.id]!)}.</strong> {suppressionExplanation(emailSuppressions.registrations[selected.id]!)} Confirmations and receipts for this registration will not arrive; contact them another way.</p>}</div>
                {selected.publicSubmission && <div className="public-submission-detail">
                  <div><span className="status-chip green">Public form</span><strong>{selected.publicSubmission.formName}</strong><small>Version {selected.publicSubmission.versionNumber} · original submission retained{selected.publicSubmission.amendedAt ? ` · last amended ${dateTime(selected.publicSubmission.amendedAt, eventTimezone)}` : ""}</small></div>
                  {selectedPricing && <details open>
                    <summary>Saved promo discount</summary>
                    <dl>
                      <div><dt>Subtotal before discount</dt><dd><Money cents={selectedPricing.preDiscountSubtotalCents} /></dd></div>
                      <div><dt>Promo code</dt><dd>{selectedPricing.promoCode} · −<Money cents={selectedPricing.discountAmountCents} /></dd></div>
                      <div><dt>Discounted subtotal</dt><dd><Money cents={selectedPricing.subtotalCents} /></dd></div>
                      {selectedPricing.processingFeeCents > 0 && <div><dt>Card processing</dt><dd><Money cents={selectedPricing.processingFeeCents} /></dd></div>}
                      <div><dt>Recorded total</dt><dd><Money cents={selectedPricing.totalCents} /></dd></div>
                    </dl>
                  </details>}
                  <details open>
                    <summary>Registration answers</summary>
                    {Object.keys(selected.publicSubmission.responses).some((key) => !selectedSignatureKeys.has(key))
                      ? <dl>{Object.entries(selected.publicSubmission.responses).filter(([key]) => !selectedSignatureKeys.has(key)).map(([key, value]) => <div key={key}><dt>{selectedFieldLabels.get(key) ?? answerLabel(key)}</dt><dd>{answerValue(value)}</dd></div>)}</dl>
                      : <p className="quiet-copy">No registration-level answers were submitted.</p>}
                  </details>
                </div>}
                <div className="registration-attendee-list">
                  <div className="inline-heading"><p className="eyebrow">Attendees</p>{canAddAttendee && !addingAttendee && <button className="secondary-button" type="button" onClick={() => { setError(""); setPhoneAttempt(null); setAddingAttendee(true); }}><Plus aria-hidden="true" size={14} /> Add attendee</button>}</div>
                  {selected.attendees.map((attendee, attendeeIndex) => <article className="attendee-detail-card" key={attendee.id}>
                    <div className="attendee-summary">
                      <span>{attendee.firstName} {attendee.lastName}<small>{attendee.attendeeType.toLowerCase()} · {attendee.source === "PUBLIC_REGISTRATION" ? "Submitted on public form" : "Added by staff"}</small></span>
                      <span className="attendee-operation-actions">
                        {backgroundFlaggedAttendeeIds.includes(attendee.id) && <BackgroundCheckBadge />}
                        <span className={`status-chip ${attendee.checkedIn ? "green" : "purple"}`}>{attendee.checkedIn ? "Checked in" : "Expected"}</span>
                        {canEdit && !attendee.checkedIn && <button className="text-button" type="button" onClick={() => beginSubstitution(attendee.id)}><ArrowRightLeft aria-hidden="true" size={14} /> Substitute</button>}
                      </span>
                    </div>
                    {responsibleAdults[attendee.id] && (
                      <p className="quiet-copy" data-testid="responsible-adult">
                        {responsibleAdults[attendee.id]!.ageUnknown
                          ? "Age unknown: the event team will confirm whether a responsible adult is needed."
                          : responsibleAdults[attendee.id]!.adultName
                            ? <>Responsible adult: <strong translate="no">{responsibleAdults[attendee.id]!.adultName}</strong></>
                            : responsibleAdults[attendee.id]!.noneOfUs
                              ? "Responsible adult: none (the registrant chose “None of us”)."
                              : "Responsible adult: not recorded."}
                      </p>
                    )}
                    {canEdit && attendee.checkedIn && <p className="quiet-copy">Undo this attendee’s active check-in before a substitution can be reviewed.</p>}
                    <details open={selected.attendeeCount <= 5}>
                      <summary>{attendee.source === "PUBLIC_REGISTRATION" ? "Submitted choices and contact" : "Attendee details"}</summary>
                      {(attendee.email || attendee.phone || Object.keys(attendee.responses).length > 0 || canEdit)
                        ? <dl>
                            <div>
                              <dt>Email</dt>
                              <dd>
                                {editingAttendeeEmailId === attendee.id
                                  ? <form className="inline-edit-form" onChange={edits.track("attendeeEmail")} onSubmit={(event) => updateAttendeeEmail(event, attendee.id)} ref={edits.gone("attendeeEmail")}>
                                      <input name="email" type="email" defaultValue={attendee.email} autoFocus placeholder="attendee@example.com" />
                                      <button className="text-button" type="submit" disabled={savingAttendeeEmail}>{savingAttendeeEmail ? "Saving…" : "Save"}</button>
                                      <button className="text-button" type="button" onClick={() => { setEditingAttendeeEmailId(null); setError(""); }}>Cancel</button>
                                    </form>
                                  : <>
                                      {attendee.email || <span className="quiet-copy">Not provided</span>}
                                      {emailSuppressions.attendees[attendee.id] && <span className="status-chip gold" data-email-suppressed="attendee" title={suppressionExplanation(emailSuppressions.attendees[attendee.id]!)}>{suppressionLabel(emailSuppressions.attendees[attendee.id]!)}</span>}
                                      {canEdit && <button className="text-button" type="button" onClick={() => { setError(""); setEditingAttendeeEmailId(attendee.id); }}><PencilLine aria-hidden="true" size={14} /> Edit</button>}
                                    </>}
                              </dd>
                            </div>
                            {attendee.phone && <div><dt>Phone</dt><dd>{attendee.phone}</dd></div>}
                            {Object.entries(attendee.responses).filter(([key]) => !selectedSignatureKeys.has(key)).map(([key, value]) => <div key={`${attendeeIndex}_${key}`}><dt>{selectedFieldLabels.get(key) ?? answerLabel(key)}</dt><dd>{answerValue(value)}</dd></div>)}
                          </dl>
                        : <p className="quiet-copy">No additional attendee choices or contact details are recorded.</p>}
                    </details>
                  </article>)}
                </div>
                <section className="registration-related-panel" aria-labelledby="registration-payment-history">
                  <header>
                    <span><Banknote aria-hidden="true" size={17} /></span>
                    <div><p className="eyebrow">Finance</p><h3 id="registration-payment-history">Payment history</h3></div>
                    <strong>{selected.payments.length}</strong>
                  </header>
                  {selected.onlinePaymentUnavailable && <p className="quiet-copy"><span className="status-chip coral">Online payment unavailable</span> This registration has a balance due but no active published card-payment configuration, so the registrant&rsquo;s manage link can&rsquo;t take a card payment. Publish the form&rsquo;s payment step, or record payment another way below.</p>}
                  <div className="registration-related-list">
                    {selected.payments.map((payment) => <article key={payment.id}>
                      <div>
                        <strong><Money cents={payment.amountCents} /> · {paymentMethodLabel(payment.method)}</strong>
                        <small>{dateTime(payment.receivedAt, eventTimezone)}{payment.externalReference ? ` · ${payment.externalReference}` : ""}</small>
                      </div>
                      {payment.refundedCents > 0 && <span className="status-chip gold"><Money cents={payment.refundedCents} /> refunded</span>}
                      {payment.refunds.length > 0 && <details>
                        <summary>Refund details</summary>
                        <dl>{payment.refunds.map((refund) => <div key={refund.id}><dt>{dateTime(refund.createdAt, eventTimezone)}</dt><dd>−<Money cents={refund.amountCents} />{refund.reason ? ` · ${refund.reason}` : ""}</dd></div>)}</dl>
                      </details>}
                    </article>)}
                    {selected.payments.length === 0 && <p className="quiet-copy">No successful payments have been recorded.</p>}
                  </div>
                </section>
                <RegistrationCommunicationsPanel
                  key={`communications-${selected.id}`}
                  eventId={eventId}
                  registrationId={selected.id}
                  timeZone={eventTimezone}
                  refreshKey={timelineRefresh}
                  canResend={canEmail}
                  resendingMessageId={resendingMessageId}
                  onResend={resendConfirmationEmail}
                />
                {selected.publicSubmission && <RegistrationSignaturesPanel key={`signatures-${selected.id}`} eventId={eventId} registrationId={selected.id} timeZone={eventTimezone} attendeeNames={Object.fromEntries(selected.attendees.map((attendee) => [attendee.id, `${attendee.firstName} ${attendee.lastName}`.trim()]))} />}
                {selected.publicSubmission && <RegistrationFilesPanel key={`files-${selected.id}`} eventId={eventId} registrationId={selected.id} />}
                <RegistrationNotesTagsPanel eventId={eventId} subjectPath={`registrations/${selected.id}`} canManage={canEdit} />
                {selected.publicSubmission && <p className="quiet-copy">This registration came through a published form. Submitted attendees, choices, and pricing stay together as one auditable snapshot.</p>}
                {addingAttendee && <form className="form-stack inset-form" onChange={edits.track("addAttendee", { ignore: ["phone"] })} onSubmit={addAttendee} ref={edits.gone("addAttendee", "addAttendee:phone")}><div className="form-grid two-column"><label>First name<input name="firstName" required /></label><label>Last name<input name="lastName" required /></label></div><div className="form-grid two-column"><label>Email<input name="email" type="email" /></label><label>Phone<PhoneInput label="Phone" name="phone" onValueChange={(value) => edits.mark("addAttendee:phone", value.trim() !== "")} showNow={phoneAttempt === "add"} /></label></div><label>Attendee type<select name="attendeeType" defaultValue="ATTENDEE"><option value="ATTENDEE">Attendee</option><option value="WORKER">Event worker</option><option value="CHILD">Child</option></select></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="form-actions"><button className="secondary-button" type="button" onClick={() => { setAddingAttendee(false); setPhoneAttempt(null); setError(""); }}>Cancel</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Adding…" : "Add attendee"}</button></div></form>}
                {canEdit && !addingAttendee && (
                  <>
                    <div className="registration-management-actions">
                      {selected.publicSubmission?.rosterEnabled && <button className="primary-button" type="button" onClick={() => { setError(""); setNotice(""); setAmending(true); }}><PencilLine aria-hidden="true" size={17} /> Edit choices & attendees</button>}
                      {selected.publicSubmission && <a className="secondary-button" download href={`/api/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(selected.id)}/pdf`}><Download aria-hidden="true" size={17} /> Download registration PDF</a>}
                      <button className="secondary-button" type="button" onClick={() => { setError(""); setNotice(""); setPhoneAttempt(null); setModal("edit"); }}><UserRoundPen aria-hidden="true" size={17} /> Edit contact</button>
                      <button className="secondary-button" type="button" onClick={beginTransfer}><ArrowRightLeft aria-hidden="true" size={17} /> Transfer registration</button>
                      {(selected.status === "SUBMITTED" || selected.status === "CONFIRMED") && waitlistEnabled && <button className="secondary-button" type="button" onClick={() => { setError(""); setNotice(""); setLifecycleAction("waitlist"); }}><ListPlus aria-hidden="true" size={17} /> Move to waitlist</button>}
                      {selected.status === "WAITLISTED" && <button className={lifecycleActionButtonClass(Boolean(selected.publicSubmission?.rosterEnabled))} type="button" onClick={() => { setError(""); setNotice(""); setLifecycleAction("promote"); }}><UserCheck aria-hidden="true" size={17} /> Promote</button>}
                      {selected.status === "CANCELLED" && <button className={lifecycleActionButtonClass(Boolean(selected.publicSubmission?.rosterEnabled))} type="button" onClick={() => { setError(""); setNotice(""); setLifecycleAction("reactivate"); }}><RotateCcw aria-hidden="true" size={17} /> Reactivate</button>}
                    </div>
                    <p className="quiet-copy">Status changes use the actions above so capacity, room limits, waitlist position, payments, and the audit history stay correct.</p>
                    {selected.status !== "CANCELLED" && (
                      <DangerZone className="registration-danger-zone" heading="Cancel this registration">
                        <DangerZoneItem title={`Cancel ${selected.accountHolder.firstName} ${selected.accountHolder.lastName}'s registration`}>
                          <p>Releases the capacity held by {attendeeCountPhrase(selected.attendeeCount)}. The registration stays in your records, and payment history is preserved.</p>
                          <button className="secondary-button danger-outline-button" type="button" onClick={() => { setError(""); setNotice(""); setLifecycleAction("cancel"); }}><Ban aria-hidden="true" size={17} /> Cancel registration…</button>
                        </DangerZoneItem>
                      </DangerZone>
                    )}
                  </>
                )}
                {lifecycleAction && (
                  <ConfirmDialog
                    busy={saving}
                    busyLabel="Updating…"
                    cancelLabel="Keep as is"
                    confirmLabel={`${registrationLifecycleLabel(lifecycleAction, `${selected.accountHolder.firstName} ${selected.accountHolder.lastName}`)}${overLimits.length > 0 ? " anyway" : ""}`}
                    destructive={lifecycleAction === "cancel"}
                    error={error}
                    onCancel={() => { setLifecycleAction(null); setLimitWarning(null); setError(""); }}
                    onConfirm={() => void updateLifecycle()}
                    open
                    title={lifecycleAction === "cancel" ? `${registrationLifecycleLabel("cancel", `${selected.accountHolder.firstName} ${selected.accountHolder.lastName}`)}?` : lifecycleCopy[lifecycleAction].title}
                  >
                    <div className="form-stack">
                      <p className="eyebrow">{lifecycleCopy[lifecycleAction].eyebrow}</p>
                      <p>{lifecycleCopy[lifecycleAction].detail}</p>
                      {lifecycleAction === "cancel" && <p className="confirm-scope">This releases the space held by <strong>{attendeeCountPhrase(selected.attendeeCount)}</strong> ({selected.confirmationCode}).</p>}
                      {lifecycleAction === "cancel" && selected.attendees.some((attendee) => attendee.checkedIn) && <div className="inline-notice" role="note">Already checked in. Cancelling does not undo the check-in.</div>}
                      {overLimits.length > 0 && (
                        <div className="inline-notice error" ref={limitWarningRef} role="alert" tabIndex={-1}>
                          <strong>This goes over a limit.</strong>
                          <ul>{overLimits.map((line) => <li key={line}>{line}</li>)}</ul>
                        </div>
                      )}
                      <label>{lifecycleAction === "cancel" ? "Note to the registrant" : "Reason or staff note"} <textarea name="reason" rows={3} maxLength={500} placeholder={lifecycleAction === "cancel" ? "Optional" : "Optional — saved in the event audit history"} aria-describedby={lifecycleAction === "cancel" ? "cancel-note-help" : undefined} onChange={(event) => { lifecycleReasonRef.current = event.target.value; edits.mark("lifecycleNote", event.target.value.trim() !== ""); }} /></label>
                      {lifecycleAction === "cancel" && <p className="field-help" id="cancel-note-help" style={{ margin: "4px 0 0" }}>Emailed to the registrant with the cancellation notice, and saved in the event’s audit history.</p>}
                    </div>
                  </ConfirmDialog>
                )}
                  </>
                )}
              </div>
            ) : (
              <form className="form-stack" onChange={edits.track("editContact", { ignore: ["phone"] })} onSubmit={saveRegistration} ref={edits.gone("editContact", "editContact:phone")}>
                <div className="form-grid two-column"><label>First name<input name="firstName" required defaultValue={formRecord?.accountHolder.firstName} /></label><label>Last name<input name="lastName" required defaultValue={formRecord?.accountHolder.lastName} /></label></div>
                <div className="form-grid two-column"><label>Email<input name="email" type="email" defaultValue={formRecord?.accountHolder.email} /></label><label>Phone<PhoneInput label="Phone" name="phone" defaultValue={formRecord?.accountHolder.phone} onValueChange={(value) => edits.mark("editContact:phone", !samePhoneNumber(value, formRecord?.accountHolder.phone ?? ""))} stored={formRecord?.accountHolder.phone} showNow={phoneAttempt === "edit"} /></label></div>
                {formRecord && !formRecord.publicSubmission && formRecord.attendeeCount === 1 && <label>Attendee type<select name="attendeeType" defaultValue={formRecord.attendeeType}><option value="ATTENDEE">Attendee</option><option value="WORKER">Event worker</option><option value="CHILD">Child</option></select></label>}
                <p className="quiet-copy">This screen updates contact details only. Use the clearly named registration actions to change status, and Finance to record payments or refunds.</p>
                {error && <p className="form-error" role="alert">{error}</p>}
                <div className="form-actions"><button className="secondary-button" type="button" onClick={() => { setError(""); setPhoneAttempt(null); setModal("detail"); }}>Back</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Save contact"}</button></div>
              </form>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
