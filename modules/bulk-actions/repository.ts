import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import type { EventPermission } from "@/modules/access/permissions";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  BULK_ACTION_CATALOG,
  BULK_BASE_PERMISSION,
  BULK_RECORD_UNIT,
  FINISHED_SNAPSHOT_KEEP_HOURS,
  PREVIEWS_PER_USER_MAX,
  BulkActionError,
  EXPORT_FIELDS,
  auditParams,
  completedLabel,
  messageSkipReason,
  messageTemplateKey,
  NOT_COMPLETED_LIST_MAX,
  APPLYING_STALE_MINUTES,
  PREVIEW_TTL_MINUTES,
  auditQueryString,
  canonicalBulkQuery,
  describeQueryFilters,
  exportFieldSpec,
  idempotencyKeySchema,
  isExpired,
  missingForAction,
  paramsFromStored,
  parseBulkParams,
  parseBulkActionKey,
  permissionsUsed,
  reasonLabel,
  storedParams,
  tallyOutcomes,
  type BulkActionKey,
  type BulkActionOutcomeKey,
  type BulkActionParams,
  type BulkReasonCode,
  type ExportFieldKey,
  type OutcomeCounts,
  type SnapshotEntry,
  type StoredParams,
  isRegistrationRequestAction,
} from "@/modules/bulk-actions/domain";
import { getSelectedAudiencePreview } from "@/modules/communications/messaging-repository";
import { selectedAudienceTemplateLabels } from "@/modules/communications/selected-audience-templates";
import { attendeeBalanceCents } from "@/modules/registrations/finance-view";
import { registrationMoneyStatus } from "@/modules/registrations/status-words";
import { enumerateOperationsRegistrationIds } from "@/modules/registrations/operations-search-repository";
import { toCsv } from "@/modules/reporting/csv";
import { applyRegistrationTag, listActiveTags, listTags, removeRegistrationTag, TagConfigurationError } from "@/modules/tags/repository";

/**
 * Reviewed bulk actions over registrations, the database half (#182).
 *
 * Preview, then explicit confirm with an idempotency key, then apply with one outcome per record, with an audit trail.
 * Every function takes the signed-in person's own permissions for ONE event, built by the server and never read from the
 * request. A preview is not a grant: confirming re-checks the permissions, the action, the tag and the search, and
 * applies only to records that still match and have not changed since the preview.
 *
 * An action is a handler in `HANDLERS`. The framework owns everything else, so adding an action later is a new key in
 * the domain catalog and a new handler here, not a new endpoint or a generic field update.
 */

export type BulkActionViewer = { eventId: string; userId: string; permissions: readonly EventPermission[] };

type Db = ReturnType<typeof getPrisma>;

/* ---------- handlers ---------- */

type RecordOutcome = { registrationId: string; outcome: BulkActionOutcomeKey; reason?: BulkReasonCode };
type ExportFile = { body: string };
/** Where a handler reports each record as it is reached. `owns` is one cheap read saying whether this run is still the one applying; `save` writes what is pending. */
type OutcomeSink = { push(row: RecordOutcome): void; owns(): Promise<boolean>; save(): Promise<void> };
/** How often the tag loop saves its progress. Ownership of the run is checked before every write. */
const CHECKPOINT_EVERY = 25;
type PreviewSkip = { id: string; reason: BulkReasonCode };

type ActionHandler = {
  /** A handler that only reads: a record changed since the preview is still read as it is now, not left out. */
  readOnly?: boolean;
  /** Whole-run conditions, checked at preview and again at confirm. Throws a refusal; changes nothing. */
  assertReady(viewer: BulkActionViewer, params: BulkActionParams): Promise<{ proposed: string }>;
  /** Candidates the action would skip right now, shown in the preview. */
  skipsFor(eventId: string, params: BulkActionParams, ids: readonly string[]): Promise<PreviewSkip[]>;
  /** Apply to records that passed the apply-time checks. One record failing never stops the rest. */
  /** Called when the run could not record its outcomes after `apply` ran: undo anything `apply` left that could act later. */
  cleanup?(input: { eventId: string; runId: string; actorUserId: string }): Promise<void>;
  apply(input: { eventId: string; actorUserId: string; runId: string; params: BulkActionParams; ids: readonly string[]; /** Each record's outcome is pushed here as it is reached, so a throw part-way keeps what was done. */ sink: OutcomeSink }): Promise<{ file?: ExportFile; exportRowCount?: number }>;
};

async function requireTag(eventId: string, tagId: string, applying: boolean) {
  // Both lists leave out recognition tags. Applying needs an active tag; removing works for an inactive one too, as it does
  // for a single registration, so a retired tag can still be cleaned off. A deleted tag is in neither list.
  const tag = (await (applying ? listActiveTags(eventId) : listTags(eventId))).find((candidate) => candidate.id === tagId);
  if (!tag) throw new BulkActionError("TAG_UNAVAILABLE", "That tag is no longer available. Choose another tag and preview again.", 409);
  return tag;
}

/** One-tag check made before each write: same rules as `requireTag`, without loading the whole tag list. */
async function tagUsable(eventId: string, tagId: string, applying: boolean) {
  const tag = await getPrisma().eventTag.findFirst({
    where: { id: tagId, eventId, recognitionItem: null, ...(applying ? { isActive: true } : {}) },
    select: { id: true },
  });
  return tag !== null;
}

const tagHandler: ActionHandler = {
  async assertReady(viewer, params) {
    if (params.action !== "APPLY_TAG" && params.action !== "REMOVE_TAG") throw new BulkActionError("INVALID_REQUEST", "Choose a tag.");
    const tag = await requireTag(viewer.eventId, params.tagId, params.action === "APPLY_TAG");
    return { proposed: params.action === "APPLY_TAG" ? `Apply the tag "${tag.name}"` : `Remove the tag "${tag.name}"` };
  },
  async skipsFor(eventId, params, ids) {
    if (params.action !== "APPLY_TAG" && params.action !== "REMOVE_TAG") return [];
    const have = await activeAssignments(getPrisma(), eventId, params.tagId, ids);
    return ids.filter((id) => (params.action === "APPLY_TAG" ? have.has(id) : !have.has(id)))
      .map((id) => ({ id, reason: (params.action === "APPLY_TAG" ? "ALREADY_APPLIED" : "NOT_APPLIED") as BulkReasonCode }));
  },
  async apply({ eventId, actorUserId, runId, params, ids, sink }) {
    if (params.action !== "APPLY_TAG" && params.action !== "REMOVE_TAG") return {};
    const have = await activeAssignments(getPrisma(), eventId, params.tagId, ids);
    const outcomes = sink;
    for (const [index, registrationId] of ids.entries()) {
      // Save progress now and then.
      if (index > 0 && index % CHECKPOINT_EVERY === 0) await sink.save();
      const applying = params.action === "APPLY_TAG";
      if (applying === have.has(registrationId)) {
        outcomes.push({ registrationId, outcome: "SKIPPED", reason: applying ? "ALREADY_APPLIED" : "NOT_APPLIED" });
        continue;
      }
      // Before each write, stop at once if the run was ended by someone else (a recovery after a long stall).
      if (!(await sink.owns())) return {};
      // The tag is checked again before each write, so one retired or deleted part-way stops the rest at once.
      try {
        if (!(await tagUsable(eventId, params.tagId, applying))) {
          for (const rest of ids.slice(index)) outcomes.push({ registrationId: rest, outcome: "FAILED", reason: "TAG_UNAVAILABLE" });
          return {};
        }
      } catch (error) {
        logError("A bulk tag check failed for one registration", error, { runId });
        outcomes.push({ registrationId, outcome: "FAILED", reason: "WRITE_FAILED" });
        continue;
      }
      try {
        // The tag service writes the change and its own audit row, linked to this run by the correlation id.
        if (applying) await applyRegistrationTag(eventId, registrationId, params.tagId, actorUserId, { correlationId: runId });
        else await removeRegistrationTag(eventId, registrationId, params.tagId, actorUserId, { correlationId: runId });
        outcomes.push({ registrationId, outcome: "COMPLETED" });
      } catch (error) {
        // Someone removed it between the read and the write: nothing left to do, not a failure.
        if (!applying && error instanceof TagConfigurationError && error.code === "NOT_FOUND") {
          outcomes.push({ registrationId, outcome: "SKIPPED", reason: "NOT_APPLIED" });
          continue;
        }
        logError("A bulk tag change failed for one registration", error, { runId });
        outcomes.push({ registrationId, outcome: "FAILED", reason: "WRITE_FAILED" });
      }
    }
    return {};
  },
};

async function activeAssignments(prisma: Db, eventId: string, tagId: string, ids: readonly string[]) {
  const rows = await prisma.registrationTagAssignment.findMany({
    where: { eventId, tagId, removedAt: null, registrationId: { in: [...ids] } },
    select: { registrationId: true },
  });
  return new Set(rows.map((row) => row.registrationId));
}

function moneyToCents(value: { toString(): string } | number) {
  return Math.round(Number(value) * 100);
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

const exportHandler: ActionHandler = {
  readOnly: true,
  async assertReady(_viewer, params) {
    if (params.action !== "EXPORT_FIELDS") throw new BulkActionError("INVALID_REQUEST", "Choose the fields to export.");
    const labels = params.fields.map((key) => exportFieldSpec(key)?.label ?? key);
    return { proposed: `Create a CSV file with: ${labels.join(", ")}` };
  },
  async skipsFor() {
    return [];
  },
  async apply({ eventId, params, ids, sink }) {
    if (params.action !== "EXPORT_FIELDS") return {};
    const fields = params.fields;
    const wants = (key: ExportFieldKey) => fields.includes(key);
    const needsContact = wants("contactName") || wants("contactEmail") || wants("contactPhone");
    const needsMoney = wants("balance") || wants("paymentState");
    // Only what the chosen fields need is read: a field that was not asked for is never loaded.
    const rows = await getPrisma().registration.findMany({
      where: { eventId, id: { in: [...ids] } },
      select: {
        id: true,
        ...(wants("code") ? { confirmationCode: true } : {}),
        ...(wants("status") ? { status: true } : {}),
        ...(wants("submittedAt") ? { submittedAt: true } : {}),
        ...(wants("attendeeCount") ? { _count: { select: { attendees: true } } } : {}),
        ...(needsContact ? { contactSnapshot: true, accountHolderPerson: { select: { firstName: true, lastName: true, normalizedEmail: true, phone: true } } } : {}),
        ...(wants("tags") ? { tagAssignments: { where: { removedAt: null, tag: { recognitionItem: null } }, select: { tag: { select: { name: true } } } } } : {}),
        // Money counts what the finance views count: succeeded payments less succeeded refunds only.
        ...(needsMoney ? {
          totalAmount: true,
          event: { select: { billingMode: true } },
          groupRegistration: { select: { id: true } },
          payments: { where: { status: "SUCCEEDED" as const }, select: { amount: true, refunds: { where: { status: "SUCCEEDED" as const }, select: { amount: true } } } },
        } : {}),
      },
    });
    // Which columns were read depends on the chosen fields, so the row is typed by what each field reads.
    type Row = {
      id: string;
      confirmationCode: string;
      status: string;
      submittedAt: Date | null;
      _count: { attendees: number };
      contactSnapshot: unknown;
      accountHolderPerson?: { firstName: string; lastName: string; normalizedEmail: string | null; phone: string | null };
      tagAssignments: Array<{ tag: { name: string } }>;
      totalAmount: { toString(): string };
      event?: { billingMode: string };
      groupRegistration?: { id: string } | null;
      payments: Array<{ amount: { toString(): string }; refunds: Array<{ amount: { toString(): string } }> }>;
    };
    const byId = new Map<string, Row>((rows as unknown as Row[]).map((row) => [row.id, row]));
    const header = fields.map((key) => exportFieldSpec(key)?.label ?? key);
    const body: Array<Array<string | number>> = [];
    const outcomes: RecordOutcome[] = [];
    for (const registrationId of ids) {
      const row = byId.get(registrationId);
      if (!row) {
        outcomes.push({ registrationId, outcome: "OBSOLETE", reason: "NO_LONGER_MATCHES" });
        continue;
      }
      const snapshot = row.contactSnapshot && typeof row.contactSnapshot === "object" && !Array.isArray(row.contactSnapshot) ? row.contactSnapshot as Record<string, unknown> : {};
      const person = row.accountHolderPerson;
      const paidCents = needsMoney
        ? row.payments.reduce((sum, payment) => sum + moneyToCents(payment.amount) - payment.refunds.reduce((refunded, refund) => refunded + moneyToCents(refund.amount), 0), 0)
        : 0;
      const totalCents = needsMoney ? moneyToCents(row.totalAmount) : 0;
      const deferredBilling = row.event?.billingMode === "DEFERRED_ORGANIZATION_INVOICE";
      // A church- or organization-billed registration owes nothing online, so its balance is $0 (the same rule as the lists).
      const balanceCents = attendeeBalanceCents({ balanceCents: Math.max(totalCents - paidCents, 0), isDeferredOrganizationBilling: deferredBilling });
      const cell = (key: ExportFieldKey): string | number => {
        switch (key) {
          case "code": return row.confirmationCode;
          case "status": return row.status;
          case "attendeeCount": return row._count.attendees;
          case "submittedAt": return row.submittedAt ? row.submittedAt.toISOString() : "";
          case "contactName": return formatPersonName({ firstName: text(snapshot.firstName) || person?.firstName, lastName: text(snapshot.lastName) || person?.lastName });
          case "contactEmail": return text(snapshot.email) || person?.normalizedEmail || "";
          case "contactPhone": return text(snapshot.phone) || person?.phone || "";
          case "tags": return row.tagAssignments.map((assignment) => assignment.tag.name).sort().join("; ");
          case "balance": return (balanceCents / 100).toFixed(2);
          // The existing finance words: "Balance due", "Paid in full", "No charge", "Billed to church".
          case "paymentState": return registrationMoneyStatus({ totalCents, balanceCents, deferredBilling, isGroup: Boolean(row.groupRegistration), audience: "staff" });
        }
      };
      // toCsv guards a cell that starts with = + - @ or a control character, so a typed name cannot run as a formula.
      body.push(fields.map(cell));
      outcomes.push({ registrationId, outcome: "COMPLETED" });
    }
    const file: ExportFile = { body: toCsv([header, ...body]) };
    // The file exists only once every row is built, so the outcomes are recorded together with it.
    for (const row of outcomes) sink.push(row);
    return { file, exportRowCount: body.length };
  },
};

/**
 * Queue a message for approval, or request missing information (which is the announcement template with the request as its
 * text). Confirming only QUEUES: it never calls the selected-registration send and never writes the message outbox. A person
 * with communications access sends it later from the approval step (`message-approvals.ts`).
 */
function messageText(params: BulkActionParams) {
  if (params.action === "QUEUE_MESSAGE") return { title: params.announcementTitle, body: params.announcementBody };
  if (params.action === "REQUEST_INFORMATION") return { title: params.title, body: params.details };
  return { title: "", body: "" };
}

const messageHandler: ActionHandler = {
  async assertReady(viewer, params) {
    const templateKey = messageTemplateKey(params);
    if (!templateKey) throw new BulkActionError("INVALID_REQUEST", "Choose which message to queue.");
    // The same readiness the selected-registration send checks, read without any recipients.
    const state = await getSelectedAudiencePreview(viewer.eventId, templateKey, [], { registrationRequest: isRegistrationRequestAction(params.action) });
    if (!state.templatePublished) throw new BulkActionError("INVALID_REQUEST", `The ${selectedAudienceTemplateLabels[templateKey]} template has not been published for this event. Write and publish it in Communications, then preview again.`, 409);
    if (state.attachmentProblem) throw new BulkActionError("INVALID_REQUEST", state.attachmentProblem, 409);
    const label = selectedAudienceTemplateLabels[templateKey];
    const proposed = params.action === "REQUEST_INFORMATION"
      ? `Request missing information: "${params.title}"`
      : templateKey === "EVENT_ANNOUNCEMENT" ? `Queue the ${label.toLowerCase()} "${messageText(params).title}" for approval` : `Queue the ${label.toLowerCase()} for approval`;
    return { proposed };
  },
  async skipsFor(eventId, params, ids) {
    const templateKey = messageTemplateKey(params);
    if (!templateKey || ids.length === 0) return [];
    const preview = await getSelectedAudiencePreview(eventId, templateKey, ids, { registrationRequest: isRegistrationRequestAction(params.action) });
    return preview.skipped.map((skip) => ({ id: skip.registrationId, reason: messageSkipReason(skip.code) }));
  },
  async cleanup({ eventId, runId, actorUserId }) {
    // Only a message still waiting is removed; one that was already acted on is left alone.
    const removed = await getPrisma().bulkMessageApproval.deleteMany({ where: { runId, eventId, status: "PENDING_APPROVAL" } });
    if (removed.count > 0) {
      await writeAuditLog({
        eventId,
        actorUserId,
        action: "BULK_MESSAGE_WITHDRAWN",
        entityType: "BulkActionRun",
        entityId: runId,
        correlationId: runId,
        summary: "Queued message removed: the bulk action did not finish.",
        metadata: { runId, actorUserId } as Prisma.InputJsonValue,
      });
    }
  },
  async apply({ eventId, actorUserId, runId, params, ids, sink }) {
    const templateKey = messageTemplateKey(params);
    if (!templateKey || ids.length === 0) return {};
    const prisma = getPrisma();
    const preview = await getSelectedAudiencePreview(eventId, templateKey, ids, { registrationRequest: isRegistrationRequestAction(params.action) });
    const included = preview.recipients.map((recipient) => recipient.registrationId);
    const skipped = new Map(preview.skipped.map((skip) => [skip.registrationId, messageSkipReason(skip.code)]));
    const sendable = preview.templatePublished && !preview.attachmentProblem;
    const includedSet = new Set(included);
    const queueable = sendable && included.length > 0;
    // The approval and its audit row are one transaction, written before any outcome is recorded. If the run then fails to
    // record its outcomes, `cleanup` removes the approval, so a message nobody was told about is never left to approve.
    if (queueable) {
      const text = messageText(params);
      const approvalId = randomUUID();
      try {
        await prisma.$transaction(async (tx) => {
          // One run, one approval: the run id is unique. This row is all that confirming leaves behind; nothing is sent.
          await tx.bulkMessageApproval.create({
            data: {
              id: approvalId,
              eventId,
              runId,
              action: params.action,
              templateKey,
              announcementTitle: templateKey === "EVENT_ANNOUNCEMENT" ? text.title : null,
              announcementBody: templateKey === "EVENT_ANNOUNCEMENT" ? text.body : null,
              registrationIds: included as Prisma.InputJsonValue,
              queuedCount: included.length,
              status: "PENDING_APPROVAL",
              queuedByUserId: actorUserId,
            },
          });
          await writeAuditLog({
            eventId,
            actorUserId,
            action: "BULK_MESSAGE_QUEUED",
            entityType: "BulkMessageApproval",
            entityId: approvalId,
            correlationId: runId,
            summary: `Queued a bulk message for approval (${selectedAudienceTemplateLabels[templateKey]}) for ${included.length} ${BULK_RECORD_UNIT}. Nothing was sent.`,
            metadata: { action: params.action, templateKey, runId, queuedCount: included.length, skippedCount: ids.length - included.length, actorUserId } as Prisma.InputJsonValue,
          }, tx);
        });
      } catch (error) {
        // Already queued for this run: keep the one that exists.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    // Nothing is awaited after this point, so the outcomes always match the approval.
    for (const registrationId of ids) {
      if (includedSet.has(registrationId) && sendable) sink.push({ registrationId, outcome: "COMPLETED" });
      else sink.push({ registrationId, outcome: skipped.has(registrationId) ? "SKIPPED" : "FAILED", reason: skipped.get(registrationId) ?? "NOT_QUEUED" });
    }
    return {};
  },
};

/** One handler per action key. The type makes a missing handler a compile error. */
const HANDLERS: Record<BulkActionKey, ActionHandler> = {
  APPLY_TAG: tagHandler,
  REMOVE_TAG: tagHandler,
  EXPORT_FIELDS: exportHandler,
  QUEUE_MESSAGE: messageHandler,
  REQUEST_INFORMATION: messageHandler,
};

/* ---------- shapes ---------- */

export type BulkPreview = {
  runId: string;
  action: BulkActionKey;
  actionLabel: string;
  recordUnit: string;
  scope: { kind: "FILTER" | "SELECTED"; filters: string[]; notInScopeCount: number };
  candidateCount: number;
  /** Candidates the action would change. */
  willChangeCount: number;
  exclusions: Array<{ reason: BulkReasonCode; label: string; count: number; sampleCodes: string[] }>;
  proposedChange: string;
  permissionsUsed: string[];
  createsFile: boolean;
  /** Personal fields in an export, named, so the preview can say the file holds personal data. */
  personalFields: string[];
  effect: string;
  expiresAt: string;
};

export type BulkSummary = {
  runId: string;
  action: BulkActionKey;
  actionLabel: string;
  status: "PREVIEWED" | "APPLYING" | "APPLIED" | "EXPIRED";
  /** What a COMPLETED record means for this action: "Queued for approval" for a message, so it is never read as sent. */
  completedLabel: string;
  scope: { kind: "FILTER" | "SELECTED"; filters: string[] };
  recordUnit: string;
  candidateCount: number;
  counts: OutcomeCounts;
  exportRowCount: number | null;
  notCompleted: Array<{ confirmationCode: string; outcome: BulkActionOutcomeKey; reason: string }>;
  notCompletedTotal: number;
  replayed: boolean;
  completedAt: string | null;
};

export type BulkConfirmResult = { summary: BulkSummary; file: ExportFile | null };

/* ---------- helpers ---------- */

export function runFingerprint(input: { action: BulkActionKey; params: StoredParams; queryString: string; scopeKind: "FILTER" | "SELECTED"; selectedIds: readonly string[] | null; snapshot: readonly SnapshotEntry[] }) {
  const params = "fields" in input.params ? { fields: input.params.fields }
    : "tagId" in input.params ? { tagId: input.params.tagId }
    : "details" in input.params ? { title: input.params.title, details: input.params.details }
    : { templateKey: input.params.templateKey, announcementTitle: input.params.announcementTitle, announcementBody: input.params.announcementBody };
  return createHash("sha256").update(JSON.stringify({ a: input.action, p: params, q: input.queryString, k: input.scopeKind, s: input.selectedIds, r: input.snapshot })).digest("hex");
}


function parseSnapshot(value: unknown): SnapshotEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => (entry && typeof entry === "object" && typeof (entry as SnapshotEntry).id === "string" && typeof (entry as SnapshotEntry).v === "string" ? [{ id: (entry as SnapshotEntry).id, v: (entry as SnapshotEntry).v }] : []));
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError ? error.code === "P2002" : typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "P2002";
}

function denied(missing: string[]) {
  return new BulkActionError("PERMISSION_DENIED", `Your event role doesn't include ${missing.join(", ")}. Ask your event administrator if you need access.`, 403);
}

function requireBulkAccess(viewer: BulkActionViewer, params: BulkActionParams) {
  const missing = missingForAction(params, viewer.permissions);
  if (missing.length > 0) throw denied(missing);
}

/** The refusal for an action key outside the allowlist. */
export function refuseUnknownAction(raw: unknown): BulkActionKey {
  const parsed = parseBulkActionKey(raw);
  if (!parsed.ok) throw new BulkActionError("RESTRICTED_ACTION", parsed.message, 422);
  return parsed.key;
}

const SKIP_SAMPLE = 20;

/** What an expired preview keeps: no typed search text and no list of records, only the counts and the fingerprint. */
function expiredData(queryString: string) {
  return { status: "EXPIRED" as const, queryString: auditQueryString(queryString), snapshot: [] as Prisma.InputJsonValue, selectedIds: Prisma.JsonNull };
}

/** One person holds at most `PREVIEWS_PER_USER_MAX` waiting previews per event: a new one expires the oldest past that. */
async function makeRoomForPreview(prisma: Db, eventId: string, userId: string, now: Date) {
  const held = await prisma.bulkActionRun.findMany({
    where: { eventId, actorUserId: userId, status: "PREVIEWED", expiresAt: { gt: now } },
    orderBy: { previewedAt: "asc" },
    select: { id: true, queryString: true },
    take: PREVIEWS_PER_USER_MAX + 50,
  });
  const surplus = held.length - (PREVIEWS_PER_USER_MAX - 1);
  if (surplus <= 0) return;
  for (const row of held.slice(0, surplus)) {
    await prisma.bulkActionRun.updateMany({ where: { id: row.id, eventId, actorUserId: userId, status: "PREVIEWED" }, data: expiredData(row.queryString) });
  }
}

/* ---------- preview ---------- */

export async function createBulkPreview(
  viewer: BulkActionViewer,
  input: { action: unknown; params: unknown; query: string; selectedIds?: readonly string[] | null },
  options: { now?: Date } = {},
): Promise<BulkPreview> {
  const now = options.now ?? new Date();
  if (!viewer.permissions.includes(BULK_BASE_PERMISSION)) throw denied(["viewing registration records"]);
  await sweep(viewer.eventId, now);
  const action = refuseUnknownAction(input.action);
  const params = parseBulkParams(action, input.params);
  requireBulkAccess(viewer, params);
  const handler = HANDLERS[action];
  const { proposed } = await handler.assertReady(viewer, params);
  const catalog = BULK_ACTION_CATALOG[action];

  const { queryString, issues: parseIssues } = canonicalBulkQuery(input.query);
  // The authorized result set: the same search the People page uses, with its own permission gates.
  const found = await enumerateOperationsRegistrationIds({ eventId: viewer.eventId, permissions: viewer.permissions }, new URLSearchParams(queryString), undefined, parseIssues);
  if (!found.ok) {
    if (found.issues.some((issue) => issue.code === "too-broad")) throw new BulkActionError("TOO_BROAD", "That filter matches too many registrations for a bulk action. Narrow it and try again.");
    throw new BulkActionError("SEARCH_UNAVAILABLE", found.issues[0]?.message ?? "That filter cannot be used here. Check the filters and try again.");
  }

  let ids = found.registrationIds;
  let scopeKind: "FILTER" | "SELECTED" = "FILTER";
  let notInScope = 0;
  let selectedIds: string[] | null = null;
  if (input.selectedIds) {
    if (input.selectedIds.length === 0) throw new BulkActionError("INVALID_REQUEST", "Select at least one registration, or leave the selection out to use the whole filter.");
    // A selection narrows the filter; it never reaches past it, and the filter is never widened to fit it.
    selectedIds = [...new Set(input.selectedIds)];
    const picked = new Set(selectedIds);
    ids = ids.filter((id) => picked.has(id));
    notInScope = selectedIds.length - ids.length;
    scopeKind = "SELECTED";
  }
  if (ids.length === 0) throw new BulkActionError("NOTHING_TO_DO", "No registrations match, so there is nothing to do.");
  // Too broad is refused, never truncated to fit.
  if (ids.length > catalog.maxRecords) {
    throw new BulkActionError("TOO_BROAD", `This would cover ${ids.length} registrations. ${catalog.label} is limited to ${catalog.maxRecords} at a time. Narrow the filter and try again.`);
  }

  const prisma = getPrisma();
  const versions = await prisma.registration.findMany({ where: { eventId: viewer.eventId, id: { in: ids } }, select: { id: true, confirmationCode: true, updatedAt: true } });
  const versionById = new Map(versions.map((row) => [row.id, row]));
  const snapshot: SnapshotEntry[] = ids.flatMap((id) => {
    const row = versionById.get(id);
    return row ? [{ id, v: row.updatedAt.toISOString() }] : [];
  });
  const skips = await handler.skipsFor(viewer.eventId, params, snapshot.map((entry) => entry.id));
  const stored = storedParams(params);
  const runId = randomUUID();
  const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MINUTES * 60_000);
  await makeRoomForPreview(prisma, viewer.eventId, viewer.userId, now);
  await prisma.bulkActionRun.create({
    data: {
      id: runId,
      eventId: viewer.eventId,
      actorUserId: viewer.userId,
      action,
      params: stored as Prisma.InputJsonValue,
      scopeKind,
      queryString,
      selectedIds: selectedIds ?? Prisma.JsonNull,
      recordUnit: BULK_RECORD_UNIT,
      candidateCount: snapshot.length,
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
      fingerprint: runFingerprint({ action, params: stored, queryString, scopeKind, selectedIds, snapshot }),
      status: "PREVIEWED",
      previewedAt: now,
      expiresAt,
    },
  });
  await writeAuditLog({
    eventId: viewer.eventId,
    actorUserId: viewer.userId,
    action: "BULK_ACTION_PREVIEWED",
    entityType: "BulkActionRun",
    entityId: runId,
    correlationId: runId,
    summary: `Previewed a bulk action (${catalog.label}) on ${snapshot.length} ${BULK_RECORD_UNIT}.`,
    metadata: { action, params: auditParams(stored), queryString: auditQueryString(queryString), scopeKind, recordUnit: BULK_RECORD_UNIT, candidateCount: snapshot.length, actorUserId: viewer.userId } as Prisma.InputJsonValue,
  });

  const exclusions = [...new Set(skips.map((skip) => skip.reason))].flatMap((reason) => {
    const hit = skips.filter((skip) => skip.reason === reason);
    return hit.length === 0 ? [] : [{
      reason,
      label: reasonLabel(reason),
      count: hit.length,
      sampleCodes: hit.slice(0, SKIP_SAMPLE).flatMap((skip) => versionById.get(skip.id)?.confirmationCode ?? []),
    }];
  });
  const personalFields = params.action === "EXPORT_FIELDS" ? params.fields.flatMap((key) => (EXPORT_FIELDS.find((field) => field.key === key)?.personal ? [exportFieldSpec(key)!.label] : [])) : [];
  return {
    runId,
    action,
    actionLabel: catalog.label,
    recordUnit: BULK_RECORD_UNIT,
    scope: { kind: scopeKind, filters: describeQueryFilters(queryString, { showText: true }), notInScopeCount: notInScope },
    candidateCount: snapshot.length,
    willChangeCount: snapshot.length - skips.length,
    exclusions,
    proposedChange: proposed,
    permissionsUsed: permissionsUsed(params),
    createsFile: catalog.createsFile,
    personalFields,
    effect: catalog.effect,
    expiresAt: expiresAt.toISOString(),
  };
}

/* ---------- confirm and apply ---------- */

type RunRow = NonNullable<Awaited<ReturnType<typeof loadRun>>>;

async function loadRun(prisma: Db, eventId: string, runId: string) {
  return prisma.bulkActionRun.findFirst({ where: { id: runId, eventId } });
}

function countsOf(run: Pick<RunRow, "completedCount" | "skippedCount" | "conflictCount" | "failedCount" | "obsoleteCount">): OutcomeCounts {
  return { completed: run.completedCount, skipped: run.skippedCount, conflict: run.conflictCount, failed: run.failedCount, obsolete: run.obsoleteCount };
}

async function summarize(prisma: Db, run: RunRow, replayed: boolean): Promise<BulkSummary> {
  const counts = countsOf(run);
  const notCompletedTotal = counts.skipped + counts.conflict + counts.failed + counts.obsolete;
  const rows = notCompletedTotal === 0 ? [] : await prisma.bulkActionRecordOutcome.findMany({
    where: { runId: run.id, outcome: { not: "COMPLETED" } },
    select: { outcome: true, reason: true, registration: { select: { confirmationCode: true } } },
    orderBy: { registration: { confirmationCode: "asc" } },
    take: NOT_COMPLETED_LIST_MAX,
  });
  return {
    runId: run.id,
    action: run.action,
    actionLabel: BULK_ACTION_CATALOG[run.action].label,
    status: isStaleUnconfirmed(run) ? "EXPIRED" : run.status,
    completedLabel: completedLabel(run.action),
    scope: { kind: run.scopeKind, filters: describeQueryFilters(run.queryString, { showText: false }) },
    recordUnit: run.recordUnit,
    candidateCount: run.candidateCount,
    counts,
    exportRowCount: run.exportRowCount,
    notCompleted: rows.map((row) => ({ confirmationCode: row.registration.confirmationCode, outcome: row.outcome, reason: reasonLabel(row.reason) })),
    notCompletedTotal,
    replayed,
    completedAt: run.completedAt ? run.completedAt.toISOString() : null,
  };
}

function isStaleUnconfirmed(run: Pick<RunRow, "status" | "expiresAt">) {
  return run.status === "EXPIRED" || (run.status === "PREVIEWED" && isExpired(run, new Date()));
}

/** The stored result of a run, for its own actor. */
export async function getBulkSummary(viewer: BulkActionViewer, runId: string): Promise<BulkSummary> {
  const prisma = getPrisma();
  const run = await loadRun(prisma, viewer.eventId, runId);
  if (!run) throw new BulkActionError("NOT_FOUND", "That bulk action could not be found.", 404);
  if (run.actorUserId !== viewer.userId) throw new BulkActionError("WRONG_ACTOR", "Only the person who previewed this action can see its result.", 403);
  return summarize(prisma, run, false);
}

export async function confirmBulkAction(
  viewer: BulkActionViewer,
  runId: string,
  rawKey: unknown,
  options: { now?: Date } = {},
): Promise<BulkConfirmResult> {
  const now = options.now ?? new Date();
  const key = idempotencyKeySchema.safeParse(rawKey);
  if (!key.success) throw new BulkActionError("INVALID_REQUEST", key.error.issues[0]?.message ?? "A confirmation key is required.");
  const idempotencyKey = key.data;
  if (!viewer.permissions.includes(BULK_BASE_PERMISSION)) throw denied(["viewing registration records"]);
  const prisma = getPrisma();
  const run = await loadRun(prisma, viewer.eventId, runId);
  if (!run) throw new BulkActionError("NOT_FOUND", "That bulk action could not be found.", 404);
  // Only the person who previewed it can confirm it.
  if (run.actorUserId !== viewer.userId) throw new BulkActionError("WRONG_ACTOR", "Only the person who previewed this action can confirm it.", 403);

  // Already confirmed: the same key gets the stored result and changes nothing; another key is refused.
  if (run.status === "APPLIED" || run.status === "APPLYING") return replay(prisma, run, idempotencyKey, now);
  if (run.status === "EXPIRED" || isExpired(run, now)) {
    // Typed search text is not kept once the run can no longer be applied.
    await prisma.bulkActionRun.updateMany({ where: { id: run.id, status: "PREVIEWED" }, data: expiredData(run.queryString) });
    throw new BulkActionError("EXPIRED", "This preview has expired. Preview again to continue.", 409);
  }

  const action = run.action;
  const params = paramsFromStored(action, run.params);
  // A preview is not a grant: every permission is checked again, with the ones the server just resolved.
  requireBulkAccess(viewer, params);
  const handler = HANDLERS[action];
  await handler.assertReady(viewer, params);

  const snapshot = parseSnapshot(run.snapshot);
  const snapshotIds = snapshot.map((entry) => entry.id);
  // The same search, narrowed to the records the person reviewed.
  const again = await enumerateOperationsRegistrationIds({ eventId: viewer.eventId, permissions: viewer.permissions }, new URLSearchParams(run.queryString), undefined, [], snapshotIds);
  if (!again.ok) throw new BulkActionError("SEARCH_UNAVAILABLE", "The filter for this preview can no longer be used. Nothing was changed. Preview again.", 409);
  const stillMatching = new Set(again.registrationIds);

  // One atomic step from PREVIEWED to APPLYING; only one request wins it.
  let claimed: { count: number };
  try {
    claimed = await prisma.bulkActionRun.updateMany({
      where: { id: run.id, eventId: viewer.eventId, actorUserId: viewer.userId, status: "PREVIEWED", expiresAt: { gt: now } },
      // Once the run leaves PREVIEWED the typed search text is replaced; the search above already ran with it.
      data: { status: "APPLYING", idempotencyKey, confirmedAt: now, queryString: auditQueryString(run.queryString) },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new BulkActionError("KEY_IN_USE", "That confirmation key was already used for a different action. Reload the page and try again.", 409);
    throw error;
  }
  if (claimed.count === 0) {
    const current = await loadRun(prisma, viewer.eventId, runId);
    if (current && (current.status === "APPLIED" || current.status === "APPLYING")) return replay(prisma, current, idempotencyKey, now);
    throw new BulkActionError("EXPIRED", "This preview has expired. Preview again to continue.", 409);
  }

  // The confirmation is on record before anything is changed, so a run that stops part-way is never unexplained.
  await writeAuditLog({
    eventId: viewer.eventId,
    actorUserId: viewer.userId,
    action: "BULK_ACTION_CONFIRMED",
    entityType: "BulkActionRun",
    entityId: run.id,
    correlationId: run.id,
    summary: `Confirmed a bulk action (${BULK_ACTION_CATALOG[action].label}) on ${run.candidateCount} ${run.recordUnit}.`,
    metadata: { action, params: auditParams(storedParams(params)), queryString: auditQueryString(run.queryString), scopeKind: run.scopeKind, candidateCount: run.candidateCount, actorUserId: viewer.userId } as Prisma.InputJsonValue,
  });

  const pending: RecordOutcome[] = [];
  const flush = async () => {
    const batch = pending.splice(0, pending.length);
    if (batch.length > 0) await writeOutcomes(prisma, run.id, batch);
  };
  const sink: OutcomeSink = {
    push: (row) => { pending.push(row); },
    owns: async () => {
      // Still this confirmation's run: applying, and not taken over by a recovery (which stamps a new time).
      const current = await prisma.bulkActionRun.findFirst({ where: { id: run.id, eventId: viewer.eventId }, select: { status: true, confirmedAt: true } });
      return !!current && current.status === "APPLYING" && current.confirmedAt?.getTime() === now.getTime();
    },
    save: flush,
  };
  let extras: { file?: ExportFile; exportRowCount?: number } = {};
  // Nothing is written until the handler starts, so a failure before that leaves every record untouched.
  let missingReason: BulkReasonCode = "NOT_CHANGED";
  let handlerFailed = false;
  try {
    // A read-only action (an export) reads each record as it is now, so a change after the preview is not a conflict.
    const versions = handler.readOnly ? [] : await prisma.registration.findMany({ where: { eventId: viewer.eventId, id: { in: snapshotIds } }, select: { id: true, updatedAt: true } });
    const currentVersion = new Map(versions.map((row) => [row.id, row.updatedAt.toISOString()]));
    const eligible: string[] = [];
    for (const entry of snapshot) {
      if (!stillMatching.has(entry.id)) pending.push({ registrationId: entry.id, outcome: "OBSOLETE", reason: "NO_LONGER_MATCHES" });
      else if (!handler.readOnly && currentVersion.get(entry.id) !== entry.v) pending.push({ registrationId: entry.id, outcome: "CONFLICT", reason: "RECORD_CHANGED" });
      else eligible.push(entry.id);
    }
    await flush();
    missingReason = "INTERRUPTED";
    extras = await handler.apply({ eventId: viewer.eventId, actorUserId: viewer.userId, runId: run.id, params, ids: eligible, sink });
  } catch (error) {
    // A handler that throws still ends the run: what it did stays recorded and the records it did not reach are FAILED.
    logError("A bulk action stopped part-way", error, { runId: run.id });
    extras = {};
    handlerFailed = true;
  }
  let flushFailed = false;
  try { await flush(); } catch (error) { flushFailed = true; logError("Bulk action progress could not be saved", error, { runId: run.id }); }
  if (handlerFailed || flushFailed) {
    // The run records these records as not done, so nothing the handler left behind may stay actionable.
    await runCleanup(action, viewer.eventId, run.id, viewer.userId);
  }
  const { summary, won } = await finishRun(prisma, run, viewer.userId, params, extras, missingReason);
  // Ended under this request by a recovery that recorded nothing as done: nothing this request left behind may stay actionable.
  if (!won && summary.counts.completed === 0) await runCleanup(action, viewer.eventId, run.id, viewer.userId);
  // A run that was ended under this request (a recovery) has already been accounted for; its file is not handed out.
  return { summary, file: won ? extras.file ?? null : null };
}

async function runCleanup(action: BulkActionKey, eventId: string, runId: string, actorUserId: string) {
  try {
    await HANDLERS[action].cleanup?.({ eventId, runId, actorUserId });
  } catch (error) {
    logError("Bulk action cleanup failed", error, { runId });
  }
}

async function writeOutcomes(prisma: Db, runId: string, batch: readonly RecordOutcome[]) {
  await prisma.bulkActionRecordOutcome.createMany({
    data: batch.map((row) => ({ runId, registrationId: row.registrationId, outcome: row.outcome, reason: row.reason ?? null })),
    skipDuplicates: true,
  });
}

/**
 * Ends the run as APPLIED. Records with no outcome row yet are FAILED with `missingReason`; the counts are read back from
 * the stored rows, so an outcome saved earlier is never replaced. Only the request whose status update changes the one row
 * audits it and returns its own summary; any other gets the stored summary.
 */
async function finishRun(prisma: Db, run: RunRow, actorUserId: string, params: BulkActionParams, extras: { file?: ExportFile; exportRowCount?: number }, missingReason: BulkReasonCode, recovered = false): Promise<{ summary: BulkSummary; won: boolean }> {
  const have = await prisma.bulkActionRecordOutcome.findMany({ where: { runId: run.id }, select: { registrationId: true } });
  const reached = new Set(have.map((row) => row.registrationId));
  const missing = parseSnapshot(run.snapshot).filter((entry) => !reached.has(entry.id)).map((entry): RecordOutcome => ({ registrationId: entry.id, outcome: "FAILED", reason: missingReason }));
  if (missing.length > 0) await writeOutcomes(prisma, run.id, missing);
  const rows = await prisma.bulkActionRecordOutcome.findMany({ where: { runId: run.id }, select: { outcome: true } });
  const counts = tallyOutcomes(rows);
  const completedAt = new Date();
  const exportRowCount = extras.file ? extras.exportRowCount ?? 0 : null;
  const updated = await prisma.bulkActionRun.updateMany({
    where: { id: run.id, status: "APPLYING" },
    data: {
      status: "APPLIED",
      completedAt,
      completedCount: counts.completed,
      skippedCount: counts.skipped,
      conflictCount: counts.conflict,
      failedCount: counts.failed,
      obsoleteCount: counts.obsolete,
      exportRowCount,
    },
  });
  if (updated.count !== 1) {
    const stored = await loadRun(prisma, run.eventId, run.id);
    return { summary: await summarize(prisma, stored ?? run, true), won: false };
  }
  const stored = storedParams(params);
  await writeAuditLog({
    eventId: run.eventId,
    actorUserId,
    action: "BULK_ACTION_APPLIED",
    entityType: "BulkActionRun",
    entityId: run.id,
    correlationId: run.id,
    summary: `Applied a bulk action (${BULK_ACTION_CATALOG[run.action].label}): ${counts.completed} completed, ${counts.skipped} skipped, ${counts.conflict} changed since preview, ${counts.failed} failed, ${counts.obsolete} no longer matching.`,
    metadata: {
      action: run.action,
      params: auditParams(stored),
      queryString: auditQueryString(run.queryString),
      scopeKind: run.scopeKind,
      recordUnit: run.recordUnit,
      candidateCount: run.candidateCount,
      counts,
      actorUserId,
      // Ended by the stalled-run recovery, not by the request that applied it.
      ...(recovered ? { recovered: true } : {}),
      ...(extras.file ? { export: { fields: "fields" in stored ? stored.fields : [], filters: auditQueryString(run.queryString), rowCount: exportRowCount, exportedAt: completedAt.toISOString() } } : {}),
    } as Prisma.InputJsonValue,
  });
  const final = await loadRun(prisma, run.eventId, run.id);
  return { summary: await summarize(prisma, final ?? { ...run, status: "APPLIED", completedAt, completedCount: counts.completed, skippedCount: counts.skipped, conflictCount: counts.conflict, failedCount: counts.failed, obsoleteCount: counts.obsolete, exportRowCount }, false), won: true };
}

/**
 * Ends a run that has been APPLYING for too long. The claim is one conditional update that stamps a fresh time, so only
 * one caller can take it and a second late retry loses. Records with an outcome keep it; the rest are FAILED.
 */
async function recoverStuckRun(prisma: Db, run: RunRow, now: Date): Promise<BulkSummary | null> {
  const cutoff = new Date(now.getTime() - APPLYING_STALE_MINUTES * 60_000);
  const claim = await prisma.bulkActionRun.updateMany({ where: { id: run.id, status: "APPLYING", confirmedAt: { lt: cutoff } }, data: { confirmedAt: now } });
  if (claim.count !== 1) return null;
  const { summary } = await finishRun(prisma, run, run.actorUserId, paramsFromStored(run.action, run.params), {}, "INTERRUPTED", true);
  // A run that recorded nothing as done leaves nothing behind that could act later.
  if (summary.counts.completed === 0) await runCleanup(run.action, run.eventId, run.id, run.actorUserId);
  return { ...summary, replayed: true };
}

async function replay(prisma: Db, run: RunRow, idempotencyKey: string, now: Date): Promise<BulkConfirmResult> {
  if (run.idempotencyKey !== idempotencyKey) {
    throw new BulkActionError("ALREADY_CONFIRMED", "This action was already confirmed. Its result is in Recent bulk actions. Preview again to run it again.", 409);
  }
  if (run.status === "APPLYING") {
    const recovered = await recoverStuckRun(prisma, run, now);
    if (recovered) return { summary: recovered, file: null };
    // Someone else ended it a moment ago, or it is still being applied.
    const current = await loadRun(prisma, run.eventId, run.id);
    if (current && current.status === "APPLIED") return { summary: await summarize(prisma, current, true), file: null };
    throw new BulkActionError("IN_PROGRESS", "This action is still being applied. Check Recent bulk actions in a moment.", 409);
  }
  // No second change and no second file.
  return { summary: await summarize(prisma, run, true), file: null };
}

/* ---------- sweeps ---------- */

/**
 * Previews past their time are ended in bulk: EXPIRED, with the typed search text replaced. Previews are grouped by the
 * replaced text, so each group is one conditional update.
 */
async function expireStalePreviews(prisma: Db, eventId: string, now: Date) {
  const stale = await prisma.bulkActionRun.findMany({ where: { eventId, status: "PREVIEWED", expiresAt: { lte: now } }, select: { id: true, queryString: true }, take: 500 });
  const groups = new Map<string, string[]>();
  for (const row of stale) {
    const redacted = auditQueryString(row.queryString);
    groups.set(redacted, [...(groups.get(redacted) ?? []), row.id]);
  }
  for (const [queryString, ids] of groups) {
    await prisma.bulkActionRun.updateMany({ where: { id: { in: ids }, eventId, status: "PREVIEWED", expiresAt: { lte: now } }, data: { ...expiredData(queryString), queryString } });
  }
}

/**
 * Drops the list of reviewed records from runs that no longer need it: an expired preview that still has one (from before
 * expiry cleared it), and an applied run once its keep time has passed. Counts, outcomes and the fingerprint stay.
 */
async function clearOldSnapshots(prisma: Db, eventId: string, now: Date) {
  const empty = [] as Prisma.InputJsonValue;
  const data = { snapshot: empty, selectedIds: Prisma.JsonNull };
  await prisma.bulkActionRun.updateMany({ where: { eventId, status: "EXPIRED", snapshot: { not: empty } }, data });
  const cutoff = new Date(now.getTime() - FINISHED_SNAPSHOT_KEEP_HOURS * 3_600_000);
  await prisma.bulkActionRun.updateMany({ where: { eventId, status: "APPLIED", completedAt: { lt: cutoff }, snapshot: { not: empty } }, data });
}

/** Ends runs that have been APPLYING past the limit, with the same atomic recovery a retry uses. */
async function endStuckRuns(prisma: Db, eventId: string, now: Date) {
  const cutoff = new Date(now.getTime() - APPLYING_STALE_MINUTES * 60_000);
  const stuck = await prisma.bulkActionRun.findMany({ where: { eventId, status: "APPLYING", confirmedAt: { lt: cutoff } }, take: 20 });
  for (const run of stuck) await recoverStuckRun(prisma, run as RunRow, now);
}

async function sweep(eventId: string, now: Date) {
  const prisma = getPrisma();
  try {
    await expireStalePreviews(prisma, eventId, now);
    await endStuckRuns(prisma, eventId, now);
    await clearOldSnapshots(prisma, eventId, now);
  } catch (error) {
    // Housekeeping never stops a page or a preview.
    logError("Bulk action housekeeping failed", error, { eventId });
  }
}

/* ---------- history ---------- */

export type RecentBulkAction = {
  runId: string;
  actorName: string;
  previewedAt: string;
  actionLabel: string;
  status: BulkSummary["status"];
  completedLabel: string;
  scope: { kind: "FILTER" | "SELECTED"; filters: string[] };
  candidateCount: number;
  counts: OutcomeCounts;
};

/** The last runs for the event: who, when, what, which scope and the counts. No names of registrants, no query text. */
export async function listRecentBulkActions(eventId: string, take = 10, now: Date = new Date()): Promise<RecentBulkAction[]> {
  await sweep(eventId, now);
  const rows = await getPrisma().bulkActionRun.findMany({
    where: { eventId },
    orderBy: { previewedAt: "desc" },
    take,
    include: { actor: { select: { displayName: true } } },
  });
  return rows.map((run) => ({
    runId: run.id,
    actorName: run.actor.displayName,
    previewedAt: run.previewedAt.toISOString(),
    actionLabel: BULK_ACTION_CATALOG[run.action].label,
    status: isStaleUnconfirmed(run) ? "EXPIRED" : run.status,
    completedLabel: completedLabel(run.action),
    scope: { kind: run.scopeKind, filters: describeQueryFilters(run.queryString, { showText: false }) },
    candidateCount: run.candidateCount,
    counts: countsOf(run),
  }));
}
