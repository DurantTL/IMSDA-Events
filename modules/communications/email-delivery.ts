import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  getActiveEmailProviderName,
  getBackupEmailConfiguration,
  getEmailConfiguration,
  preflightEmailProvider,
  providerNameForConfiguration,
  sendEmail as sendEmailWithProvider,
  type EmailProviderConfiguration,
} from "@/integrations/email/provider";
import { isSesEmailConfiguration } from "@/integrations/email/ses";
import type { ResendEmailConfiguration } from "@/integrations/email/resend";
import {
  EmailProviderConfigurationError,
  EmailProviderRequestError,
  type EmailDeliveryInput,
  type EmailDeliveryResult,
  type EmailProviderName,
} from "@/integrations/email/types";
import { UNREPLACED_SENTINEL } from "@/modules/communications/designed-email";
import { documentLinkSection, withDocumentLinks } from "@/modules/communications/document-links";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import {
  mapProviderDeliveryEvent,
  providerTransitionUpdate,
  strongestTransition,
  type ProviderDeliveryTransition,
} from "@/modules/communications/provider-events";
import {
  REGISTRATION_MANAGE_API_SENTINEL,
  REGISTRATION_MANAGE_LINK_SENTINEL,
} from "@/modules/communications/manage-link";
import { removeUnsafeLinkPlaceholders } from "@/modules/communications/email-token-safety";
import { markdownToPlainText } from "@/modules/communications/email-html";
import {
  appendEmailPlainTextFooter,
  emailIsClubLinked,
  emailIsClubEmail,
  CLUB_CALENDAR_FAMILY_WHY_LINE,
  CLUB_CALENDAR_STAFF_WHY_LINE,
  emailLayoutContent,
  plainTextToEmailBodyHtml,
  renderEmailLayoutDocument,
} from "@/modules/communications/email-layout";
import type { EmailLayoutSettings } from "@/modules/communications/email-layout-domain";
import { loadEmailLayoutSettings } from "@/modules/communications/email-layout-settings";
import { checkRecipientDeliverable, loadEventEmailSettings } from "@/modules/communications/effective-delivery";
import {
  AccountEmailNotConfiguredError,
  getAccountEmailSender,
  prepareAccountEmailBodyForDelivery,
} from "@/modules/communications/account-email";
import { prepareAttendeeEmailBodyForDelivery } from "@/modules/attendee-accounts/attendee-email";
import { prepareSecurityCheckCodeForDelivery } from "@/modules/security/security-check-code-email";
import {
  CLUB_FORM_LINK_TEMPLATE_KEY,
  prepareClubFormLinkBodyForDelivery,
  retireClubFormLinkForMessage,
} from "@/modules/club-forms/link-email";
import {
  CLUB_MADE_FORM_LINK_TEMPLATE_KEY,
  prepareClubMadeFormLinkBodyForDelivery,
  retireClubMadeFormLinkForMessage,
} from "@/modules/club-made-forms/link-email";
import { YOUTH_PARENT_APPROVAL_TEMPLATE_KEY, prepareYouthParentLinkBodyForDelivery } from "@/modules/youth-accounts/email";
import { PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY, prepareParentStatusLinkBodyForDelivery } from "@/modules/parent-signups/email";
import {
  STAFF_DRAFT_LINK_TEMPLATE_KEY,
  prepareStaffDraftLinkBodyForDelivery,
  retireStaffDraftLinkForMessage,
} from "@/modules/staff-registration-drafts/link-email";
import {
  NEW_CLUB_APPLICATION_INVITE_TEMPLATE_KEY,
  prepareNewClubInviteBodyForDelivery,
  retireNewClubInviteForMessage,
} from "@/modules/club-applications/email";
import {
  VISITING_CLUB_INVITE_TEMPLATE_KEY,
  prepareVisitingInviteBodyForDelivery,
  retireVisitingInviteForMessage,
} from "@/modules/visiting-clubs/email";
import {
  HEALTH_RECORD_LINK_TEMPLATE_KEY,
  prepareHealthRecordLinkBodyForDelivery,
  retireHealthRecordLinkForMessage,
} from "@/modules/health-records/link-email";
import { logError, logWarn } from "@/lib/logger";
import { MessageFileDeliveryError } from "@/modules/communications/message-file-rules";
import {
  BoundedFileCache,
  buildEmailParts,
  type DeliveryFileLink,
  type EmailPartDependencies,
} from "@/modules/communications/email-attachments";
import type { EmailLook } from "@/modules/registration-themes/email-look";
import { defaultEmailLookSource, type EmailLookSource } from "@/modules/registration-themes/email-look-repository";
import { readMessageFileBytes } from "@/modules/communications/message-files";
import {
  announcementOptOutSkipMessage,
  DEADLINE_REMINDER_TEMPLATE_KEY,
  deadlineRemindersHonourAnnouncementOptOut,
  reminderOptOutSkipMessage,
  isOptOutEligibleTemplate,
  CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY,
  clubDraftReminderOptOutSkipMessage,
  CLUB_CALENDAR_REMINDER_TEMPLATE_KEY,
  CLUB_MESSAGE_TEMPLATE_KEY,
  YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY,
  clubMessageOptOutSkipMessage,
  youthDirectorMessageOptOutSkipMessage,
  clubCalendarReminderOptOutSkipMessage,
  unsubscribeApiPath,
  unsubscribeHeadersAllowed,
  unsubscribePagePath,
  type AnnouncementOptOutScope,
} from "@/modules/communications/email-preferences";
import {
  CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY,
  CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY,
} from "@/modules/club-payments/charge-email";
import { CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY } from "@/modules/club-payments/autopay-email";
import { youthDirectorMessageConsentCheck } from "@/modules/youth-directory/message-consent";
import { findAnnouncementOptOut, issueUnsubscribeToken } from "@/modules/communications/email-preferences-repository";
import { isScheduledEmailMetadata } from "@/modules/communications/retry-failed-domain";
import {
  createStableRegistrationAccessToken,
  revokeRegistrationAccessToken,
} from "@/modules/public-access/repository";
import { registrationRecoveryAccessExpiry } from "@/modules/public-access/domain";
import { EMAIL_DELIVERY_BATCH_SIZE, EMAIL_DELIVERY_LOCK_TIMEOUT_MS } from "@/modules/communications/delivery-timing";

/**
 * Templates whose stored HTML is a designed body: their text part is already plain text and is never read as Markdown.
 * The two club keys are written out because their modules import this one, so their constants are not ready when this line runs.
 */
const DESIGNED_BODY_TEMPLATE_KEYS: ReadonlySet<string> = new Set(["CLUB_INVITE", "ACCOUNT_ACTIVATION", "NEW_CLUB_APPLICATION_INVITE", "VISITING_CLUB_INVITE"]);

export const MAX_EMAIL_DELIVERY_ATTEMPTS = 5;
export { EMAIL_DELIVERY_BATCH_SIZE, EMAIL_DELIVERY_LOCK_TIMEOUT_MS };
const EMAIL_RETRY_BASE_MS = 60 * 1000;
const EMAIL_RETRY_MAX_MS = 60 * 60 * 1000;
// A provider quota does not clear in minutes (Resend's free plan resets daily), so it backs off in hours (#860).
const EMAIL_QUOTA_RETRY_BASE_MS = 2 * 60 * 60 * 1000;
const EMAIL_QUOTA_RETRY_MAX_MS = 24 * 60 * 60 * 1000;
export const PROVIDER_QUOTA_ERROR_CODE = "PROVIDER_QUOTA";
export const PROVIDER_RATE_LIMITED_ERROR_CODE = "PROVIDER_RATE_LIMITED";
export const PROVIDER_RATE_LIMITED_MESSAGE = "The email provider is limiting how fast messages can be sent. The message will be tried again shortly.";
/** A message deferred by the provider's quota for longer than this (from its first deferral) ends FAILED. */
export const PROVIDER_QUOTA_GIVE_UP_MS = 72 * 60 * 60 * 1000;
export const PROVIDER_QUOTA_GAVE_UP_MESSAGE = "Gave up waiting for the email provider's sending limit";
export const PROVIDER_QUOTA_MESSAGE = "The email provider's sending limit was reached. The message will be tried again later; staff can also retry it from the delivery log once the limit resets.";

type DeliveryPrisma = Pick<
  PrismaClient,
  "$transaction" | "eventMessageSettings" | "messageOutbox" | "auditLog" | "invoiceDeliveryRecipient"
> & Pick<PrismaClient, "emailAddressSuppression">
& Partial<Pick<PrismaClient, "clubRosterMember" | "emailAnnouncementOptOut" | "emailUnsubscribeToken" | "announcement" | "platformSettings" | "messageDeliveryAttempt">>;

export type ExternalEmailDeliveryDependencies = {
  prisma?: DeliveryPrisma;
  now?: () => Date;
  configuration?: EmailProviderConfiguration;
  sendEmail?: typeof sendEmailWithProvider;
  /**
   * The backup provider (#1444): undefined reads the environment, null turns it off. Only used while the primary is
   * Amazon SES; unset in the environment means no backup and exactly the behavior from before the backup existed.
   */
  backupConfiguration?: ResendEmailConfiguration | null;
  /** The SES pre-flight; a test supplies its own. The default runs only when `sendEmail` is not replaced. */
  preflight?: typeof preflightEmailProvider;
  /**
   * The opt-out that applies to an announcement's recipient right now (#838). The default reads the database, and a
   * run whose `prisma` has no opt-out table (a test double for another path) checks nothing.
   */
  findAnnouncementOptOut?: (email: string, eventId: string, organizationId?: string, calendar?: boolean) => Promise<AnnouncementOptOutScope | null>;
  /** Whether the announcement a message came from is marked essential right now (#838); the default reads the database. */
  isAnnouncementEssential?: (announcementId: string, eventId: string) => Promise<boolean>;
  /** The opaque unsubscribe token for an announcement's recipient (#838); the default records it in the database. */
  issueUnsubscribeToken?: (email: string, eventId: string, organizationId?: string) => Promise<string>;
  prepareBodyText?: (input: EmailBodyPreparationInput) => Promise<PreparedEmailBody>;
  /** The header names and footer help contact (#1443). The default reads Platform settings once per run. */
  emailLayoutSettings?: EmailLayoutSettings;
  /**
   * Where an event's registration look comes from for the email layout (#283). Undefined reads the database when the run
   * uses the real database client and uses no look when a test supplies its own `prisma`; null turns the look off.
   */
  emailLookSource?: EmailLookSource | null;
  /** How stored files and pass images are read for embedding (#824); the defaults read private storage and render in-process. */
  emailParts?: Partial<EmailPartDependencies>;
};

export type ExternalEmailQueueResult = {
  recoveredIds: string[];
  sentIds: string[];
  failedIds: string[];
  rescheduledIds: string[];
};

/**
 * Which slice of the outbox a run owns. Event messages take their sender from
 * the event's settings; account messages have no event and take theirs from the
 * `ACCOUNT_EMAIL_*` variables. Everything between claiming and finalising is
 * identical, so both share this worker.
 */
export type OutboxScope = { eventId: string } | { eventId: null };

type ClaimedMessage = {
  id: string;
  eventId: string | null;
  accountUserId: string | null;
  accountAttendeeId: string | null;
  templateKey: string;
  registrationId: string | null;
  recipientKind?: string;
  recipientEmail: string;
  senderNameSnapshot: string;
  senderEmailSnapshot: string | null;
  replyToEmailSnapshot: string | null;
  subjectSnapshot: string;
  bodyTextSnapshot: string;
  bodyHtmlSnapshot: string | null;
  /** The inbox preview line rendered at enqueue (#836); null when there was none, and for rows queued before it existed. */
  preheaderSnapshot?: string | null;
  /** The row's metadata; an announcement carries `essential` here (#838). */
  metadata?: unknown;
  /** The one file sent with the message, when it has one (#168: an invoice PDF), read from the shared attachment row. */
  attachment?: { filename: string; contentType: string; sha256: string; content: Uint8Array } | null;
  /** The files staff attached and the images embedded in the body (#824), from the outbox row's own references. */
  files?: DeliveryFileLink[];
  /** Only to tell a club registration (which gets the club header, #1443) from any other registration. */
  registration?: { clubRegistration?: { id: string } | null } | null;
  /** The registration look this message's layout was first rendered with (#283); null until the first attempt stamps it. */
  registrationThemeVersionId?: string | null;
  attemptCount: number;
  lockToken: string;
  startedAt: Date;
};

export type PreparedEmailBody = {
  bodyText: string;
  bodyHtml?: string | null;
  /**
   * A server-generated code to show large in a box (the sign-in code, #1443). `code` must also be the paragraph in
   * `bodyText` that holds it; the layout swaps that paragraph for the box. Never read from stored content.
   */
  codeBox?: { code: string; caption: string };
  revokeOnDefinitiveFailure?: () => Promise<void>;
};

export type EmailBodyPreparationInput = {
  messageId: string;
  registrationId: string | null;
  accountUserId?: string | null;
  accountAttendeeId?: string | null;
  templateKey?: string;
  bodyText: string;
  bodyHtml?: string | null;
  now: Date;
};

export async function prepareEmailBodyForDelivery(
  input: EmailBodyPreparationInput,
): Promise<PreparedEmailBody> {
  // Both bodies carry the same sentinels and both must be resolved from the
  // same token, or the formatted mail and its fallback would offer different
  // links — or one of them a raw sentinel.
  const carriesSentinel = (value: string | null | undefined) => Boolean(
    value
    && (value.includes(REGISTRATION_MANAGE_LINK_SENTINEL)
      || value.includes(REGISTRATION_MANAGE_API_SENTINEL)),
  );
  if (!carriesSentinel(input.bodyText) && !carriesSentinel(input.bodyHtml)) {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null };
  }
  if (!input.registrationId) {
    throw new Error(
      "A registration message cannot insert a private link without a registration."
    );
  }

  const appBaseUrl = getServerEnv().APP_BASE_URL;
  const access = await createStableRegistrationAccessToken({
    registrationId: input.registrationId,
    deliveryKey: `message:${input.messageId}`,
    now: input.now,
    expiresAt: input.templateKey === "REGISTRATION_ACCESS_RECOVERY"
      ? registrationRecoveryAccessExpiry(input.now)
      : undefined,
    renewExpired: input.templateKey === "REGISTRATION_ACCESS_RECOVERY",
  });
  const manageUrl = new URL(access.managePath, appBaseUrl).toString();
  // A balance reminder opens the pay page on the whole balance, not on the deposit a registrant chose on the form (#415).
  const manageLinkUrl = input.templateKey === "BALANCE_REMINDER" ? `${manageUrl}?pay=balance` : manageUrl;
  // One token serves both the page a registrant opens and the pass image their
  // mail client fetches, so a confirmation carries a single grant of access.
  const manageApiUrl = new URL(
    `/api/public/manage/${access.token}`,
    appBaseUrl,
  ).toString();
  const resolveSentinels = (value: string) => value
    .replaceAll(REGISTRATION_MANAGE_API_SENTINEL, manageApiUrl)
    .replaceAll(REGISTRATION_MANAGE_LINK_SENTINEL, manageLinkUrl);
  return {
    bodyText: resolveSentinels(input.bodyText),
    // Placeholders are checked first, so a private address is only ever filled in where it is meant to go.
    bodyHtml: input.bodyHtml ? resolveSentinels(removeUnsafeLinkPlaceholders(input.bodyHtml)) : null,
    revokeOnDefinitiveFailure: async () => {
      await revokeRegistrationAccessToken(access.token);
    },
  };
}

export type NormalizedEmailDeliveryError = {
  code: string;
  message: string;
  retryable: boolean;
};

export class ExternalEmailDeliveryError extends Error {
  constructor(
    public readonly code:
      | "EXTERNAL_EMAIL_NOT_ENABLED"
      | "EXTERNAL_EMAIL_NOT_CONFIGURED"
      | "ACCOUNT_EMAIL_NOT_CONFIGURED",
    message: string,
    /** What this run had already done when it stopped, so callers don't report finished messages as skipped. */
    public partial?: ExternalEmailQueueResult,
  ) {
    super(message);
    this.name = "ExternalEmailDeliveryError";
  }
}

export function emailRetryDelayMs(attemptNumber: number, errorCode?: string | null) {
  const exponent = Math.max(0, Math.min(10, attemptNumber - 1));
  if (errorCode === PROVIDER_QUOTA_ERROR_CODE) {
    return Math.min(EMAIL_QUOTA_RETRY_MAX_MS, EMAIL_QUOTA_RETRY_BASE_MS * (2 ** exponent));
  }
  return Math.min(EMAIL_RETRY_MAX_MS, EMAIL_RETRY_BASE_MS * (2 ** exponent));
}

/** A 429 whose provider error name is a daily or monthly quota (Resend: daily_quota_exceeded, monthly_quota_exceeded). */
export function isProviderQuotaError(error: EmailProviderRequestError) {
  return error.status === 429 && /quota/i.test(error.code);
}

/** A 429 for the short per-second limit (Resend: rate_limit_exceeded). It clears in moments, so it keeps the minute backoff. */
export function isProviderRateLimitError(error: EmailProviderRequestError) {
  return error.status === 429 && /rate[_ -]?limit/i.test(error.code) && !/quota/i.test(error.code);
}

export function normalizeEmailDeliveryError(error: unknown): NormalizedEmailDeliveryError {
  // A stored file that could not be read: a generic message (never a path), retryable only for transient I/O.
  if (error instanceof MessageFileDeliveryError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  if (error instanceof EmailProviderRequestError) {
    if (isProviderRateLimitError(error)) {
      return {
        code: PROVIDER_RATE_LIMITED_ERROR_CODE,
        message: PROVIDER_RATE_LIMITED_MESSAGE,
        retryable: true,
      };
    }
    // SES reports its daily quota with its own status (454) and already uses the code.
    if (isProviderQuotaError(error) || error.code === PROVIDER_QUOTA_ERROR_CODE) {
      return {
        code: PROVIDER_QUOTA_ERROR_CODE,
        message: PROVIDER_QUOTA_MESSAGE,
        retryable: true,
      };
    }
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    };
  }
  if (error instanceof EmailProviderConfigurationError) {
    return {
      code: "PROVIDER_CONFIGURATION_ERROR",
      message: error.message,
      retryable: false,
    };
  }
  if (error instanceof TypeError) {
    return {
      code: "PROVIDER_NETWORK_ERROR",
      message: "The email provider could not be reached.",
      retryable: true,
    };
  }
  return {
    code: "UNEXPECTED_PROVIDER_ERROR",
    message: error instanceof Error ? error.message : "The email provider request failed.",
    retryable: false,
  };
}

function resolvePrisma(dependencies: ExternalEmailDeliveryDependencies) {
  return dependencies.prisma ?? getPrisma();
}

/** The public calendar on the site's own origin, for the email header wordmark (#1496); null without an origin. */
function calendarUrlFor(origin: string | null): string | null {
  return origin ? new URL("/calendar", origin).toString() : null;
}

/**
 * One file is read and hash-checked once per delivery run, however many messages carry it: an announcement to a
 * few hundred registrations sends the same attachment each time.
 */
function resolveEmailPartDependencies(
  dependencies: ExternalEmailDeliveryDependencies,
  fileCache: BoundedFileCache,
): EmailPartDependencies {
  const overrides = dependencies.emailParts ?? {};
  const read = overrides.readFile ?? readMessageFileBytes;
  return {
    readFile: (file) => fileCache.read(file.id, () => read(file)),
    renderQrPng: overrides.renderQrPng ?? (async (registrationAccessToken, attendeeId) => {
      const [{ createAuthorizedAttendeePass }, { renderAttendeePassQrPng }] = await Promise.all([
        import("@/modules/checkin/attendee-pass-repository"),
        import("@/modules/checkin/pass-qr-image"),
      ]);
      const pass = await createAuthorizedAttendeePass(registrationAccessToken, attendeeId);
      return pass ? renderAttendeePassQrPng(pass.token) : null;
    }),
    appOrigin: overrides.appOrigin ?? (() => {
      try {
        return new URL(getServerEnv().APP_BASE_URL).origin;
      } catch {
        return null;
      }
    }),
  };
}

/**
 * The event look the message's email layout uses (#283). The look is the one published when the message was first
 * attempted: that version's id is written to the row once (only while it is still empty and this worker still holds the
 * lock) and every retry reads it back, so a look published later never restyles a message already attempted. Messages
 * with no event, an event with no published look, or any failure in between use the platform layout; this never throws,
 * so a look problem cannot fail or delay a send. Club email (a message whose header context is "club") uses the look only
 * when the event's switch is on (off by default); with it off the message uses the platform layout and is not stamped.
 * A message already stamped keeps its stamped look, so retries stay consistent.
 */
async function resolveMessageEmailLook(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  source: EmailLookSource | null,
  appOrigin: string | null,
): Promise<EmailLook | null> {
  if (!source || message.eventId === null) return null;
  try {
    let versionId = message.registrationThemeVersionId ?? null;
    if (!versionId) {
      const clubEmail = emailIsClubEmail(message.templateKey, { clubRegistration: Boolean(message.registration?.clubRegistration), recipientKind: message.recipientKind });
      if (clubEmail && !(await source.clubEmailsUseLook(message.eventId))) return null;
      const published = await source.findPublishedVersionId(message.eventId);
      if (!published) return null;
      const stamped = await prisma.messageOutbox.updateMany({
        where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken, registrationThemeVersionId: null },
        data: { registrationThemeVersionId: published },
      });
      // Not stamped (the lock moved on): the platform layout, never an unrecorded look.
      if (stamped.count !== 1) return null;
      versionId = published;
    }
    return await source.loadLook(versionId, appOrigin);
  } catch (error) {
    logWarn("The event's email look could not be read; the message uses the platform layout.", {
      messageId: message.id,
      reason: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

/** The code a message ends with when the backup service (Resend) has reached its own sending limit (#1444). */
export const BACKUP_PROVIDER_LIMIT_ERROR_CODE = "BACKUP_PROVIDER_LIMIT";
export const BACKUP_PROVIDER_LIMIT_MESSAGE = "Amazon SES could not send this and the backup service (Resend) has reached its sending limit.";
/** The code of a retryable hold when the message's earlier attempts could not be read, so nothing is sent blind. */
export const DELIVERY_HISTORY_UNAVAILABLE_CODE = "DELIVERY_HISTORY_UNAVAILABLE";
/** Likewise when the row could not be stamped before the backup was called. */
export const DELIVERY_STAMP_UNAVAILABLE_CODE = "DELIVERY_STAMP_UNAVAILABLE";

/**
 * The backup definitely refused the message: an HTTP 4xx answer other than a limit (429), a timeout (408) or an
 * in-progress repeat (409). A network error, a timeout or a 5xx is ambiguous, so it is not covered.
 */
function backupDefinitelyRefused(error: EmailProviderRequestError) {
  return error.status >= 400 && error.status < 500 && ![408, 409, 429].includes(error.status);
}

/**
 * What a message's earlier attempts say about where it may go now (#1444). Never send twice:
 *  - once an attempt went to the backup, later attempts use only the backup (Resend dedupes on the idempotency key);
 *  - once a primary attempt ended ambiguously (it may have been accepted), later attempts never fail over.
 */
type AttemptHistory = { usedBackup: boolean; ambiguousPrimary: boolean; primaryErrorCode: string | null };

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function summarizeAttemptHistory(
  attempts: Array<{ provider: string; status: string; providerMetadata: unknown }>,
): AttemptHistory {
  const history: AttemptHistory = { usedBackup: false, ambiguousPrimary: false, primaryErrorCode: null };
  for (const attempt of attempts) {
    const meta = metadataRecord(attempt.providerMetadata);
    if (attempt.provider === "RESEND" && meta.realDelivery !== false && meta.backupRefused !== true) {
      history.usedBackup = true;
      if (typeof meta.primaryErrorCode === "string") history.primaryErrorCode = meta.primaryErrorCode;
    }
    // A failed SES attempt is only known not to have been accepted when it says so. A stale lock (the worker died
    // mid-send) and an attempt recorded before the backup existed are both unknown, so they count as ambiguous.
    if (
      attempt.provider === "SES"
      && attempt.status === "FAILED"
      && (meta.recoveredStaleLock === true || (meta.realDelivery !== false && meta.notAccepted !== true))
    ) {
      history.ambiguousPrimary = true;
    }
  }
  return history;
}

async function readAttemptHistory(prisma: DeliveryPrisma, messageId: string): Promise<AttemptHistory> {
  const table = prisma.messageDeliveryAttempt;
  if (!table) throw new Error("The delivery attempt table is not available.");
  return summarizeAttemptHistory(await table.findMany({
    where: { messageOutboxId: messageId },
    select: { provider: true, status: true, providerMetadata: true },
  }));
}

/** Whether the primary provider definitely did not accept the message, so the backup may take it. */
function primaryNotAccepted(error: unknown) {
  if (error instanceof EmailProviderConfigurationError) return error.batchWide;
  return error instanceof EmailProviderRequestError && error.notAccepted;
}

/** A code only, never provider text. */
function primaryFaultCode(error: unknown) {
  return error instanceof EmailProviderRequestError ? error.code : "PROVIDER_CONFIGURATION_ERROR";
}

function resolveConfiguration(dependencies: ExternalEmailDeliveryDependencies) {
  try {
    return dependencies.configuration ?? getEmailConfiguration();
  } catch (error) {
    if (error instanceof EmailProviderConfigurationError) {
      throw new ExternalEmailDeliveryError(
        "EXTERNAL_EMAIL_NOT_CONFIGURED",
        error.message
      );
    }
    throw error;
  }
}

/** Cancels (and audits, ids only) a lodging email that a later change made wrong before it went out (#200). */
async function cancelIfLodgingStale(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  at: Date,
) {
  if (message.templateKey !== "LODGING_ASSIGNMENT_NOTICE" && message.templateKey !== "LODGING_WAITLIST_OFFER") return false;
  let reason: string | null;
  try {
    const { lodgingMessageStaleReason } = await import("@/modules/lodging/message-currency");
    reason = await lodgingMessageStaleReason(message.id, message.templateKey);
  } catch (error) {
    // The check itself failed: count it as a failed attempt and retry after the normal backoff (so it ends as FAILED after
    // the usual number of tries, and staff can offer again), and carry on with the rest of the run.
    logError("Unable to check whether a lodging email is still current; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "LODGING_CURRENCY_CHECK_FAILED", message: "Could not confirm the lodging email was still current, so it was not sent.", retryable: true }, at, true);
    return true;
  }
  if (!reason) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "CANCELLED", lockedAt: null, lockToken: null, lastError: reason },
  });
  if (updated.count === 1) {
    await prisma.auditLog.create({
      data: {
        eventId: message.eventId,
        action: "LODGING_MESSAGE_CANCELLED",
        entityType: "MessageOutbox",
        entityId: message.id,
        correlationId: randomUUID(),
        summary: "Cancelled a lodging email because it was out of date before it was sent.",
        metadata: { messageId: message.id, templateKey: message.templateKey },
      },
    });
  }
  return true;
}

/**
 * A scheduled email (#177) is checked again immediately before it goes out: the approved recipient may have been
 * cancelled, transferred, paid up, suppressed or turned out to be a minor since it was queued, or the schedule may have
 * been cancelled or paused. Such a message ends CANCELLED with the reason on the row and on the recipient, never sent.
 * When the check itself cannot be made, the attempt is retried after the usual backoff rather than sent on a guess.
 */
async function cancelIfScheduledEmailObsolete(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  at: Date,
  preparedBody?: PreparedEmailBody | null,
) {
  if (!isScheduledEmailMetadata(message.metadata)) return false;
  let obsolete: { code: string; reason: string } | null;
  try {
    const scheduled = await import("@/modules/communications/scheduled-email-repository");
    obsolete = await scheduled.scheduledEmailObsoleteReason(message.id, at);
    if (!obsolete) return false;
    await scheduled.cancelObsoleteScheduledMessage(prisma as never, {
      messageId: message.id,
      eventId: message.eventId,
      code: obsolete.code as never,
      reason: obsolete.reason,
      where: { status: "PROCESSING", lockToken: message.lockToken },
    });
    // The body was prepared before this check, which minted a private link for it; the message will never be sent, so withdraw it.
    await preparedBody?.revokeOnDefinitiveFailure?.().catch((revokeError: unknown) => {
      logError("Unable to revoke an unused private registration link after a scheduled email was cancelled.", revokeError);
    });
    return true;
  } catch (error) {
    logError("Unable to confirm a scheduled email was still wanted; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "SCHEDULED_EMAIL_CHECK_FAILED", message: "Could not confirm the scheduled email was still wanted, so it was not sent.", retryable: true }, at, true);
    return true;
  }
}

/**
 * A reminder to finish an unsubmitted club registration (#164) is checked again immediately before it goes out: the
 * drafts may have been submitted, removed or expired, registration may have closed, reminders may have been turned off,
 * the club or event may no longer qualify, or the recipient may no longer be an active director or deputy of the club.
 * Such a message ends CANCELLED with a plain note and an audit entry (ids only, never an address or an answer). Outside
 * the send hours a wanted reminder is put back, without using up an attempt, to go from the next 9 a.m. where the event
 * is held. When the check itself fails the attempt is retried after the usual backoff rather than sent on a guess.
 */
async function cancelIfClubDraftReminderObsolete(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  at: Date,
) {
  if (message.templateKey !== CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY) return false;
  let check: Awaited<ReturnType<typeof import("@/modules/club-registrations/draft-reminders")["clubDraftReminderCheck"]>>;
  try {
    const { clubDraftReminderCheck } = await import("@/modules/club-registrations/draft-reminders");
    check = await clubDraftReminderCheck({ eventId: message.eventId, recipientEmail: message.recipientEmail, metadata: message.metadata }, at);
  } catch (error) {
    logError("Unable to check whether a club registration reminder was still wanted; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "CLUB_DRAFT_REMINDER_CHECK_FAILED", message: "Could not confirm the registration reminder was still wanted, so it was not sent.", retryable: true }, at, true);
    return true;
  }
  if (!check) return false;
  if (check.kind === "WAIT") {
    await prisma.messageOutbox.updateMany({
      where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
      // No lastError: staff views show any stored error as a "Delivery issue", and waiting for the morning is not one.
      data: { status: "PENDING", availableAt: check.until, lockedAt: null, lockToken: null, lastError: null },
    });
    return true;
  }
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "CANCELLED", lockedAt: null, lockToken: null, lastError: check.note },
  });
  if (updated.count === 1) {
    await prisma.auditLog.create({
      data: {
        eventId: message.eventId,
        action: "CLUB_DRAFT_REMINDER_CANCELLED",
        entityType: "MessageOutbox",
        entityId: message.id,
        correlationId: randomUUID(),
        summary: "Cancelled a club registration reminder because it was no longer wanted before it was sent.",
        metadata: { messageId: message.id, templateKey: message.templateKey },
      },
    });
  }
  return true;
}

/**
 * A club calendar reminder (#1700) is checked again immediately before it goes out: the item may have been deleted, moved
 * or passed, the calendar or its reminders may have been turned off, the club may no longer be active, or the recipient
 * may no longer hold an active club role. Such a message ends CANCELLED with a plain note and an audit entry (ids only,
 * never an address or any of the item's text). When the check itself fails the attempt is retried after the usual backoff
 * rather than sent on a guess.
 */
async function cancelIfClubCalendarReminderObsolete(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  at: Date,
) {
  if (message.templateKey !== CLUB_CALENDAR_REMINDER_TEMPLATE_KEY) return false;
  let check: Awaited<ReturnType<typeof import("@/modules/club-calendar/reminders")["clubCalendarReminderCheck"]>>;
  try {
    const { clubCalendarReminderCheck } = await import("@/modules/club-calendar/reminders");
    check = await clubCalendarReminderCheck({ recipientEmail: message.recipientEmail, metadata: message.metadata }, at);
  } catch (error) {
    logError("Unable to check whether a club calendar reminder was still wanted; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "CLUB_CALENDAR_REMINDER_CHECK_FAILED", message: "Could not confirm the calendar reminder was still wanted, so it was not sent.", retryable: true }, at, true);
    return true;
  }
  if (!check) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "CANCELLED", lockedAt: null, lockToken: null, lastError: check.note },
  });
  if (updated.count === 1) {
    await prisma.auditLog.create({
      data: {
        action: "CLUB_CALENDAR_REMINDER_CANCELLED",
        entityType: "MessageOutbox",
        entityId: message.id,
        correlationId: randomUUID(),
        summary: "Cancelled a club calendar reminder because it was no longer wanted before it was sent.",
        metadata: { messageId: message.id, templateKey: message.templateKey },
      },
    });
  }
  return true;
}

/**
 * A payment plan email (#2289) is checked again immediately before it goes out, so a replaced link or a part that cannot be
 * paid right now is not sent. Such a message ends CANCELLED with a plain note. When the check itself fails the attempt is
 * retried after the usual backoff.
 */
async function cancelIfClubPlanEmailObsolete(prisma: DeliveryPrisma, message: ClaimedMessage, at: Date) {
  // An automatic-charge notice that carries a pay link (#2366) is checked the same way.
  const carriesPayLink = message.templateKey === CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY && Boolean((message.metadata as { payTokenHash?: unknown } | null)?.payTokenHash);
  if (!carriesPayLink && message.templateKey !== CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY && message.templateKey !== CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY) return false;
  try {
    const { cancelClubPlanEmailIfObsolete } = await import("@/modules/club-payments/plan-emails");
    return await cancelClubPlanEmailIfObsolete(message);
  } catch (error) {
    logError("Unable to check whether a payment plan email was still wanted; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "CLUB_PLAN_EMAIL_CHECK_FAILED", message: "Could not confirm the payment was still waiting, so the email was not sent.", retryable: true }, at, true);
    return true;
  }
}

/**
 * A youth director message (#1685) goes only while a youth behind the address still has direct contact Agreed on an active
 * roster, read now. A retry after consent was removed is skipped, with its own audit entry (no address, name or text).
 */
async function skipIfYouthConsentRemoved(prisma: DeliveryPrisma, message: ClaimedMessage, at: Date): Promise<boolean> {
  if (message.templateKey !== YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY) return false;
  let note: string | null;
  try {
    if (!prisma.clubRosterMember) throw new Error("The roster is not available to the delivery worker.");
    note = await youthDirectorMessageConsentCheck({ clubRosterMember: prisma.clubRosterMember }, message.metadata);
  } catch (error) {
    logError("Unable to check whether a family still agrees to youth director messages; it will be retried.", error);
    await finalizeFailedAttempt(prisma, message, { code: "YOUTH_DIRECTOR_CONSENT_CHECK_FAILED", message: "Could not confirm the family still agrees to direct contact, so the message was not sent.", retryable: true }, at, true);
    return true;
  }
  if (note === null) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "SUPPRESSED", lockedAt: null, lockToken: null, lastError: note },
  });
  if (updated.count === 1) {
    await prisma.auditLog.create({
      data: {
        action: "YOUTH_DIRECTOR_MESSAGE_SKIPPED_NO_CONSENT",
        entityType: "MessageOutbox",
        entityId: message.id,
        correlationId: randomUUID(),
        summary: "Skipped a youth director message because the family no longer agrees to direct contact.",
        metadata: { messageId: message.id, templateKey: message.templateKey },
      },
    });
  }
  return true;
}

/** A club calendar reminder queued for a registrar or reporter (#1999); only the server writes this metadata. */
function isStaffCalendarReminder(metadata: unknown) {
  return !!metadata && typeof metadata === "object" && !Array.isArray(metadata) && (metadata as Record<string, unknown>).staffRecipient === true;
}

/** A club calendar reminder queued for a parent or guardian (#1999); only the server writes this metadata. */
function isFamilyCalendarReminder(metadata: unknown) {
  return !!metadata && typeof metadata === "object" && !Array.isArray(metadata) && (metadata as Record<string, unknown>).familyRecipient === true;
}

function announcementIdOf(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>).announcementId;
  return typeof value === "string" && value ? value : null;
}

/**
 * A request for missing information (#182) is stamped by the server when it is queued from the approval. It is about the
 * person's own registration, so announcement opt-outs do not apply and it carries no unsubscribe link (opting out would
 * not stop it). Address suppression (bounces and complaints) still applies. Only the server writes this metadata.
 */
function isRegistrationRequestMessage(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return (metadata as Record<string, unknown>).registrationRequest === true;
}

type AnnouncementPolicy = {
  lookupOptOut: ((email: string, eventId: string, organizationId?: string, calendar?: boolean) => Promise<AnnouncementOptOutScope | null>) | null;
  isEssential: ((announcementId: string, eventId: string) => Promise<boolean>) | null;
  issueToken: ((email: string, eventId: string, organizationId?: string, calendar?: boolean) => Promise<string>) | null;
};

/**
 * A club's block email (#2190, step 5) is queued on the club message template with `blockEmail` in its metadata. Its text
 * part is already plain text, written by the block renderer, so it is never flattened as Markdown a second time.
 */
function isBlockEmailRow(message: { templateKey: string; metadata?: unknown }) {
  if (message.templateKey !== CLUB_MESSAGE_TEMPLATE_KEY) return false;
  const metadata = message.metadata;
  return Boolean(metadata) && typeof metadata === "object" && !Array.isArray(metadata) && (metadata as Record<string, unknown>).blockEmail === true;
}

/**
 * The club a club message (#2085) or club calendar reminder (#2088) was queued for, from the metadata the server stamped
 * on the row when it queued it. Null for any other message, and for one that carries none (then only an opt-out of ALL
 * applies).
 */
function clubMessageOrganizationId(message: { templateKey: string; metadata?: unknown }) {
  if (message.templateKey !== CLUB_MESSAGE_TEMPLATE_KEY && message.templateKey !== CLUB_CALENDAR_REMINDER_TEMPLATE_KEY) return null;
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const id = (metadata as Record<string, unknown>).organizationId;
  return typeof id === "string" && id.trim() ? id : null;
}

/**
 * An event announcement is not sent to an address that opted out of it (#838), whenever the opt-out was recorded:
 * this checks right before the provider call, so a person who unsubscribed after the broadcast was queued, or while
 * a retry waited, is still honoured. The row ends SUPPRESSED with the reason, and the skip is audited (ids and scope
 * only, never the address). Whether the announcement is essential is decided here, from the announcement as it is now
 * (found through the message's `announcementId`, which a retry copy keeps), so marking or clearing it affects every
 * message still queued. A message with no announcement behind it (a staff-chosen batch) is never essential. Every other
 * kind of message is untouched: only announcements can be opted out of.
 *
 * It fails closed: if the opt-out cannot be looked up, the message is retried later, never sent.
 *
 * The result says what happened, because the caller must treat the cases differently: `false` (go on and send),
 * `"suppressed"` (this call ended the message as SUPPRESSED), `"retry"` (the check failed and the message was put back
 * for a later attempt, so anything prepared for it, such as its private link, must be kept), and `"lost"` (the lock was
 * no longer ours, so someone else owns the message and nothing here was recorded). Only `"suppressed"` means the
 * prepared body is unused for good.
 */
type OptOutCheckResult = false | "suppressed" | "retry" | "lost";

async function suppressIfAnnouncementOptedOut(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  policy: AnnouncementPolicy,
  at: Date,
): Promise<OptOutCheckResult> {
  if (isRegistrationRequestMessage(message.metadata)) return false;
  // A deadline reminder has no event (#910): only an opt-out of ALL announcements can apply, which an event id no
  // row carries ("") cannot match as an EVENT one. Deadlines are essential (#915), so the switch is off and a
  // reminder skips this check; provider suppression is checked elsewhere. Announcements need their event as before.
  // A club calendar reminder (#1700) is event-less the same way, but it does honour an opt-out of ALL announcements.
  const calendarReminder = message.templateKey === CLUB_CALENDAR_REMINDER_TEMPLATE_KEY;
  // A club message (#1691) is event-less and honours an opt-out of ALL announcements the same way.
  const clubMessage = message.templateKey === CLUB_MESSAGE_TEMPLATE_KEY;
  // A youth director message (#1685) is event-less too, with no club: only an opt-out of ALL announcements applies.
  const youthMessage = message.templateKey === YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY;
  const reminder = message.templateKey === DEADLINE_REMINDER_TEMPLATE_KEY || calendarReminder;
  if (!calendarReminder && !clubMessage && !youthMessage && (reminder ? !deadlineRemindersHonourAnnouncementOptOut() : (!isOptOutEligibleTemplate(message.templateKey) || !message.eventId))) return false;
  const draftReminder = message.templateKey === CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY;
  const optOutEventId = message.eventId ?? "";
  const failClosed = async (code: string, text: string, error?: unknown): Promise<OptOutCheckResult> => {
    if (error) logError("Unable to check an announcement opt-out; the message will be retried.", error);
    const outcome = await finalizeFailedAttempt(prisma, message, { code, message: text, retryable: true }, at, true);
    return outcome.finalized ? "retry" : "lost";
  };
  if (!policy.lookupOptOut) {
    return failClosed("OPT_OUT_CHECK_UNAVAILABLE", "Announcement opt-outs could not be checked, so the message was not sent.");
  }
  let scope: AnnouncementOptOutScope | null;
  try {
    const clubId = clubMessageOrganizationId(message);
    scope = clubId
      ? (calendarReminder
        ? await policy.lookupOptOut(message.recipientEmail, optOutEventId, clubId, true)
        : await policy.lookupOptOut(message.recipientEmail, optOutEventId, clubId))
      : await policy.lookupOptOut(message.recipientEmail, optOutEventId);
    if (scope && !reminder) {
      const announcementId = announcementIdOf(message.metadata);
      if (announcementId && policy.isEssential && await policy.isEssential(announcementId, optOutEventId)) return false;
    }
  } catch (error) {
    return failClosed("OPT_OUT_CHECK_FAILED", "Could not confirm the recipient had not opted out, so the message was not sent.", error);
  }
  if (!scope) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "SUPPRESSED", lockedAt: null, lockToken: null, lastError: youthMessage ? youthDirectorMessageOptOutSkipMessage(scope) : clubMessage ? clubMessageOptOutSkipMessage(scope) : calendarReminder ? clubCalendarReminderOptOutSkipMessage(scope) : reminder ? reminderOptOutSkipMessage(scope) : draftReminder ? clubDraftReminderOptOutSkipMessage(scope) : announcementOptOutSkipMessage(scope) },
  });
  if (updated.count !== 1) return "lost";
  await prisma.auditLog.create({
    data: {
      eventId: message.eventId ?? undefined,
      action: youthMessage ? "YOUTH_DIRECTOR_MESSAGE_SKIPPED_OPTED_OUT" : clubMessage ? "CLUB_MESSAGE_SKIPPED_OPTED_OUT" : calendarReminder ? "CLUB_CALENDAR_REMINDER_SKIPPED_OPTED_OUT" : reminder ? "DEADLINE_REMINDER_SKIPPED_OPTED_OUT" : draftReminder ? "CLUB_DRAFT_REMINDER_SKIPPED_OPTED_OUT" : "EVENT_ANNOUNCEMENT_SKIPPED_OPTED_OUT",
      entityType: "MessageOutbox",
      entityId: message.id,
      correlationId: randomUUID(),
      summary: youthMessage
        ? "Skipped a youth director message because the recipient opted out of announcements."
        : clubMessage
        ? (scope === "CLUB" ? "Skipped a club message because the recipient opted out of this club's messages." : "Skipped a club message because the recipient opted out of announcements.")
        : calendarReminder
        ? (scope === "CLUB_CALENDAR" ? "Skipped a club calendar reminder because the recipient opted out of this club's calendar reminders." : "Skipped a club calendar reminder because the recipient opted out of announcements.")
        : reminder
        ? "Skipped a deadline reminder because the recipient opted out of announcements."
        : draftReminder
          ? "Skipped a club registration reminder because the recipient opted out of announcements."
          : "Skipped an event announcement because the recipient opted out of announcements.",
      metadata: { messageId: message.id, scope },
    },
  });
  return "suppressed";
}

/**
 * Whether the recipient's address is suppressed (#863): a hard bounce or spam complaint stops ALL email to it, every kind
 * of message, until a system administrator re-enables it. The decision is `checkRecipientDeliverable` in
 * `effective-delivery.ts`; this is where the one delivery worker every send path ends in applies it, right before the
 * provider call (and again after the body is prepared, in case a report arrived meanwhile). The row ends SUPPRESSED with
 * the reason and the skip is audited (ids only, never the address).
 *
 * Fails closed like the opt-out check: if the lookup fails the message is retried later, never sent. The result values
 * mean the same as `OptOutCheckResult`. The suppression table is a required part of `DeliveryPrisma`, so the check can
 * never be skipped by leaving it out.
 */
async function suppressIfAddressSuppressed(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  at: Date,
): Promise<OptOutCheckResult> {
  const table = prisma.emailAddressSuppression;
  let decision: Awaited<ReturnType<typeof checkRecipientDeliverable>>;
  try {
    decision = await checkRecipientDeliverable({ emailAddressSuppression: table }, message.recipientEmail);
  } catch (error) {
    logError("Unable to check whether an address is suppressed; the message will be retried.", error);
    const outcome = await finalizeFailedAttempt(
      prisma,
      message,
      { code: "ADDRESS_SUPPRESSION_CHECK_FAILED", message: "Could not confirm the address can receive email, so the message was not sent.", retryable: true },
      at,
      true,
    );
    return outcome.finalized ? "retry" : "lost";
  }
  if (decision.deliverable) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "SUPPRESSED", lockedAt: null, lockToken: null, lastError: decision.note },
  });
  if (updated.count !== 1) return "lost";
  await prisma.auditLog.create({
    data: {
      eventId: message.eventId ?? undefined,
      action: "EMAIL_SKIPPED_ADDRESS_SUPPRESSED",
      entityType: "MessageOutbox",
      entityId: message.id,
      correlationId: randomUUID(),
      summary: "Skipped an email because the address had a permanent bounce or a spam complaint.",
      metadata: { messageId: message.id, reason: decision.suppression.reason },
    },
  });
  return "suppressed";
}

/**
 * The unsubscribe links for an announcement: the page for the message body and the one-click endpoint for the header.
 * The token is opaque and recorded when it is issued. Gmail and Yahoo only honour an https one-click URL, so in
 * production a base URL that is not https omits the headers (and warns) rather than sending a link that cannot work.
 */
async function announcementUnsubscribeLinks(message: ClaimedMessage, policy: AnnouncementPolicy) {
  if (isRegistrationRequestMessage(message.metadata)) return null;
  // A club message (#1691) has no event: its link is tied to its club (#2085) and offers to stop that club's messages.
  // A club calendar reminder (#2088) gets the same kind of link, for that club's calendar reminders.
  const calendarReminder = message.templateKey === CLUB_CALENDAR_REMINDER_TEMPLATE_KEY;
  const clubMessage = message.templateKey === CLUB_MESSAGE_TEMPLATE_KEY;
  const youthMessage = message.templateKey === YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY;
  if (!message.recipientEmail.trim()) return null;
  if (!clubMessage && !youthMessage && !calendarReminder && (!isOptOutEligibleTemplate(message.templateKey) || !message.eventId)) return null;
  // Any failure here is transient and says nothing a person could act on: a typed, retryable error with a generic
  // message, so no raw error text is stored on the message.
  let token: string;
  let base: string;
  try {
    if (!policy.issueToken) throw new Error("no token issuer");
    const clubId = clubMessageOrganizationId(message);
    token = clubId
      ? (calendarReminder
        ? await policy.issueToken(message.recipientEmail, message.eventId ?? "", clubId, true)
        : await policy.issueToken(message.recipientEmail, message.eventId ?? "", clubId))
      : await policy.issueToken(message.recipientEmail, message.eventId ?? "");
    base = getServerEnv().APP_BASE_URL;
  } catch (error) {
    logError("Unable to prepare an unsubscribe link; the message will be retried.", error);
    throw new EmailProviderRequestError(
      "The unsubscribe link could not be prepared, so the message was not sent. It will be tried again.",
      "UNSUBSCRIBE_LINK_UNAVAILABLE",
      true,
      0,
    );
  }
  const headersAllowed = unsubscribeHeadersAllowed(base, process.env.NODE_ENV);
  if (!headersAllowed) {
    logWarn("APP_BASE_URL is not https, so announcements go out without List-Unsubscribe headers.", { messageId: message.id });
  }
  return {
    pageUrl: new URL(unsubscribePagePath(token), base).toString(),
    oneClickUrl: headersAllowed ? new URL(unsubscribeApiPath(token), base).toString() : null,
  };
}

const INVOICE_REPLACED_REASON ="Invoice version superseded";

/** Cancels (and audits, ids only) an invoice message whose version is no longer FINALIZED. Returns true when it did. */
async function cancelIfInvoiceReplaced(
  prisma: DeliveryPrisma,
  message: { id: string; eventId: string | null; templateKey: string; lockToken: string },
) {
  if (message.templateKey !== "INVOICE_DELIVERY") return false;
  const replaced = await prisma.invoiceDeliveryRecipient.findFirst({
    where: { messageOutboxId: message.id, delivery: { invoiceVersion: { status: { not: "FINALIZED" } } } },
    select: { id: true },
  });
  if (!replaced) return false;
  const updated = await prisma.messageOutbox.updateMany({
    where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
    data: { status: "CANCELLED", lockedAt: null, lockToken: null, lastError: "The invoice was replaced by a newer version before this was sent." },
  });
  if (updated.count === 1) {
    await prisma.auditLog.create({
      data: {
        eventId: message.eventId,
        action: "INVOICE_MESSAGE_CANCELLED",
        entityType: "MessageOutbox",
        entityId: message.id,
        correlationId: randomUUID(),
        summary: "Cancelled an invoice email because its invoice version was superseded.",
        metadata: { messageId: message.id, reason: INVOICE_REPLACED_REASON },
      },
    });
  }
  return true;
}

/**
 * The System report's test email (#1383) is one-shot: only a run that names its id may claim or recover it, so the
 * scheduled sweep never sends it, retries it or re-sends it after a stale lock.
 */
const SWEEP_SKIPS_SYSTEM_TEST = { templateKey: { not: "SYSTEM_TEST_EMAIL" } } as const;

/** How long a test email may sit PENDING before the sweep closes it unsent. */
const SYSTEM_TEST_ABANDONED_PENDING_MS = 5 * 60 * 1000;

/**
 * Closes System report test emails nobody finished (#1383), without sending them: PENDING for about 5 minutes (the
 * process stopped before its own cleanup), or PROCESSING past the usual lock timeout. They end CANCELLED with a fixed
 * error code, so they do not sit in the queue or in its health counts.
 */
async function closeAbandonedSystemTests(prisma: DeliveryPrisma, now: Date) {
  const base = { templateKey: "SYSTEM_TEST_EMAIL" as const, eventId: null };
  const data = { status: "CANCELLED" as const, failedAt: now, lockedAt: null, lockToken: null, lastError: "SYSTEM_TEST_ABANDONED" };
  await prisma.messageOutbox.updateMany({
    where: { ...base, status: "PENDING", createdAt: { lte: new Date(now.getTime() - SYSTEM_TEST_ABANDONED_PENDING_MS) } },
    data,
  });
  await prisma.messageOutbox.updateMany({
    where: { ...base, status: "PROCESSING", lockedAt: { lte: new Date(now.getTime() - EMAIL_DELIVERY_LOCK_TIMEOUT_MS) } },
    data,
  });
}

async function recoverStaleClaims(
  prisma: DeliveryPrisma,
  scope: OutboxScope,
  messageIds: string[] | undefined,
  now: Date,
  provider: EmailProviderName = getActiveEmailProviderName(),
) {
  const staleBefore = new Date(now.getTime() - EMAIL_DELIVERY_LOCK_TIMEOUT_MS);
  const candidates = await prisma.messageOutbox.findMany({
    where: {
      ...scope,
      status: "PROCESSING",
      lockedAt: { lte: staleBefore },
      ...(messageIds ? { id: { in: messageIds } } : SWEEP_SKIPS_SYSTEM_TEST),
    },
    orderBy: { lockedAt: "asc" },
    take: EMAIL_DELIVERY_BATCH_SIZE,
    select: {
      id: true,
      attemptCount: true,
      lockToken: true,
      lockedAt: true,
      provider: true,
    },
  });
  const recoveredIds: string[] = [];
  for (const candidate of candidates) {
    const recovered = await prisma.$transaction(async (tx) => {
      const recoveryToken = randomUUID();
      const reserved = await tx.messageOutbox.updateMany({
        where: {
          id: candidate.id,
          status: "PROCESSING",
          lockToken: candidate.lockToken,
          lockedAt: candidate.lockedAt,
        },
        data: { lockToken: recoveryToken },
      });
      if (reserved.count !== 1) return false;

      const attemptNumber = candidate.attemptCount + 1;
      const terminal = attemptNumber >= MAX_EMAIL_DELIVERY_ATTEMPTS;
      const completedAt = now;
      const availableAt = new Date(now.getTime() + emailRetryDelayMs(attemptNumber));
      await tx.messageDeliveryAttempt.create({
        data: {
          messageOutboxId: candidate.id,
          attemptNumber: await nextAttemptRowNumber(tx, candidate.id, candidate.attemptCount),
          // The stamp written before the backup is called: Resend may have accepted it, so history must see the backup.
          // Honoured even if the backup has been switched off since, so a later re-enable still pins it to Resend.
          provider: candidate.provider === "RESEND" ? "RESEND" : provider,
          status: "FAILED",
          errorCode: "STALE_DELIVERY_LOCK",
          errorMessage: terminal
            ? "The email worker stopped before completing this attempt."
            : "The email worker stopped before completing this attempt; the message was rescheduled.",
          providerMetadata: {
            retryable: !terminal,
            recoveredStaleLock: true,
            ...(terminal ? {} : { nextAvailableAt: availableAt.toISOString() }),
          },
          startedAt: candidate.lockedAt ?? completedAt,
          completedAt,
        },
      });
      await tx.messageOutbox.update({
        where: { id: candidate.id },
        data: {
          status: terminal ? "FAILED" : "PENDING",
          attemptCount: attemptNumber,
          availableAt: terminal ? completedAt : availableAt,
          lockedAt: null,
          lockToken: null,
          failedAt: terminal ? completedAt : null,
          providerDeliveryStatus: terminal ? "FAILED" : undefined,
          providerStatusAt: terminal ? completedAt : undefined,
          lastError: terminal
            ? "Email delivery stopped before completion after the maximum number of attempts."
            : "Email delivery stopped before completion and was rescheduled.",
        },
      });
      // Out of attempts: a club form link that never arrived must not stay live (#610). A message with no link matches nothing.
      if (terminal) {
        await retireClubFormLinkForMessage(tx, candidate.id, completedAt);
        await retireClubMadeFormLinkForMessage(tx, candidate.id, completedAt);
        await retireHealthRecordLinkForMessage(tx, candidate.id, completedAt);
      }
      return true;
    });
    if (recovered) recoveredIds.push(candidate.id);
  }
  return recoveredIds;
}

async function claimNextMessage(
  prisma: DeliveryPrisma,
  scope: OutboxScope,
  messageIds: string[] | undefined,
  now: Date,
  /** The run's configured provider: a claim resets the row's provider to it (see the backup stamp, #1444). */
  resetProvider?: EmailProviderName,
): Promise<ClaimedMessage | null> {
  for (let collision = 0; collision < 5; collision += 1) {
    const lockToken = randomUUID();
    const claimed = await prisma.$transaction(async (tx) => {
      const message = await tx.messageOutbox.findFirst({
        where: {
          ...scope,
          status: "PENDING",
          availableAt: { lte: now },
          attemptCount: { lt: MAX_EMAIL_DELIVERY_ATTEMPTS },
          ...(messageIds ? { id: { in: messageIds } } : SWEEP_SKIPS_SYSTEM_TEST),
        },
        orderBy: [{ availableAt: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          eventId: true,
          accountUserId: true,
          accountAttendeeId: true,
          templateKey: true,
          registrationId: true,
          recipientKind: true,
          recipientEmail: true,
          senderNameSnapshot: true,
          senderEmailSnapshot: true,
          replyToEmailSnapshot: true,
          subjectSnapshot: true,
          bodyTextSnapshot: true,
          bodyHtmlSnapshot: true,
          preheaderSnapshot: true,
          metadata: true,
          attachment: { select: { filename: true, contentType: true, sha256: true, content: true } },
          registration: { select: { clubRegistration: { select: { id: true } } } },
          files: {
            orderBy: [{ disposition: "asc" }, { position: "asc" }],
            select: {
              disposition: true,
              linkId: true,
              linkExpiresAt: true,
              file: { select: { id: true, filename: true, contentType: true, sizeBytes: true, sha256: true, storageKey: true } },
            },
          },
          registrationThemeVersionId: true,
          attemptCount: true,
        },
      });
      if (!message) return { kind: "empty" as const };
      const updated = await tx.messageOutbox.updateMany({
        where: {
          id: message.id,
          status: "PENDING",
          availableAt: { lte: now },
          attemptCount: message.attemptCount,
        },
        data: {
          status: "PROCESSING",
          lockToken,
          lockedAt: now,
          // The RESEND stamp means "THIS claim handed the message to the backup" and nothing older: every claim starts
          // from the configured provider, so a stamp left by an earlier claim can never pin a crash recovery to Resend.
          ...(resetProvider ? { provider: resetProvider } : {}),
        },
      });
      if (updated.count !== 1) return { kind: "collision" as const };
      return {
        kind: "claimed" as const,
        message: {
          ...message,
          lockToken,
          startedAt: now,
        },
      };
    });
    if (claimed.kind === "empty") return null;
    if (claimed.kind === "claimed") return claimed.message;
  }
  return null;
}

/**
 * The row number of the next attempt. A quota deferral (#860) is recorded but not counted in `attemptCount`, so the
 * two can differ: numbering from the highest row keeps (message, attemptNumber) unique.
 */
export async function nextAttemptRowNumber(
  tx: Pick<PrismaClient, "messageDeliveryAttempt">,
  messageId: string,
  attemptCount: number,
) {
  const highest = await tx.messageDeliveryAttempt.aggregate({
    where: { messageOutboxId: messageId },
    _max: { attemptNumber: true },
  });
  return Math.max(attemptCount, highest._max.attemptNumber ?? 0) + 1;
}

async function finalizeSuccessfulAttempt(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  providerMessageId: string | null,
  completedAt: Date,
  provider: EmailProviderName = getActiveEmailProviderName(),
  fromEmail: string | null = null,
  extraMetadata: Record<string, string | boolean> = {},
) {
  const attemptNumber = message.attemptCount + 1;
  const providerIdempotencyKey = `outbox:${message.id}`;
  return prisma.$transaction(async (tx) => {
    const finalized = await tx.messageOutbox.updateMany({
      where: {
        id: message.id,
        status: "PROCESSING",
        lockToken: message.lockToken,
      },
      data: {
        status: "SENT",
        attemptCount: attemptNumber,
        sentAt: completedAt,
        provider: provider,
        providerMessageId,
        providerDeliveryStatus: "ACCEPTED",
        providerStatusAt: completedAt,
        lockedAt: null,
        lockToken: null,
        lastError: null,
      },
    });
    if (finalized.count !== 1) return false;
    await tx.messageDeliveryAttempt.create({
      data: {
        messageOutboxId: message.id,
        attemptNumber: await nextAttemptRowNumber(tx, message.id, message.attemptCount),
        provider,
        status: "SENT",
        providerMessageId,
        providerMetadata: {
          providerDeliveryStatus: "ACCEPTED",
          idempotencyKey: providerIdempotencyKey,
          realDelivery: true,
          ...extraMetadata,
          // The From address actually used, recorded when the central sender replaced a stored one (#1043).
          ...(fromEmail && fromEmail !== message.senderEmailSnapshot ? { fromEmail, fromReplacedStoredSender: true } : {}),
        },
        startedAt: message.startedAt,
        completedAt,
      },
    });

    // A message SES accepted without an id has nothing to link held events by.
    if (providerMessageId) {
      await tx.messageProviderEvent.updateMany({
        where: {
          provider: provider,
          providerMessageId,
          messageOutboxId: null,
        },
        data: { messageOutboxId: message.id },
      });
      const heldWhere = {
        provider: provider,
        providerMessageId,
        mappedDeliveryStatus: { not: null },
      } as const;
      const heldOrder = [{ occurredAt: "desc" }, { receivedAt: "desc" }] as const;
      let transition: ProviderDeliveryTransition | null;
      if (provider === "SES") {
        // SES events can arrive before the send is recorded (a delivery report racing the SMTP reply). The furthest stage
        // wins, so a held DELIVERED never covers a held bounce (#863).
        const heldEvents = await tx.messageProviderEvent.findMany({
          where: heldWhere,
          orderBy: [...heldOrder],
          select: { eventType: true, occurredAt: true },
        });
        transition = strongestTransition(heldEvents
          .map((event) => mapProviderDeliveryEvent(provider, event.eventType, event.occurredAt))
          .filter((candidate): candidate is ProviderDeliveryTransition => candidate !== null));
      } else {
        const latestEvent = await tx.messageProviderEvent.findFirst({
          where: heldWhere,
          orderBy: [...heldOrder],
          select: {
            eventType: true,
            occurredAt: true,
          },
        });
        transition = latestEvent
          ? mapProviderDeliveryEvent(provider, latestEvent.eventType, latestEvent.occurredAt)
          : null;
      }
      if (transition) {
        await tx.messageOutbox.update({
          where: { id: message.id },
          data: providerTransitionUpdate(transition),
        });
      }
    }
    return true;
  });
}

async function finalizeFailedAttempt(
  prisma: DeliveryPrisma,
  message: ClaimedMessage,
  error: NormalizedEmailDeliveryError,
  completedAt: Date,
  internal = false,
  provider: EmailProviderName = getActiveEmailProviderName(),
  extraMetadata: Record<string, string | boolean> = {},
) {
  const attemptNumber = message.attemptCount + 1;
  // A provider quota is the provider's limit, not this message's fault: it never uses up an attempt, so it can never
  // be what ends the message as FAILED (#860). It is recorded and rescheduled with the hours backoff.
  let quota = error.code === PROVIDER_QUOTA_ERROR_CODE && !internal;
  let gaveUp = false;
  let recordedError = error;
  let reschedule = quota || (error.retryable && attemptNumber < MAX_EMAIL_DELIVERY_ATTEMPTS);
  let availableAt = new Date(completedAt.getTime() + emailRetryDelayMs(attemptNumber, error.code));
  const finalized = await prisma.$transaction(async (tx) => {
    const rowNumber = await nextAttemptRowNumber(tx, message.id, message.attemptCount);
    if (quota) {
      // A quota that has not cleared for 72 hours since the first deferral stops waiting: the message ends FAILED
      // through the normal final-failure path (link withdrawal included), and staff can use Retry failed.
      const first = await tx.messageDeliveryAttempt.findFirst({
        where: { messageOutboxId: message.id, errorCode: PROVIDER_QUOTA_ERROR_CODE },
        orderBy: { completedAt: "asc" },
        select: { completedAt: true },
      });
      if (first?.completedAt && completedAt.getTime() - first.completedAt.getTime() >= PROVIDER_QUOTA_GIVE_UP_MS) {
        gaveUp = true;
        quota = false;
        reschedule = false;
        recordedError = { code: PROVIDER_QUOTA_ERROR_CODE, message: PROVIDER_QUOTA_GAVE_UP_MESSAGE, retryable: false };
      }
    }
    if (quota) {
      // Each quota rejection backs off longer than the last: the exponent counts the attempts recorded so far.
      const recorded = await tx.messageDeliveryAttempt.aggregate({
        where: { messageOutboxId: message.id },
        _max: { attemptNumber: true },
      });
      availableAt = new Date(completedAt.getTime() + emailRetryDelayMs((recorded._max.attemptNumber ?? 0) + 1, error.code));
    }
    const updated = await tx.messageOutbox.updateMany({
      where: {
        id: message.id,
        status: "PROCESSING",
        lockToken: message.lockToken,
      },
      data: {
        status: reschedule ? "PENDING" : "FAILED",
        attemptCount: quota ? message.attemptCount : attemptNumber,
        availableAt: reschedule ? availableAt : completedAt,
        lockedAt: null,
        lockToken: null,
        failedAt: reschedule ? null : completedAt,
        provider: internal ? undefined : provider,
        providerDeliveryStatus: reschedule || internal ? undefined : "FAILED",
        providerStatusAt: reschedule || internal ? undefined : completedAt,
        lastError: recordedError.message,
      },
    });
    if (updated.count !== 1) return false;
    await tx.messageDeliveryAttempt.create({
      data: {
        messageOutboxId: message.id,
        attemptNumber: rowNumber,
        provider: internal ? "INTERNAL" : provider,
        status: "FAILED",
        errorCode: recordedError.code,
        errorMessage: recordedError.message,
        providerMetadata: {
          retryable: recordedError.retryable,
          ...(gaveUp ? { quotaGaveUp: true } : {}),
          rescheduled: reschedule,
          ...(quota ? { quotaDeferred: true } : {}),
          ...(reschedule ? { nextAvailableAt: availableAt.toISOString() } : {}),
          idempotencyKey: `outbox:${message.id}`,
          // A failed pre-send check (no provider was called) is not a real delivery attempt.
          realDelivery: !internal,
          ...extraMetadata,
        },
        startedAt: message.startedAt,
        completedAt,
      },
    });
    return true;
  });
  return { finalized, rescheduled: finalized && reschedule, quota: finalized && quota, gaveUp: finalized && gaveUp };
}

/** A message that will never arrive (failed for good, or held back for its address) must not leave its private link live (#610). */
async function retireUndeliveredLinks(prisma: DeliveryPrisma, message: ClaimedMessage, at: Date) {
  if (message.templateKey === CLUB_FORM_LINK_TEMPLATE_KEY) {
    try {
      await retireClubFormLinkForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a club form link after its email finally failed.", retireError);
    }
  }
  if (message.templateKey === CLUB_MADE_FORM_LINK_TEMPLATE_KEY) {
    try {
      await retireClubMadeFormLinkForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a club-made form link after its email finally failed.", retireError);
    }
  }
  if (message.templateKey === STAFF_DRAFT_LINK_TEMPLATE_KEY) {
    try {
      await retireStaffDraftLinkForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a staff-started registration link after its email finally failed.", retireError);
    }
  }
  if (message.templateKey === NEW_CLUB_APPLICATION_INVITE_TEMPLATE_KEY) {
    try {
      await retireNewClubInviteForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a new club application link after its email finally failed.", retireError);
    }
  }
  if (message.templateKey === VISITING_CLUB_INVITE_TEMPLATE_KEY) {
    try {
      await retireVisitingInviteForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a visiting club link after its email finally failed.", retireError);
    }
  }
  if (message.templateKey === HEALTH_RECORD_LINK_TEMPLATE_KEY) {
    try {
      await retireHealthRecordLinkForMessage(prisma as unknown as PrismaClient, message.id, at);
    } catch (retireError) {
      logError("Unable to withdraw a health record link after its email finally failed.", retireError);
    }
  }
}

/**
 * The site's own origin, the only one a plain-text link may become a button for (#1443). Read from the environment
 * directly, as `getServerEnv` would, because that function caches the whole environment on first use and a delivery
 * run must not be the thing that freezes it.
 */
function siteOrigins() {
  try {
    return [new URL(process.env.APP_BASE_URL || "http://localhost:3000").origin];
  } catch {
    return [];
  }
}

async function runDeliveryLoop(
  scope: OutboxScope,
  options: {
    messageIds?: string[];
    limit?: number;
    dependencies?: ExternalEmailDeliveryDependencies;
    /** The System report tester's "send through the backup": every message of this run goes straight to the backup. */
    useBackup?: boolean;
  },
): Promise<ExternalEmailQueueResult> {
  const dependencies = options.dependencies ?? {};
  const prisma = resolvePrisma(dependencies);
  const configuration = resolveConfiguration(dependencies);
  // What this run actually uses, not what the environment says later.
  const configuredProvider = providerNameForConfiguration(configuration);
  // The backup (#1444) exists only beside Amazon SES. With none, every branch below is the code that ran before it.
  const backup = isSesEmailConfiguration(configuration)
    ? (dependencies.backupConfiguration !== undefined ? dependencies.backupConfiguration : getBackupEmailConfiguration())
    : null;
  const forceBackup = options.useBackup === true;
  if (forceBackup && !backup) {
    throw new ExternalEmailDeliveryError("EXTERNAL_EMAIL_NOT_CONFIGURED", "The backup email service is not set up on this server.");
  }
  // Set when the SES pre-flight failed and the backup took over the run: the code, never provider text.
  let primaryDownCode: string | null = null;
  let primaryDownError: EmailProviderRequestError | EmailProviderConfigurationError | null = null;
  const sendEmail = dependencies.sendEmail ?? sendEmailWithProvider;
  const now = dependencies.now ?? (() => new Date());
  const optOutTable = prisma.emailAnnouncementOptOut;
  const tokenTable = prisma.emailUnsubscribeToken;
  const announcementTable = prisma.announcement;
  const announcementPolicy: AnnouncementPolicy = {
    lookupOptOut: dependencies.findAnnouncementOptOut
      ?? (optOutTable
        ? (email: string, eventId: string, organizationId?: string, calendar?: boolean) => findAnnouncementOptOut({ emailAnnouncementOptOut: optOutTable }, email, eventId, organizationId, calendar)
        : null),
    isEssential: dependencies.isAnnouncementEssential
      ?? (announcementTable
        // Scoped to the message's own event: an id from another event is not found, so it is never essential.
        ? async (announcementId: string, eventId: string) => (await announcementTable.findFirst({ where: { id: announcementId, eventId }, select: { isEssential: true } }))?.isEssential === true
        : null),
    issueToken: dependencies.issueUnsubscribeToken
      ?? (tokenTable
        ? (email: string, eventId: string, organizationId?: string, calendar?: boolean) => issueUnsubscribeToken({ emailUnsubscribeToken: tokenTable }, { email, eventId, organizationId, calendar })
        : null),
  };
  const fileCache = new BoundedFileCache();
  const emailLookSource = dependencies.emailLookSource === undefined
    ? (dependencies.prisma ? null : defaultEmailLookSource)
    : dependencies.emailLookSource;
  // The From address of event email is always the platform's central sender (#1043), even for a message queued
  // before the change under an event's own address. Account email (no event) keeps its own sender.
  const centralFromEmail = scope.eventId !== null && prisma.platformSettings
    ? (await prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { defaultSenderEmail: true } }))
      ?.defaultSenderEmail?.trim() || null
    : null;
  // The header names and help contact (#1443), read once for the whole run, not per message.
  const layoutSettings = dependencies.emailLayoutSettings ?? await loadEmailLayoutSettings(prisma);
  const uniqueMessageIds = options.messageIds
    ? [...new Set(options.messageIds)]
    : undefined;
  const limit = Math.max(
    1,
    Math.min(EMAIL_DELIVERY_BATCH_SIZE, options.limit ?? EMAIL_DELIVERY_BATCH_SIZE)
  );

  if (!uniqueMessageIds && scope.eventId === null) await closeAbandonedSystemTests(prisma, now());
  const recoveredIds = await recoverStaleClaims(
    prisma,
    scope,
    uniqueMessageIds,
    now(),
    configuredProvider,
  );
  const result: ExternalEmailQueueResult = {
    recoveredIds,
    sentIds: [],
    failedIds: [],
    rescheduledIds: [],
  };
  // Only when something is due, so an empty sweep or an inline send with nothing to do never opens an SMTP login.
  // Bad credentials stop here, before any message is claimed or any attempt is spent; an unreachable provider
  // ends the run quietly (nothing claimed, the next run tries again) instead of waiting through two timeouts.
  if ((dependencies.preflight || !dependencies.sendEmail) && isSesEmailConfiguration(configuration) && !forceBackup) {
    const due = await prisma.messageOutbox.findFirst({
      where: {
        ...scope,
        ...(uniqueMessageIds ? {} : SWEEP_SKIPS_SYSTEM_TEST),
        status: "PENDING",
        availableAt: { lte: now() },
        attemptCount: { lt: MAX_EMAIL_DELIVERY_ATTEMPTS },
        ...(uniqueMessageIds ? { id: { in: uniqueMessageIds } } : {}),
      },
      select: { id: true },
    });
    if (due) {
      try {
        await (dependencies.preflight ?? preflightEmailProvider)(configuration);
      } catch (error) {
        // With a backup, an SES that is unreachable or refuses the login does not stop the run: this run's messages go
        // straight through the backup, and each attempt records why.
        if (backup && (error instanceof EmailProviderConfigurationError || error instanceof EmailProviderRequestError)) {
          primaryDownCode = primaryFaultCode(error);
          primaryDownError = error;
          logWarn("Amazon SES failed its pre-flight; this run sends through the backup email service.", { code: primaryDownCode });
        } else {
          if (error instanceof EmailProviderConfigurationError) {
            throw new ExternalEmailDeliveryError("EXTERNAL_EMAIL_NOT_CONFIGURED", error.message, result);
          }
          if (error instanceof EmailProviderRequestError) {
            logWarn("The email provider could not be reached before a delivery run; nothing was claimed.", { code: error.code });
            return result;
          }
          throw error;
        }
      }
    }
  }
  for (let processed = 0; processed < limit; processed += 1) {
    const message = await claimNextMessage(
      prisma,
      scope,
      uniqueMessageIds,
      now(),
      configuredProvider,
    );
    if (!message) break;
    // An invoice email is sent only while its version is still FINALIZED (#168): one a revision replaced is cancelled, never sent.
    if (await cancelIfInvoiceReplaced(prisma, message)) continue;
    if (await cancelIfLodgingStale(prisma, message, now())) continue;
    if (await cancelIfClubDraftReminderObsolete(prisma, message, now())) continue;
    if (await cancelIfClubCalendarReminderObsolete(prisma, message, now())) continue;
    if (await cancelIfClubPlanEmailObsolete(prisma, message, now())) continue;
    if (await skipIfYouthConsentRemoved(prisma, message, now())) continue;
    if (await suppressIfAnnouncementOptedOut(prisma, message, announcementPolicy, now())) continue;
    // A suppressed address (hard bounce or complaint, #863) receives nothing, of any kind. Checked before the body is
    // prepared so no private link is minted for a message that will not go.
    const earlyAddressCheck = await suppressIfAddressSuppressed(prisma, message, now());
    if (earlyAddressCheck) {
      if (earlyAddressCheck === "suppressed") await retireUndeliveredLinks(prisma, message, now());
      continue;
    }
    let preparedBody: PreparedEmailBody | null = null;
    // Which provider this attempt ended up with, and the failover facts to record on its row (#1444).
    let attemptProvider: EmailProviderName = configuredProvider;
    let attemptFacts: Record<string, string | boolean> = {};
    try {
      const prepareBodyText = dependencies.prepareBodyText
        ?? (scope.eventId === null
          ? prepareAccountEmailBody
          : prepareEmailBodyForDelivery);
      preparedBody = await prepareBodyText({
        messageId: message.id,
        registrationId: message.registrationId,
        accountUserId: message.accountUserId,
        accountAttendeeId: message.accountAttendeeId,
        templateKey: message.templateKey,
        bodyText: message.bodyTextSnapshot,
        bodyHtml: message.bodyHtmlSnapshot,
        now: message.startedAt,
      });
      // A one-time-link placeholder left in the formatted part must never reach a recipient.
      if (DESIGNED_BODY_TEMPLATE_KEYS.has(message.templateKey) && preparedBody.bodyHtml && UNREPLACED_SENTINEL.test(preparedBody.bodyHtml)) {
        throw new Error("The message's formatted part still holds a link placeholder, so it was not sent.");
      }
      // A stored attachment must still be the file that was recorded; a mismatch is a definitive failure, never a send.
      if (message.attachment && createHash("sha256").update(message.attachment.content).digest("hex") !== message.attachment.sha256) {
        throw new Error("The attachment no longer matches its recorded hash, so the message was not sent.");
      }
      // Staff attachments and embedded images (#824). Built from the row's own file references on every attempt, so a
      // retry sends exactly what the first attempt would have.
      const partDependencies = resolveEmailPartDependencies(dependencies, fileCache);
      const parts = await buildEmailParts(
        { bodyHtml: preparedBody.bodyHtml ?? null, files: message.files ?? [] },
        partDependencies,
      );
      if (parts.unembeddedImageCount > 0) {
        // Not an error (the QR's remote address still works), but worth seeing if it becomes common.
        logWarn("Check-in QR images were left as remote links.", { messageId: message.id, count: parts.unembeddedImageCount });
      }
      // Files sent as private links (#178): the links are made here, from the row, and never stored.
      const documentLinks = documentLinkSection(message.files ?? [], getServerEnv().APP_BASE_URL, now());
      // Checked again immediately before the provider call, so a revision that committed while the body was prepared cannot slip one out.
      if (await cancelIfInvoiceReplaced(prisma, message)) continue;
      if (await cancelIfLodgingStale(prisma, message, now())) continue;
      if (await cancelIfScheduledEmailObsolete(prisma, message, now(), preparedBody)) continue;
      if (await cancelIfClubDraftReminderObsolete(prisma, message, now())) continue;
      if (await cancelIfClubCalendarReminderObsolete(prisma, message, now())) continue;
      if (await cancelIfClubPlanEmailObsolete(prisma, message, now())) continue;
      if (await skipIfYouthConsentRemoved(prisma, message, now())) continue;
      // And the opt-out again (#838): someone may have unsubscribed while the message was being prepared. An essential
      // announcement still goes. The private link minted for the body is unused, so it is withdrawn.
      const recheck = await suppressIfAnnouncementOptedOut(prisma, message, announcementPolicy, now());
      if (recheck) {
        // Withdraw the private link only when this call really ended the message. A retry keeps it (the same link is
        // reused on the next attempt, and a revoked one would end the message as failed), and a lost lock is not ours.
        if (recheck === "suppressed") {
          await preparedBody.revokeOnDefinitiveFailure?.().catch((revokeError: unknown) => {
            logError("Unable to revoke an unused private registration link after an announcement was skipped.", revokeError);
          });
        }
        continue;
      }
      // And the address once more (#863): a bounce or complaint may have been reported while the body was prepared.
      const addressRecheck = await suppressIfAddressSuppressed(prisma, message, now());
      if (addressRecheck) {
        if (addressRecheck === "suppressed") {
          await preparedBody.revokeOnDefinitiveFailure?.().catch((revokeError: unknown) => {
            logError("Unable to revoke an unused private registration link after an address was found suppressed.", revokeError);
          });
          await retireUndeliveredLinks(prisma, message, now());
        }
        continue;
      }
      // Announcements carry an unsubscribe link in the body and the one-click headers (#838).
      const unsubscribe = await announcementUnsubscribeLinks(message, announcementPolicy);
      const layout = emailLayoutContent({
        templateKey: message.templateKey,
        settings: layoutSettings,
        // A club registration, or an invoice sent to a club director (an invoice row has no registration).
        clubRegistration: emailIsClubLinked({ clubRegistration: Boolean(message.registration?.clubRegistration), recipientKind: message.recipientKind }),
        recipientEmail: message.recipientEmail,
        replyToEmail: message.replyToEmailSnapshot,
        eventScoped: message.eventId !== null,
        whyLineOverride: message.templateKey === CLUB_CALENDAR_REMINDER_TEMPLATE_KEY ? (isFamilyCalendarReminder(message.metadata) ? CLUB_CALENDAR_FAMILY_WHY_LINE : isStaffCalendarReminder(message.metadata) ? CLUB_CALENDAR_STAFF_WHY_LINE : null) : null,
      });
      // Only a row with an HTML snapshot is flattened; a pre-HTML text-only row goes out word for word. Every text part
      // ends with the same footer block as the HTML (#1443), continuing the unsubscribe block when there is one.
      const bodyTextForSend = appendEmailPlainTextFooter(
        // A problem report copy quotes a person's own words, so its text part is never flattened as Markdown (#1715).
        withDocumentLinks((parts.bodyHtml && message.templateKey !== "PROBLEM_REPORT_COPY" && message.templateKey !== "SUPPORT_REQUEST_REPLY" && message.templateKey !== "SUPPORT_REQUEST_ASSIGNED" && message.templateKey !== "BLOCK_EMAIL_TEST" && message.templateKey !== "MONTHLY_RECORD_REMINDER" && !DESIGNED_BODY_TEMPLATE_KEYS.has(message.templateKey) && !isBlockEmailRow(message) ? markdownToPlainText : (text: string) => text)(preparedBody.bodyText), documentLinks?.text) + (unsubscribe
          ? `\n\n--\n${message.templateKey === CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY ? "To stop getting reminders and announcements for this event, or change what you get" : message.templateKey === YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY ? "To stop all announcements and reminders from the conference, or change what you get" : message.templateKey === CLUB_MESSAGE_TEMPLATE_KEY ? "To stop getting messages from this club, or change what you get" : message.templateKey === CLUB_CALENDAR_REMINDER_TEMPLATE_KEY ? "To stop getting calendar reminders from this club, or change what you get" : "To stop getting event announcements, or change what you get"}: ${unsubscribe.pageUrl}`
          : ""),
        layout,
        { separator: !unsubscribe },
      );
      const eventLook = await resolveMessageEmailLook(prisma, message, emailLookSource, partDependencies.appOrigin());
      const emailInput: EmailDeliveryInput = {
        fromName: message.senderNameSnapshot,
        fromEmail: centralFromEmail ?? message.senderEmailSnapshot ?? "",
        toEmail: message.recipientEmail,
        replyToEmail: message.replyToEmailSnapshot,
        subject: message.subjectSnapshot,
        bodyText: bodyTextForSend,
        listUnsubscribe: unsubscribe?.oneClickUrl ? { url: unsubscribe.oneClickUrl } : null,
        // Wrapped in the one shared layout (#1443). A body fragment was rendered at enqueue from the same template and
        // context as the text snapshot, where trusted and untrusted token spans were still distinguishable, so it is
        // wrapped as it is. A row with no fragment (account email and other text-only messages) gets one made from its
        // text as plain paragraphs, never as Markdown: nothing a person typed can become markup, and only the site's
        // own addresses become links or buttons.
        bodyHtml: renderEmailLayoutDocument({
          title: message.subjectSnapshot,
          bodyHtml: (parts.bodyHtml ?? plainTextToEmailBodyHtml(preparedBody.bodyText, {
            codeBox: preparedBody.codeBox,
            buttonOrigins: siteOrigins(),
            productName: layout.productName,
          })) + (documentLinks?.html ?? ""),
          preheader: message.preheaderSnapshot,
          headerName: layout.headerName,
          organizationName: layout.organizationName,
          subline: layout.subline,
          logoUrl: layout.logoUrl,
          productName: layout.productName,
          whyLine: layout.whyLine,
          helpLine: layout.helpLine,
          unsubscribeUrl: unsubscribe?.pageUrl ?? null,
          // The header wordmark links to the public calendar (#1496), on the site's own address. Through the
          // injectable `appOrigin` (null when the address is unavailable, so the header simply has no link).
          calendarUrl: calendarUrlFor(partDependencies.appOrigin()),
          eventLook,
        }),
        attachments: message.attachment || parts.attachments.length > 0
          ? [
              ...(message.attachment
                ? [{ filename: message.attachment.filename, contentType: message.attachment.contentType, content: message.attachment.content }]
                : []),
              ...parts.attachments,
            ]
          : undefined,
        idempotencyKey: `outbox:${message.id}`,
        messageId: message.id,
      };
      let delivery: EmailDeliveryResult;
      if (!backup) {
        delivery = await sendEmail(emailInput, configuration);
      } else {
        // The backup is active (#1444). One message goes through at most one provider per attempt, and the earlier
        // attempts decide where it may go now.
        let history: AttemptHistory = { usedBackup: forceBackup, ambiguousPrimary: false, primaryErrorCode: null };
        if (!forceBackup) {
          try {
            history = await readAttemptHistory(prisma, message.id);
          } catch (historyError) {
            // Without the history, sending could repeat a message the backup already sent. Hold it and try later.
            logError("Unable to read a message's earlier delivery attempts; the message will be retried.", historyError);
            throw new EmailProviderRequestError(
              "Earlier delivery attempts could not be read, so the message was not sent. It will be tried again.",
              DELIVERY_HISTORY_UNAVAILABLE_CODE,
              true,
              0,
            );
          }
        }
        // Stamps the claimed row BEFORE the backup is called, so a worker that dies mid-send leaves a mark that stale
        // recovery turns into a backup attempt (Resend may have accepted it). If the stamp cannot be written the backup
        // is not called at all.
        const stampBackup = async () => {
          let stamped = false;
          try {
            const updated = await prisma.messageOutbox.updateMany({
              where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
              // Also refreshes lockedAt. Stale recovery reserves a row by matching lockToken AND lockedAt, so a recovery
              // that read the row before this stamp fails its reserve step and skips it, instead of recording the wrong
              // provider. Chosen over re-reading the provider inside the recovery transaction because it needs no change
              // to recovery. Nothing else depends on lockedAt staying at the claim time: it is only compared with the
              // stale cutoff (a later value just delays recovery) and used as an attempt's start time on recovery.
              data: { provider: "RESEND", lockedAt: now() },
            });
            stamped = updated.count === 1;
          } catch (stampError) {
            logError("Unable to mark a message as handed to the backup email service.", stampError);
          }
          if (!stamped) {
            throw new EmailProviderRequestError(
              "The message could not be marked for the backup email service, so it was not sent. It will be tried again.",
              DELIVERY_STAMP_UNAVAILABLE_CODE,
              true,
              0,
            );
          }
        };
        const sendViaBackup = async (facts: Record<string, string | boolean>) => {
          await stampBackup();
          attemptProvider = "RESEND";
          attemptFacts = facts;
          return sendEmail(emailInput, backup);
        };
        // The first hand-over to the backup: if Resend definitely refuses it (a 4xx other than a limit), the attempt ends
        // with the primary's own error, so it stays retryable on SES as before, and the refusal is recorded.
        const firstFailover = async (facts: Record<string, string | boolean>, primaryError: unknown) => {
          try {
            return await sendViaBackup(facts);
          } catch (backupError) {
            if (backupError instanceof EmailProviderRequestError && backupDefinitelyRefused(backupError)) {
              attemptProvider = configuredProvider;
              attemptFacts = { backupRefused: true, backupErrorCode: backupError.code };
              throw primaryError;
            }
            throw backupError;
          }
        };
        if (forceBackup) {
          delivery = await sendViaBackup({ directBackup: true });
        } else if (history.usedBackup) {
          delivery = await sendViaBackup({ failover: true, primaryErrorCode: history.primaryErrorCode ?? "PRIOR_FAILOVER" });
        } else if (primaryDownCode !== null && primaryDownError !== null && !history.ambiguousPrimary) {
          delivery = await firstFailover({ failover: true, primaryErrorCode: primaryDownCode, preflight: true }, primaryDownError);
        } else {
          try {
            delivery = await sendEmail(emailInput, configuration);
          } catch (primaryError) {
            if (history.ambiguousPrimary || !primaryNotAccepted(primaryError)) throw primaryError;
            delivery = await firstFailover({ failover: true, primaryErrorCode: primaryFaultCode(primaryError) }, primaryError);
          }
        }
      }
      if (await finalizeSuccessfulAttempt(
        prisma,
        message,
        delivery.providerMessageId,
        now(),
        delivery.provider ?? (backup ? attemptProvider : configuredProvider),
        centralFromEmail,
        attemptFacts,
      )) {
        result.sentIds.push(message.id);
      }
    } catch (caught) {
      if (caught instanceof EmailProviderConfigurationError && caught.batchWide) {
        // The provider setup is wrong, so every message would fail the same way. Hand this one back untouched (no
        // attempt counted, its private link kept) and stop the run with one error.
        await prisma.messageOutbox.updateMany({
          where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
          // The stamp (if the backup was tried) is undone: this claim ends without a send.
          data: { status: "PENDING", lockedAt: null, lockToken: null, ...(backup ? { provider: configuredProvider } : {}) },
        });
        throw new ExternalEmailDeliveryError("EXTERNAL_EMAIL_NOT_CONFIGURED", caught.message, result);
      }
      let normalized = normalizeEmailDeliveryError(caught);
      // The backup (Resend) has hit its own limit: nothing else can send this, so it ends FAILED with a plain reason,
      // never rescheduled (#1444). The run stops after it so the rest of the queue is not failed one by one.
      const backupLimitReached = Boolean(backup)
        && attemptProvider === "RESEND"
        && caught instanceof EmailProviderRequestError
        && (isProviderQuotaError(caught) || isProviderRateLimitError(caught));
      if (backupLimitReached) {
        normalized = { code: BACKUP_PROVIDER_LIMIT_ERROR_CODE, message: BACKUP_PROVIDER_LIMIT_MESSAGE, retryable: false };
      }
      if (!normalized.retryable && preparedBody?.revokeOnDefinitiveFailure) {
        try {
          await preparedBody.revokeOnDefinitiveFailure();
        } catch (revokeError) {
          logError("Unable to revoke an unused private registration link after a definitive email failure.", revokeError);
        }
      }
      const failure = await finalizeFailedAttempt(
        prisma,
        message,
        normalized,
        now(),
        // Preparing the unsubscribe link, or reading the earlier attempts, fails before any provider is called, so it
        // is not a provider attempt.
        normalized.code === "UNSUBSCRIBE_LINK_UNAVAILABLE" || normalized.code === DELIVERY_HISTORY_UNAVAILABLE_CODE || normalized.code === DELIVERY_STAMP_UNAVAILABLE_CODE,
        backup ? attemptProvider : configuredProvider,
        // With a backup, a failed primary attempt records whether it was definitely not accepted: the next attempt may
        // fail over only after those.
        backup
          ? { ...attemptFacts, ...(attemptProvider === "SES" ? { notAccepted: primaryNotAccepted(caught) } : {}) }
          : {},
      );
      if (failure.rescheduled) result.rescheduledIds.push(message.id);
      // The provider's quota is spent: stop this run so the rest of the queue waits instead of each message
      // making a doomed call (#860). They stay queued and untouched.
      if (failure.quota) break;
      // A message that gave up on the quota is a final failure (below); the quota is still spent, so the run stops after it.
      const stopAfterThis = failure.gaveUp || backupLimitReached;
      if (!failure.rescheduled && failure.finalized) {
        result.failedIds.push(message.id);
        // Out of retries or non-retryable: a link that never arrived must not stay live (#610).
        await retireUndeliveredLinks(prisma, message, now());
      }
      if (stopAfterThis) break;
    }
  }
  return result;
}

/**
 * The eventless slice holds two populations now: staff activation and reset,
 * which mint a one-time link, and attendee verification, which mints a code.
 * Which one a message is comes from its template key rather than from which id
 * column happens to be set, so a row with neither is a clear error instead of a
 * message that silently sends its sentinel to a person.
 */
async function prepareAccountEmailBody(
  input: EmailBodyPreparationInput,
): Promise<PreparedEmailBody> {
  // A club form's private link (#610): the token is minted here, at delivery.
  if (input.templateKey === CLUB_FORM_LINK_TEMPLATE_KEY) {
    return prepareClubFormLinkBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  // A club-made form's private link (#2098): the token is minted here, at delivery.
  if (input.templateKey === CLUB_MADE_FORM_LINK_TEMPLATE_KEY) {
    return prepareClubMadeFormLinkBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  // A youth account's parent approval link: the token is minted here, at delivery.
  if (input.templateKey === YOUTH_PARENT_APPROVAL_TEMPLATE_KEY) {
    return prepareYouthParentLinkBodyForDelivery({ messageId: input.messageId, bodyText: input.bodyText });
  }
  // A parent sign-up's private status link (#485): the token is minted here, at delivery.
  if (input.templateKey === PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY) {
    return prepareParentStatusLinkBodyForDelivery({ messageId: input.messageId, bodyText: input.bodyText });
  }
  // A Health Record private link (#611): the token is minted here, at delivery.
  if (input.templateKey === HEALTH_RECORD_LINK_TEMPLATE_KEY) {
    return prepareHealthRecordLinkBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  // A staff-started registration's private link (#1510): the token is minted here, at delivery.
  if (input.templateKey === STAFF_DRAFT_LINK_TEMPLATE_KEY) {
    return prepareStaffDraftLinkBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  // New club application email (#817): only the invite carries a sentinel; the rest carry free text and must never be rewritten.
  if (input.templateKey === NEW_CLUB_APPLICATION_INVITE_TEMPLATE_KEY) {
    return prepareNewClubInviteBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      now: input.now,
    });
  }
  // Visiting club email (#835): only the invite carries a sentinel; the approval and decline carry free text and must never be rewritten.
  if (input.templateKey === VISITING_CLUB_INVITE_TEMPLATE_KEY) {
    return prepareVisitingInviteBodyForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      now: input.now,
    });
  }
  if (input.templateKey === "VISITING_CLUB_APPROVED" || input.templateKey === "VISITING_CLUB_DECLINED") {
    return { bodyText: input.bodyText };
  }
  // Club form submitted alert (#1017): names only, no sentinel; never rewrite anything in it.
  if (input.templateKey === "CLUB_FORM_SUBMITTED") {
    return { bodyText: input.bodyText };
  }
  // Club-made form reply alert (#2099): the form's name, the club and a sign-in link; no sentinel, never rewrite anything in it.
  if (input.templateKey === "CLUB_MADE_FORM_REPLY") {
    return { bodyText: input.bodyText };
  }
  // Staff's decision and the reason they typed: no sentinel, never rewrite anything in it.
  if (["CLUB_FORM_DELETION_DECLINED", "CONFERENCE_CLUB_ORDER_CANCELLED", "ADVENTURER_REPORT_RETURNED", "MERCHANDISE_ORDER_CANCELLED", "DAY_PASS_ORDER_CANCELLED", "MEAL_ORDER_CANCELLED"].includes(input.templateKey ?? "")) {
    return { bodyText: input.bodyText };
  }
  // Parent sign-up not approved, and the held sign-ups notice (#485): no sentinel; never rewrite anything in it.
  if (input.templateKey === "PARENT_SIGNUP_DECLINED" || input.templateKey === "PARENT_SIGNUPS_HELD") {
    return { bodyText: input.bodyText };
  }
  // Baptism follow-up notice (#1680): names, the club, the event and its dates only, no sentinel; never rewrite anything in it.
  if (input.templateKey === "BAPTISM_FOLLOW_UP") {
    return { bodyText: input.bodyText };
  }
  // Information form response alert (#1222): names and a link only, no sentinel; never rewrite anything in it.
  if (input.templateKey === "INFORMATION_FORM_SUBMITTED") {
    return { bodyText: input.bodyText };
  }
  // Event debrief invitation and reminder (#1679): a link to the form and no sentinel; never rewrite anything in it.
  if (input.templateKey === "EVENT_DEBRIEF_INVITE" || input.templateKey === "EVENT_DEBRIEF_REMINDER") {
    return { bodyText: input.bodyText };
  }
  if (input.templateKey?.startsWith("NEW_CLUB_APPLICATION_")) {
    return { bodyText: input.bodyText };
  }
  // The System report's test email (#1383): a fixed plain body with no sentinel and no account; never rewrite it.
  if (input.templateKey === "SYSTEM_TEST_EMAIL") {
    return { bodyText: input.bodyText };
  }
  // The copy of a problem report (#1715) holds the person's own words: never replace anything in it.
  if (input.templateKey === "PROBLEM_REPORT_COPY" || input.templateKey === "SUPPORT_REQUEST_REPLY" || input.templateKey === "SUPPORT_REQUEST_ASSIGNED") {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null };
  }
  // A staff test of a block-builder draft (#2190): the body was rendered from a validated block document, so it holds no
  // sentinel and nothing is rewritten. The text part is already plain text and is never read as Markdown.
  if (input.templateKey === "BLOCK_EMAIL_TEST") {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null };
  }
  // A Monthly Record reminder with a published block design (#2190): the body was rendered from a validated block document
  // and holds no sentinel, so both parts go out as written. Without a design there is no HTML and the text path applies.
  if (input.templateKey === "MONTHLY_RECORD_REMINDER" && input.bodyHtml) {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml };
  }
  // Module request email (#741) carries free text and no sentinel: never replace anything in it.
  if (input.templateKey?.startsWith("MODULE_REQUEST_")) {
    return { bodyText: input.bodyText };
  }
  // The code that stands in for the Security check (#1480): no account, the code is minted here, at delivery.
  if (input.templateKey === "SECURITY_CHECK_CODE") {
    return prepareSecurityCheckCodeForDelivery({
      messageId: input.messageId,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  if (input.templateKey?.startsWith("ATTENDEE_")) {
    return prepareAttendeeEmailBodyForDelivery({
      messageId: input.messageId,
      accountAttendeeId: input.accountAttendeeId ?? null,
      templateKey: input.templateKey,
      bodyText: input.bodyText,
      now: input.now,
    });
  }
  // A club's block email (#2190, step 5) carries the HTML the block renderer made beside its plain text. Neither holds a
  // sentinel, so both go out as written. An ordinary club message has no HTML snapshot and falls through to the text path.
  if (input.templateKey === CLUB_MESSAGE_TEMPLATE_KEY && input.bodyHtml) {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml };
  }
  // Club role invites carry a designed HTML body beside their text; neither holds a sentinel, so both go out as written.
  if (input.templateKey === "CLUB_INVITE") {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null };
  }
  return prepareAccountEmailBodyForDelivery({
    messageId: input.messageId,
    accountUserId: input.accountUserId ?? null,
    templateKey: input.templateKey ?? "",
    bodyText: input.bodyText,
    bodyHtml: input.bodyHtml,
    now: input.now,
  });
}

export async function processExternalEmailQueue(
  eventId: string,
  options: {
    messageIds?: string[];
    limit?: number;
    dependencies?: ExternalEmailDeliveryDependencies;
  } = {},
): Promise<ExternalEmailQueueResult> {
  const prisma = resolvePrisma(options.dependencies ?? {});
  // The one effective-delivery decision (#1043): paused, or no email configured here, means nothing is sent.
  const settings = await loadEventEmailSettings(prisma as Parameters<typeof loadEventEmailSettings>[0], eventId);
  if (settings?.deliveryMode !== "EXTERNAL_EMAIL") {
    throw new ExternalEmailDeliveryError(
      "EXTERNAL_EMAIL_NOT_ENABLED",
      settings?.deliveryReason === "PAUSED"
        ? "Email is paused for this event by a system administrator."
        : "Real email delivery is not enabled for this event."
    );
  }
  if (!settings.senderEmail?.trim()) {
    throw new ExternalEmailDeliveryError(
      "EXTERNAL_EMAIL_NOT_CONFIGURED",
      "Set the central sender email on System management > Email before sending real email."
    );
  }
  return runDeliveryLoop({ eventId }, options);
}

/**
 * The account slice of the outbox: activation and password reset, which have no
 * event to be enabled by and are therefore governed by the `ACCOUNT_EMAIL_*`
 * variables alone. Production requires those at startup, so an unconfigured
 * account queue is a development state, not a silent production one.
 */
export async function processAccountEmailQueue(
  options: {
    messageIds?: string[];
    limit?: number;
    dependencies?: ExternalEmailDeliveryDependencies;
    /** Send straight through the backup provider (the System report tester). Refused when there is no backup. */
    useBackup?: boolean;
  } = {},
): Promise<ExternalEmailQueueResult> {
  try {
    getAccountEmailSender();
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) {
      throw new ExternalEmailDeliveryError(
        "ACCOUNT_EMAIL_NOT_CONFIGURED",
        error.message,
      );
    }
    throw error;
  }
  return runDeliveryLoop({ eventId: null }, options);
}
