import { SendCheckPanel } from "@/components/send-check-panel";
import { formatFileSize } from "@/modules/communications/message-file-rules";
import type { AnnouncementBroadcastPreview } from "@/modules/communications/types";
import { useBranding } from "@/components/branding-provider";

export function deliveryTimingLabel(mode: AnnouncementBroadcastPreview["deliveryMode"]) {
  if (mode === "EXTERNAL_EMAIL") return "Sends immediately by email";
  if (mode === "LOCAL_CAPTURE") return "Captured locally — immediately, no email sent";
  return "Recorded as suppressed — immediately, delivery is off";
}

/** The batch size and sweep interval come from the server with the preview (#847), so this never drifts from the worker. */
export function workerDeliveryLabel(
  recipientCount: number,
  timing: { workerBatchSize: number; workerSweepSeconds: number },
) {
  const minutes = Math.max(1, Math.ceil(recipientCount / timing.workerBatchSize)) * Math.max(1, Math.round(timing.workerSweepSeconds / 60));
  return `Sent by the background mailer in batches of ${timing.workerBatchSize} every few minutes (this message's files are large) — about ${minutes} minutes for this audience`;
}

export type AnnouncementBroadcastReviewState = {
  loading: boolean;
  error: string;
  preview: AnnouncementBroadcastPreview | null;
  /** Staff ticked the box that acknowledges the send check's warnings (#836). */
  warningsAcknowledged?: boolean;
};

/**
 * The one rule for whether the review dialog's Send button is live (#472):
 * only once a preview has loaded successfully and it reaches at least one
 * recipient. While loading, after a failed preview, or with nobody to send
 * to, it stays disabled — and `reason` says why when there is something to
 * explain.
 */
export function announcementBroadcastConfirmState(
  review: AnnouncementBroadcastReviewState | null,
): { canConfirm: boolean; reason: string } {
  if (!review || review.loading) return { canConfirm: false, reason: "" };
  if (!review.preview) {
    return {
      canConfirm: false,
      reason: review.error ? "" : "The recipient review hasn't loaded.",
    };
  }
  if (review.preview.attachmentProblem) {
    return { canConfirm: false, reason: review.preview.attachmentProblem };
  }
  // The send check (#836): an error can never be sent through, and a warning needs the acknowledgement.
  if (review.preview.sendCheck.hasErrors) {
    return { canConfirm: false, reason: "Fix the errors in the send check before sending. Send a correction to change the text." };
  }
  if (review.preview.sendCheck.hasWarnings && !review.warningsAcknowledged) {
    return { canConfirm: false, reason: "Acknowledge the warnings in the send check, or send a correction that fixes them." };
  }
  if (review.preview.recipientCount === 0) {
    return {
      canConfirm: false,
      reason: review.preview.activeRegistrationCount === 0
        ? "There are no active registrations to send this to."
        : review.preview.skippedOptedOutCount > 0
          ? "Everyone with a contact email has opted out of announcements, so there is no one to send this to."
          : "None of the active registrations has a contact email, so there is no one to send this to.",
    };
  }
  return { canConfirm: true, reason: "" };
}

/**
 * The announcement broadcast review dialog's body (#472): the announcement,
 * audience, recipient count, skipped registrations, and delivery mode staff
 * must see before an event-wide send happens. A standalone component so the
 * review content can be rendered and checked without mounting the whole
 * communications workspace.
 */
export function AnnouncementBroadcastReviewFacts({
  preview,
  warningsAcknowledged = false,
  onWarningsAcknowledgedChange,
}: {
  preview: AnnouncementBroadcastPreview;
  warningsAcknowledged?: boolean;
  onWarningsAcknowledgedChange?: (acknowledged: boolean) => void;
}) {
  const { productName } = useBranding();
  return (
    <>
      <dl className="confirm-dialog-facts">
        <div><dt>Announcement title</dt><dd>{preview.title}</dd></div>
        <div><dt>Audience</dt><dd>{preview.audienceLabel}</dd></div>
        <div><dt>Recipients</dt><dd>{preview.recipientCount}</dd></div>
        {preview.skippedNoEmailCount > 0 && (
          <div>
            <dt>Skipped</dt>
            <dd>
              {preview.skippedNoEmailCount} registration{preview.skippedNoEmailCount === 1 ? " has" : "s have"} no contact email
            </dd>
          </div>
        )}
        {preview.skippedOptedOutCount > 0 && (
          <div>
            <dt>Skipped (opted out)</dt>
            <dd>
              {preview.skippedOptedOutCount} contact{preview.skippedOptedOutCount === 1 ? " has" : "s have"} opted out of announcements:
              {" "}{preview.skippedOptedOutEventCount} for this event, {preview.skippedOptedOutAllCount} for all {productName} announcements.
              Mark the announcement essential (communications or event managers) to reach them.
            </dd>
          </div>
        )}
        {preview.essential && (
          <div>
            <dt>Essential</dt>
            <dd>
              Marked essential, so it is sent to people who opted out
              {preview.essentialOptedOutReachedCount > 0
                ? ` (${preview.essentialOptedOutReachedCount} opted-out contact${preview.essentialOptedOutReachedCount === 1 ? "" : "s"} included).`
                : "."}
            </dd>
          </div>
        )}
        <div>
          <dt>Delivery</dt>
          <dd>
            {preview.sentByBackgroundMailer
              ? workerDeliveryLabel(preview.recipientCount, preview)
              : deliveryTimingLabel(preview.deliveryMode)}
          </dd>
        </div>
        <div>
          <dt>Preview line</dt>
          <dd>{preview.preheader ?? `None. Inboxes will show “${productName}” under the subject.`}</dd>
        </div>
        <div>
          <dt>Attachments</dt>
          <dd>
            {preview.attachments.length === 0
              ? "None"
              : preview.attachments.map((file) => `${file.filename} (${formatFileSize(file.sizeBytes)})`).join(", ")}
          </dd>
        </div>
      </dl>
      <SendCheckPanel result={preview.sendCheck} idPrefix="broadcast" />
      {preview.sendCheck.hasWarnings && !preview.sendCheck.hasErrors && (
        <label className="send-check-acknowledge">
          <input
            type="checkbox"
            checked={warningsAcknowledged}
            onChange={(event) => onWarningsAcknowledgedChange?.(event.target.checked)}
          />
          <span>I have read the warnings and want to send this announcement anyway.</span>
        </label>
      )}
      {!preview.templateEnabled && (
        <p className="form-error">
          The event announcement email template is turned off, so every message will be recorded as suppressed and nobody will receive an email.
        </p>
      )}
    </>
  );
}
