import { logError } from "@/lib/logger";
import {
  isAuthorizedSweepRequest,
  sweepOutbox,
} from "@/modules/communications/outbox-sweep";
import { expireEadventistLists } from "@/modules/organizations/eadventist-sync-repository";
import { refreshDueCalendarFeeds } from "@/modules/calendar/feeds";
import { reconcileDeadlineReminders } from "@/modules/calendar/deadline-reminders";
import { sendDueLocationWaitlistDigests } from "@/modules/event-locations/waitlist-digest";
import { pruneExpiredCommunityContent } from "@/modules/community/repository";
import { deleteExpiredClubChatMessages } from "@/modules/club-chat/retention";
import { pruneAlertFeed } from "@/modules/notifications/feed";
import { prunePublicMetrics } from "@/modules/public-metrics/repository";
import { prunePageUse } from "@/modules/page-use/repository";
import { publishDueEventPageSections } from "@/modules/events/page-schedule-sweep";
import { sweepClassWaitlists } from "@/modules/honors/waitlist-repository";
import { sendDueClassChangeEmails } from "@/modules/honors/class-change-emails";
import { sendDueHonorWatchSummaries } from "@/modules/honors/watch-emails";
import { sendDueSubmissionSummary } from "@/modules/club-reports/submission-notices";
import { sendDueMonthlyRecordReminders } from "@/modules/club-reports/monthly-reminders";
import { sendDueClubDraftReminders } from "@/modules/club-registrations/draft-reminders";
import { sendDueClubCalendarReminders } from "@/modules/club-calendar/reminders";
import { sendDueClubPaymentPlanEmails } from "@/modules/club-payments/plan-emails";
import { runClubAutopay } from "@/modules/club-payments/autopay-charges";
import { deleteExpiredClubLedgerReceipts } from "@/modules/club-ledger/receipts";
import { runHealthAnswerRetentionDryRun, runHealthSnapshotSweep, sealedCopiesEnabled } from "@/modules/health-records/snapshot-hooks";
import { expireStalePendingTeams } from "@/modules/general-link-registrations/repository";
import { deleteExpiredDayPassBuyerDetails } from "@/modules/day-passes/retention";
import { endVisitingClubAccess } from "@/modules/visiting-clubs/access-end";
import { runAlertScan } from "@/modules/operations/alert-scan";
import { sweepStaleMerchandisePayments } from "@/modules/merchandise/card-payment-release";
import { sendDueHeldSignupNotices } from "@/modules/parent-signups/held-notice";
import { deleteExpiredParentSignups } from "@/modules/parent-signups/retention";
import { sweepHostedCheckouts } from "@/modules/payments/square-hosted-invalidation";
import { syncSquarePayouts } from "@/modules/payments/square-payouts-sync";
import { renewDueClubPaymentTokens } from "@/modules/club-payments/repository";
import { recordJobRun, recordSweepHeartbeat } from "@/modules/operations/sweep-heartbeat-repository";
import {
  ALERT_SCAN_JOB,
  CALENDAR_FEED_REFRESH_JOB,
  CLASS_WAITLIST_SWEEP_JOB,
  DEADLINE_REMINDER_PREPARATION_JOB,
  EVENT_PAGE_SCHEDULED_PUBLISH_JOB,
  GENERAL_LINK_EXPIRY_JOB,
  VISITING_CLUB_ACCESS_END_JOB,
  DAY_PASS_RETENTION_JOB,
  HEALTH_SNAPSHOT_SWEEP_JOB,
  HONOR_WATCH_SUMMARIES_JOB,
  INSTRUCTOR_CLASS_EMAILS_JOB,
  LOCATION_WAITLIST_DIGEST_JOB,
  MESSAGE_FILE_CLEANUP_JOB,
  MONTHLY_RECORD_REMINDERS_JOB,
  MONTHLY_REPORT_SUBMITTED_JOB,
  CLUB_DRAFT_REMINDERS_JOB,
  CLUB_CALENDAR_REMINDERS_JOB,
  PARENT_SIGNUP_NOTICES_JOB,
  CLUB_PAYMENT_PLAN_EMAILS_JOB,
  CLUB_AUTOPAY_JOB,
  PAY_ON_SQUARE_LINK_SWEEP_JOB,
  CLUB_PAYMENT_TOKEN_RENEWAL_JOB,
  RETENTION_CLEANUP_JOB,
} from "@/modules/operations/sweep-heartbeat";
import type { JobSummary } from "@/modules/operations/sweep-heartbeat-repository";
import { withRequestContext } from "@/lib/request-context";
import { deleteExpiredClubFormFiles } from "@/modules/club-forms/files";
import { deleteExpiredFormUploads } from "@/modules/form-uploads/repository";
import { deleteExpiredEventPhotos } from "@/modules/event-photos/repository";
import { applyAttendeeToolRetention } from "@/modules/attendee-event-retention/sweep";
import { sweepMessageFiles } from "@/modules/communications/message-file-sweep";
import { deleteExpiredMessageHistory } from "@/modules/communications/message-retention";
import { messageFileSweepDeletes } from "@/modules/communications/message-file-config";

/**
 * Records one step's run for the System report (#1377): SUCCEEDED with its counts, or FAILED. Counts and fixed words only.
 * Recording never fails or changes the sweep: a thrown or rejected record is logged and dropped.
 */
async function recordStep(job: string, label: string, succeeded: boolean, summary?: JobSummary) {
  try {
    await recordJobRun(job, succeeded ? "SUCCEEDED" : "FAILED", summary);
  } catch (error) {
    logError(`Could not record the ${label} run`, error);
  }
}

/**
 * The scheduled caller for the message outbox.
 *
 * This is a machine endpoint: it carries a bearer token instead of a session
 * and deliberately skips the same-origin check, which exists to protect
 * cookie-authenticated routes from a browser. Without a configured
 * `OUTBOX_SWEEP_TOKEN` it is always 401 — never open by omission.
 */
async function postHandler(request: Request) {
  if (!isAuthorizedSweepRequest(request)) {
    return Response.json(
      { error: "SWEEP_NOT_AUTHORIZED", message: "A valid sweep credential is required." },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } }
    );
  }

  try {
    const result = await sweepOutbox();
    // Recorded before the alert scan so a scan failure cannot hide a sweep
    // that worked, and never allowed to fail the sweep itself.
    await recordSweepHeartbeat("SUCCEEDED").catch((error) => {
      logError("Could not record the outbox sweep heartbeat", error);
    });
    // The sweep already runs every few minutes, which makes it the natural
    // place to read the system's signals: one cron, one credential, and the
    // queue's state is known here anyway. A scan failure must not make a
    // successful sweep look failed.
    const alerts = await runAlertScan().catch((error) => {
      logError("The alert scan failed after a successful sweep", error);
      return null;
    });
    await recordStep(
      ALERT_SCAN_JOB,
      "alert scan",
      alerts !== null,
      alerts
        ? { sent: alerts.sent.length, suppressed: alerts.suppressed.length, undelivered: alerts.undelivered.length, noDestination: alerts.noDestination.length, cleared: alerts.cleared }
        : undefined,
    );
    const communityRetention = await pruneExpiredCommunityContent().catch((error) => {
      logError("Community retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // The administrator alert feed (#1033): items past 90 days are deleted (reads already hide them), with their read receipts.
    // Emails and audit rows are untouched. Its failure must not make a successful sweep look failed.
    const alertFeedRetention = await pruneAlertFeed().catch((error) => {
      logError("The alert feed retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Public analytics (#111): daily aggregate rows older than 400 days are deleted. Counts only, nothing personal.
    // Its failure must not make a successful sweep look failed.
    const publicMetricsRetention = await prunePublicMetrics().catch((error) => {
      logError("The public analytics retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Signed-in page use counts older than 13 months. Counts only, so like the line above it never fails the sweep.
    await prunePageUse().catch((error) => {
      logError("The signed-in page use retention sweep failed after a successful outbox sweep", error);
    });
    // Form file uploads (#151): files past the end of their retention year are deleted. Counts only. Its failure must
    // not make a successful outbox sweep look failed, but it does count against the retention clean-up row below.
    const formUploadRetention = await deleteExpiredFormUploads().catch((error) => {
      logError("The form upload retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Files on conference club forms (#2361): files of an ended club year or a deleted form. Counts only.
    const clubFormFileRetention = await deleteExpiredClubFormFiles().catch((error) => {
      logError("The club form file retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Attendee event photos (#314): rows and files are deleted 90 days after the event ends. Counts only. Its failure must
    // not make a successful outbox sweep look failed, but it does count against the retention clean-up row below.
    const eventPhotoRetention = await deleteExpiredEventPhotos().catch((error) => {
      logError("The event photo retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Attendee event tools (#87): shared cards, networking profiles and meetings, and safety reports past their keep
    // time are deleted, whether or not the modules are on. Counts only. Its failure counts against the row below.
    const eventToolRetention = await applyAttendeeToolRetention().catch((error) => {
      logError("The attendee event tool retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Club group messages and their reports older than one year are erased. Counts only. Its failure counts against the row.
    const clubChatRetention = await deleteExpiredClubChatMessages().catch((error) => {
      logError("The club group message retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Declined parent sign-ups are deleted 90 days after their event ends, except under a legal hold.
    // Counts only. Its failure counts against the row below.
    const parentSignupRetention = await deleteExpiredParentSignups().catch((error) => {
      logError("The parent sign-up retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // Message history (#179) older than one year, and for an event only once it also ended a year ago. Counts only. It runs
    // after sending, so its failure cannot hold an email back; it counts against the row below.
    const messageRetention = await deleteExpiredMessageHistory().catch((error) => {
      logError("The message history retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // One row for the clean-ups: succeeded only when all did (and every due upload was deleted), with each
    // one's deleted count (nothing for a run where one failed).
    const retentionSucceeded =
      communityRetention !== null &&
      alertFeedRetention !== null &&
      publicMetricsRetention !== null &&
      formUploadRetention !== null &&
      formUploadRetention.remaining === 0 &&
      clubFormFileRetention !== null &&
      clubFormFileRetention.remaining === 0 &&
      eventPhotoRetention !== null &&
      eventPhotoRetention.remaining === 0 &&
      eventToolRetention !== null &&
      clubChatRetention !== null &&
      parentSignupRetention !== null &&
      messageRetention !== null;
    await recordStep(
      RETENTION_CLEANUP_JOB,
      "retention clean-up",
      retentionSucceeded,
      retentionSucceeded
        ? { community: communityRetention.removedPosts, alertFeed: alertFeedRetention, analytics: publicMetricsRetention, formUploads: formUploadRetention.deleted, clubFormFiles: clubFormFileRetention.deleted, eventPhotos: eventPhotoRetention.deleted, ...eventToolRetention, ...clubChatRetention, parentSignups: parentSignupRetention.deleted, messageHistory: messageRetention.messages + messageRetention.messagesBlanked }
        : undefined,
    );
    // Fetched eAdventist lists nobody saved (#246) hold officer contact details: cleared after a day.
    await expireEadventistLists().catch((error) => {
      logError("Clearing old eAdventist lists failed after a successful outbox sweep", error);
    });
    // The daily location waitlist digest to Area Coordinators and event staff
    // (#599). It waits for its morning send time (Central) and sends at most one
    // email per person per date, so running it on every sweep is safe. Its
    // failure must not make a successful sweep look failed.
    const locationWaitlistDigest = await sendDueLocationWaitlistDigests().catch((error) => {
      logError("The location waitlist digest failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      LOCATION_WAITLIST_DIGEST_JOB,
      "location waitlist digest",
      locationWaitlistDigest !== null,
      locationWaitlistDigest
        ? {
            status: locationWaitlistDigest.status,
            changesCovered: locationWaitlistDigest.changesCovered,
            recipients: locationWaitlistDigest.recipients,
            delivered: locationWaitlistDigest.delivered,
          }
        : undefined,
    );
    // Imported Google calendars (#444): feeds whose own refresh interval has
    // passed, a few per sweep. Each feed's failure is recorded on the feed; none
    // of it may make a successful sweep look failed.
    const calendarFeeds = await refreshDueCalendarFeeds().catch((error) => {
      logError("The calendar feed refresh failed after a successful outbox sweep", error);
      return null;
    });
    // The System report (#1357) shows when this step last ran and what it found: counts only. Recording never fails the sweep.
    await recordStep(
      CALENDAR_FEED_REFRESH_JOB,
      "calendar feed refresh",
      calendarFeeds !== null,
      calendarFeeds ? { due: calendarFeeds.due, refreshed: calendarFeeds.refreshed, failed: calendarFeeds.failed } : undefined,
    );
    // Deadline reminders (#910): prepares the 14-day and 2-day reminder batches that have come due and brings the
    // waiting ones in line with the calendar. It only prepares: nothing is emailed until a system administrator sends
    // a batch. Safe on every sweep (one batch per deadline and point). Its failure must not make a successful sweep look failed.
    const deadlineReminders = await reconcileDeadlineReminders().catch((error) => {
      logError("Deadline reminder preparation failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      DEADLINE_REMINDER_PREPARATION_JOB,
      "deadline reminder preparation",
      deadlineReminders !== null,
      deadlineReminders
        ? { prepared: deadlineReminders.prepared, updated: deadlineReminders.updated, withdrawn: deadlineReminders.withdrawn }
        : undefined,
    );
    // Merchandise card requests Square never confirmed (#147): their items go back on sale. Its failure must not make
    // a successful sweep look failed.
    await sweepStaleMerchandisePayments().catch((error) => {
      logError("Releasing unconfirmed merchandise card payments failed after a successful outbox sweep", error);
    });
    // Pay on Square links (#327): withdraw expired or stale ones and retry any deletion Square has
    // not confirmed. Square has no link expiry of its own, so this is what makes expiry real.
    // Its failure must not make a successful sweep look failed.
    const hostedLinks = await sweepHostedCheckouts().catch((error) => {
      logError("The Pay on Square link sweep failed after a successful outbox sweep", error);
      return null;
    });
    // The System report (#1374) shows when this step last ran and what it found: counts only. Recording never fails the sweep.
    await recordStep(
      PAY_ON_SQUARE_LINK_SWEEP_JOB,
      "Pay on Square link sweep",
      hostedLinks !== null,
      hostedLinks ? { withdrawn: hostedLinks.withdrawn, deleted: hostedLinks.deleted, failed: hostedLinks.failed } : undefined,
    );
    // Club card payment connections (#2093): renew the tokens that are close to expiring, a few per sweep. A failed
    // renewal is counted and tried again next time. The step records counts only; its failure must not make a
    // successful sweep look failed.
    const clubPaymentTokens = await renewDueClubPaymentTokens().catch((error) => {
      logError("The club card payment token renewal failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLUB_PAYMENT_TOKEN_RENEWAL_JOB,
      "club card payment token renewal",
      clubPaymentTokens !== null && clubPaymentTokens.failed === 0,
      clubPaymentTokens ? { checked: clubPaymentTokens.checked, renewed: clubPaymentTokens.renewed, failed: clubPaymentTokens.failed } : undefined,
    );
    // Event page sections scheduled to publish (#1514): each due section is published once (a repeated run finds
    // nothing left to do). Its failure must not make a successful sweep look failed.
    const eventPages = await publishDueEventPageSections({ now: new Date() }).catch((error) => {
      logError("The scheduled event page publish failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      EVENT_PAGE_SCHEDULED_PUBLISH_JOB,
      "scheduled event page publish",
      eventPages !== null && eventPages.failed === 0,
      eventPages ? { events: eventPages.events, published: eventPages.published, failed: eventPages.failed } : undefined,
    );
    // Honors Weekend class waitlists (#831): offers that ran out pass to the next youth in line, each director
    // emailed once for a new offer. Its failure must not make a successful sweep look failed.
    const classWaitlists = await sweepClassWaitlists().catch((error) => {
      logError("The class waitlist sweep failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLASS_WAITLIST_SWEEP_JOB,
      "class waitlist sweep",
      classWaitlists !== null,
      classWaitlists
        ? {
            classes: classWaitlists.classes,
            offered: classWaitlists.offered,
            lapsed: classWaitlists.lapsed,
            failed: classWaitlists.failed,
            budgetExhausted: classWaitlists.budgetExhausted,
          }
        : undefined,
    );
    // Honors Weekend instructor class emails (#1098): right-away emails a failed send left behind, and from about 6:00 AM
    // Central the daily summary of who joined or left each instructor's classes. At most one summary per instructor per
    // Central date, so running it on every sweep is safe. Its failure must not make a successful sweep look failed.
    const instructorClassEmails = await sendDueClassChangeEmails().catch((error) => {
      logError("The instructor class email sweep failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      INSTRUCTOR_CLASS_EMAILS_JOB,
      "instructor class email",
      instructorClassEmails !== null,
      instructorClassEmails
        ? {
            status: instructorClassEmails.status,
            queued: instructorClassEmails.immediate.queued + instructorClassEmails.summaries.queued,
            failed: instructorClassEmails.immediate.failed + instructorClassEmails.summaries.failed,
            delivered: instructorClassEmails.delivered,
          }
        : undefined,
    );
    // Honor watch summaries (#1099): from about 6:00 AM Central, each watch's one daily email of who joined or left the classes
    // it looks at, read from the same change log. At most one per watch, address and Central date, so running it on every sweep
    // is safe. Its failure must not make a successful sweep look failed.
    const honorWatchSummaries = await sendDueHonorWatchSummaries().catch((error) => {
      logError("The honor watch summary sweep failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      HONOR_WATCH_SUMMARIES_JOB,
      "honor watch summary",
      honorWatchSummaries !== null,
      honorWatchSummaries
        ? {
            status: honorWatchSummaries.status,
            watches: honorWatchSummaries.watches,
            queued: honorWatchSummaries.queued,
            failed: honorWatchSummaries.failed,
            delivered: honorWatchSummaries.delivered,
          }
        : undefined,
    );
    // Monthly Record reminders (#1895): for the previous month's unsubmitted records, one friendly email per club to its
    // director and deputy from the 7th (Central), another from the 11th, and then one counts-only summary per Area
    // Coordinator. Sent automatically (Caleb, Nov 11, 2026). At most one of each per club per month (a unique log row is claimed with the emails), so running it on every sweep is safe.
    // Its failure must not make a successful sweep look failed.
    const monthlyRecordReminders = await sendDueMonthlyRecordReminders().catch((error) => {
      logError("The Monthly Record reminder step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      MONTHLY_RECORD_REMINDERS_JOB,
      "Monthly Record reminder",
      monthlyRecordReminders !== null && monthlyRecordReminders.failed === 0,
      monthlyRecordReminders
        ? {
            status: monthlyRecordReminders.status,
            reminded: monthlyRecordReminders.reminded,
            noRecipient: monthlyRecordReminders.noRecipient,
            failed: monthlyRecordReminders.failed,
            summaries: monthlyRecordReminders.summaries,
            delivered: monthlyRecordReminders.delivered,
          }
        : undefined,
    );
    // The office's morning list of Monthly Records clubs submitted: only to typed addresses, only when something came in.
    // Its failure must not make a successful sweep look failed.
    const submittedSummary = await sendDueSubmissionSummary().catch((error) => {
      logError("The Monthly Record submission summary step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      MONTHLY_REPORT_SUBMITTED_JOB,
      "Monthly Record submission summary",
      submittedSummary !== null,
      submittedSummary
        ? { status: submittedSummary.status, records: submittedSummary.records, queued: submittedSummary.queued, delivered: submittedSummary.delivered }
        : undefined,
    );
    // Club registration reminders (#164): for events whose staff turned them on (off until then), a director and deputy whose
    // club registration is started but not submitted get up to a few reminders, only between 9:00 and 19:00 where the event is
    // held. At most one per draft and attempt (a unique log row is claimed with the emails), so running it on every sweep is
    // safe. Its failure must not make a successful sweep look failed.
    const clubDraftReminders = await sendDueClubDraftReminders().catch((error) => {
      logError("The club registration reminder step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLUB_DRAFT_REMINDERS_JOB,
      "club registration reminder",
      clubDraftReminders !== null && clubDraftReminders.failed === 0,
      clubDraftReminders
        ? {
            status: clubDraftReminders.status,
            events: clubDraftReminders.events,
            reminded: clubDraftReminders.reminded,
            noRecipient: clubDraftReminders.noRecipient,
            skippedEmailOff: clubDraftReminders.skippedEmailOff,
            failed: clubDraftReminders.failed,
            delivered: clubDraftReminders.delivered,
          }
        : undefined,
    );
    // Club calendar reminders (#1700): only clubs that switched the calendar on and then turned reminders on (both off until
    // then) have their role holders emailed, once per item and date, from 8 a.m. Central, within the club's chosen days before
    // the item. A unique log row is claimed with the emails, so running it on every sweep is safe. Its failure must not make a
    // successful sweep look failed.
    const clubCalendarReminders = await sendDueClubCalendarReminders().catch((error) => {
      logError("The club calendar reminder step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLUB_CALENDAR_REMINDERS_JOB,
      "club calendar reminder",
      clubCalendarReminders !== null && clubCalendarReminders.failed === 0,
      clubCalendarReminders
        ? {
            status: clubCalendarReminders.status,
            clubs: clubCalendarReminders.clubs,
            reminded: clubCalendarReminders.reminded,
            noRecipient: clubCalendarReminders.noRecipient,
            failed: clubCalendarReminders.failed,
            delivered: clubCalendarReminders.delivered,
          }
        : undefined,
    );
    // Automatic charges (#2366): off unless CLUB_AUTOPAY_ENABLED. Before the plan emails, so a part charging gives up on gets
    // its pay link in the same sweep. Attempts are written before each send, so running it on every sweep is safe. Its failure
    // must not make a successful sweep look failed.
    const clubAutopay = await runClubAutopay().catch((error) => {
      logError("The automatic charge step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLUB_AUTOPAY_JOB,
      "automatic charge",
      clubAutopay !== null && clubAutopay.failed === 0,
      clubAutopay
        ? { status: clubAutopay.status, setUp: clubAutopay.setUp, sent: clubAutopay.sent, refused: clubAutopay.refused, unknown: clubAutopay.unknown, gaveUp: clubAutopay.gaveUp, failed: clubAutopay.failed }
        : undefined,
    );
    // Club payment plans (#2289): from 8 a.m. Central, emails each due part's pay link once, and one reminder 7 days later
    // for a part still unpaid. Each send is claimed on the charge with the email, so running it on every sweep is safe. Its
    // failure must not make a successful sweep look failed.
    const clubPaymentPlanEmails = await sendDueClubPaymentPlanEmails().catch((error) => {
      logError("The club payment plan email step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      CLUB_PAYMENT_PLAN_EMAILS_JOB,
      "club payment plan email",
      clubPaymentPlanEmails !== null && clubPaymentPlanEmails.failed === 0,
      clubPaymentPlanEmails
        ? {
            status: clubPaymentPlanEmails.status,
            dueSent: clubPaymentPlanEmails.dueSent,
            reminded: clubPaymentPlanEmails.reminded,
            failed: clubPaymentPlanEmails.failed,
            delivered: clubPaymentPlanEmails.delivered,
          }
        : undefined,
    );
    // Sealed health copies (#924): the event-start copies that are due, and the daily deletion of copies whose
    // keep-until date has passed (never one under a legal hold). A no-op with HEALTH_RECORDS_ENABLED off, safe on
    // every sweep, and it reports counts only. Its failure must not make a successful sweep look failed.
    const healthSnapshots = await runHealthSnapshotSweep().catch((error) => {
      logError("The sealed health copy sweep failed after a successful outbox sweep", error);
      return null;
    });
    // With health records off `started` is null by design, so only a missing retention result (or a missing seal result while on) is a failure.
    const healthOn = sealedCopiesEnabled();
    const healthSucceeded = healthSnapshots !== null && healthSnapshots.retention !== null && (!healthOn || healthSnapshots.started !== null);
    await recordStep(
      HEALTH_SNAPSHOT_SWEEP_JOB,
      "sealed health copy sweep",
      healthSucceeded,
      healthSnapshots && healthSucceeded
        ? {
            enabled: healthOn,
            taken: healthSnapshots.started?.taken ?? null,
            sealFailed: healthSnapshots.started?.failed ?? null,
            deleted: healthSnapshots.retention?.deleted ?? null,
            heldSkipped: healthSnapshots.retention?.heldSkipped ?? null,
          }
        : undefined,
    );
    // Health-type form answers (#2140): a daily DRY-RUN report of what a retention job would clear, at most once in 20 hours.
    // It counts only and clears nothing; with HEALTH_ANSWER_RETENTION_LIVE on it refuses to start. Its failure must not make a
    // successful sweep look failed.
    const healthAnswerRetention = await runHealthAnswerRetentionDryRun();
    // Club ledger receipts (#1693): deleting a receipt once its line's year plus the grace period has passed is OFF unless
    // CLUB_LEDGER_RECEIPT_EXPIRY=on. While off this step deletes nothing and reports a counts-only dry run (wouldDelete).
    // When on the line stays and only the file goes. It reports counts only. Its failure must not make a successful sweep look failed.
    const clubLedgerReceipts = await deleteExpiredClubLedgerReceipts().catch((error) => {
      logError("The club ledger receipt retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    if (clubLedgerReceipts && clubLedgerReceipts.failed > 0) {
      // Some lines were skipped and are retried next run; the sweep itself still succeeded.
      logError("The club ledger receipt retention sweep could not clear some receipts", new Error(`${clubLedgerReceipts.failed} receipt(s) failed`));
    }
    // General registration link (#931): teams still waiting 30 days after their event ended lose their typed answers and are
    // marked EXPIRED. Safe on every sweep; it reports counts only. Its failure must not make a successful sweep look failed.
    const generalLinkRetention = await expireStalePendingTeams().catch((error) => {
      logError("The general link retention sweep failed after a successful outbox sweep", error);
      return null;
    });
    // The System report (#1375) shows when this step last ran and its counts. Recording never fails the sweep.
    await recordStep(
      GENERAL_LINK_EXPIRY_JOB,
      "pending-team expiry",
      generalLinkRetention !== null,
      generalLinkRetention ? { expired: generalLinkRetention.expired, events: generalLinkRetention.events } : undefined,
    );
    // Visiting clubs (#835): their roles end 30 days after their event ends. Safe on every sweep; it reports counts only.
    // Its failure must not make a successful sweep look failed.
    const visitingAccess = await endVisitingClubAccess().catch((error) => {
      logError("The visiting club access step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      VISITING_CLUB_ACCESS_END_JOB,
      "visiting club access end",
      visitingAccess !== null,
      visitingAccess ? { ended: visitingAccess.ended, clubs: visitingAccess.clubs, invitesCancelled: visitingAccess.invitesCancelled, clubsDeactivated: visitingAccess.clubsDeactivated } : undefined,
    );
    // Day passes (#1706): buyer details are deleted 90 days after the event ends. Idempotent, counts only. Its failure must
    // not make a successful sweep look failed.
    const dayPassRetention = await deleteExpiredDayPassBuyerDetails().catch((error) => {
      logError("The day pass buyer details step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      DAY_PASS_RETENTION_JOB,
      "day pass buyer details deletion",
      dayPassRetention !== null,
      dayPassRetention ? { deleted: dayPassRetention.deleted, events: dayPassRetention.events } : undefined,
    );
    // Message files (#845): uploads nothing refers to. It only REPORTS what it would delete unless a human set
    // MESSAGE_FILE_SWEEP_DELETE=true, never touches a file inside the grace period (24 hours at the least) or one
    // anything refers to, and returns counts only. Its failure must not make a successful sweep look failed.
    const messageFiles = await sweepMessageFiles({ mode: messageFileSweepDeletes() ? "apply" : "dry-run" })
      .then((report) => ({
        mode: report.mode,
        graceHours: report.graceHours,
        candidates: report.candidates.count,
        candidateBytes: report.candidates.bytes,
        deleted: report.deleted.count,
        bytesRemoved: report.bytesRemoved.bytes,
        cleanupPending: report.cleanup.pending,
        cleanupFailed: report.cleanup.failed,
        reservationsExpired: report.reservations.expired,
        reservationsReconciled: report.reservations.reconciled,
      }))
      .catch((error) => {
        logError("The message file sweep failed after a successful outbox sweep", error);
        return null;
      });
    await recordStep(
      MESSAGE_FILE_CLEANUP_JOB,
      "message file cleanup",
      messageFiles !== null,
      messageFiles
        ? {
            mode: messageFiles.mode,
            candidates: messageFiles.candidates,
            deleted: messageFiles.deleted,
            cleanupPending: messageFiles.cleanupPending,
            cleanupFailed: messageFiles.cleanupFailed,
          }
        : undefined,
    );
    // Parent sign-ups never approved (#485): after an event ends the system administrators are told once, counts only.
    // Safe on every sweep. Its failure must not make a successful sweep look failed.
    const heldSignupNotices = await sendDueHeldSignupNotices().catch((error) => {
      logError("The held parent sign-up notice step failed after a successful outbox sweep", error);
      return null;
    });
    await recordStep(
      PARENT_SIGNUP_NOTICES_JOB,
      "held parent sign-up notice",
      heldSignupNotices !== null && heldSignupNotices.failed === 0,
      heldSignupNotices ? { events: heldSignupNotices.events, queued: heldSignupNotices.queued, failed: heldSignupNotices.failed } : undefined,
    );
    // Square payouts (#2340): a copy of what Square kept and sent to the bank, for the money reports. Read only, at most
    // once an hour (sooner while there is a backlog). Last, so it delays no other step. Failures are recorded on its own row and shown on the report.
    await syncSquarePayouts().catch((error) => {
      logError("Reading Square payouts failed after a successful outbox sweep", error);
    });
    return Response.json({
      sweptEventCount: result.sweptEventIds.length,
      sweptAccountMessages: result.sweptAccountMessages,
      skipped: result.skipped,
      scheduledEmails: result.scheduledEmails,
      queueBefore: result.snapshotBefore,
      alerts: alerts && {
        sent: alerts.sent.map((alert) => alert.key),
        suppressed: alerts.suppressed.map((alert) => alert.key),
        undelivered: alerts.undelivered.map((alert) => alert.key),
        noDestination: alerts.noDestination.map((alert) => alert.key),
        cleared: alerts.cleared,
      },
      communityRetention,
      alertFeedRetention,
      publicMetricsRetention,
      eventPhotoRetention,
      eventToolRetention,
      clubChatRetention,
      parentSignupRetention,
      messageRetention,
      calendarFeeds,
      deadlineReminders,
      hostedLinks,
      classWaitlists,
      eventPages,
      instructorClassEmails,
      honorWatchSummaries,
      monthlyRecordReminders,
      clubDraftReminders,
      clubCalendarReminders,
      clubAutopay,
      clubPaymentPlanEmails,
      healthSnapshots,
      heldSignupNotices,
      healthAnswerRetention,
      clubLedgerReceipts,
      generalLinkRetention,
      dayPassRetention,
      messageFiles,
      locationWaitlistDigest: locationWaitlistDigest && {
        status: locationWaitlistDigest.status,
        changesCovered: locationWaitlistDigest.changesCovered,
        recipients: locationWaitlistDigest.recipients,
        delivered: locationWaitlistDigest.delivered,
      },
    });
  } catch (error) {
    logError("Outbox sweep failed", error);
    await recordSweepHeartbeat("FAILED").catch(() => undefined);
    return Response.json(
      { error: "SWEEP_FAILED", message: "The outbox sweep could not complete." },
      { status: 500 }
    );
  }
}

export const POST = withRequestContext(postHandler);
