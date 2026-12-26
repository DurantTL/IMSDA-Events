"use client";

import { isRemovedMessage, MESSAGE_RETENTION_NOTE, REMOVED_CONTENT_NOTE } from "@/modules/communications/message-retention-domain";
import { useBranding } from "@/components/branding-provider";
import { Money } from "@/components/exact-value";
import { EventSetupHelp } from "@/components/event-setup-help";
import { CommunicationsTabs, communicationsPanelId, communicationsTabId } from "@/components/communications-tabs";
import { ActionsMenu } from "@/components/actions-menu";
import { savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SubmitRetryNotice } from "@/components/submit-retry-notice";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { EMAIL_PROBLEM, inlineFieldProblem, isEmail, problemMessage } from "@/lib/field-validation";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock3,
  FileText,
  FlaskConical,
  Inbox,
  Mail,
  Megaphone,
  Plus,
  Pin,
  RefreshCw,
  Save,
  Send,
  Shirt,
  Users,
  WalletCards,
  X,
} from "lucide-react";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { ListPager } from "@/components/list-pager";
import { sliceFromCount } from "@/lib/pagination";
import {
  DEFAULT_DELIVERY_QUERY,
  DELIVERY_FILTERS,
  DELIVERY_PAGE_SIZE,
  type DeliveryLogQuery,
} from "@/modules/communications/delivery-log-model";
import {
  AnnouncementBroadcastReviewFacts,
  announcementBroadcastConfirmState,
} from "@/components/announcement-broadcast-review";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MessageAttachmentsField } from "@/components/message-attachments-field";
import { MessageBodyEditor } from "@/components/message-body-editor";
import {
  announcementDiscardPrompt,
  announcementDraftBaseline,
  announcementDraftIsDirty,
  blankAnnouncementValues,
  editorCloseDecision,
  type AnnouncementDraftBaseline,
  type AnnouncementDraftValues,
} from "@/components/announcement-draft-dirty";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { messageRetryRequestPayload } from "@/modules/communications/message-retry-client";
import { PREHEADER_MAX_LENGTH, renderEmailHtmlDocument } from "@/modules/communications/email-html";
import type { EmailLook } from "@/modules/registration-themes/email-look";
import { emailPreviewLayout, plainTextToEmailBodyHtml, previewEmailLookChoice } from "@/modules/communications/email-layout";
import { DEFAULT_EMAIL_LAYOUT_SETTINGS, type EmailLayoutSettings } from "@/modules/communications/email-layout-domain";
import { SendCheckPanel, jumpToSendCheckField } from "@/components/send-check-panel";
import { AnnouncementSectionsEditor } from "@/components/announcement-sections-editor";
import sectionStyles from "@/components/announcement-sections-editor.module.css";
import {
  blankSection,
  LEGACY_ANNOUNCEMENT_BODY_MAX,
  announcementDisplaySource,
  compileSectionsToMarkdown,
  sectionsToPlainMessage,
  validateAnnouncementSections,
  type AnnouncementSection,
  type AnnouncementSectionsPayload,
} from "@/modules/communications/announcement-sections";
import { markdownToPlainText } from "@/modules/communications/email-html";
import {
  ANNOUNCEMENT_CHECK_ANCHORS,
  TEMPLATE_CHECK_ANCHORS,
  announcementSendCheckInput,
  runSendCheck,
} from "@/modules/communications/send-check";
import { formatFileSize, type MessageFileRecord } from "@/modules/communications/message-file-rules";
import {
  REGISTRATION_MANAGE_API_SENTINEL,
  REGISTRATION_MANAGE_LINK_SENTINEL,
} from "@/modules/communications/manage-link";
import {
  CUSTOM_MESSAGE_TOKEN_KEYS,
  DEFAULT_MESSAGE_TEMPLATES,
  MESSAGE_TEMPLATE_TOKEN_KEYS,
  MESSAGE_TEMPLATE_TOKEN_OPTIONS,
  renderMessageTemplate,
  withChurchBilledLinkWording,
  SAMPLE_MESSAGE_TEMPLATE_CONTEXT,
} from "@/modules/communications/templates";
import type {
  AnnouncementBroadcastPreview,
  AnnouncementRecord,
  EventAnnouncementOptOutRow,
  BalanceReminderPreview,
  CommunicationsView,
  MessageOutboxRecord,
  MessageOutboxStatusValue,
  MessagingWorkspaceData,
  ShirtSizeRequestPreview,
} from "@/modules/communications/types";
import type {
  FailedMessagesRetryPreview,
  FailedMessagesRetryResult,
} from "@/modules/communications/retry-failed-domain";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import styles from "./communications-workspace.module.css";

/** The delivery log is re-read this often while messages are queued or sending and the tab is visible (#860). */
export const DELIVERY_REFRESH_INTERVAL_MS = 20_000;

type CommunicationsWorkspaceProps = {
  /** The page's contextual Help button (server-rendered), shown in the header beside the title, not above it (#2023). */
  help?: ReactNode;
  eventId: string;
  eventName: string;
  /** Church-billed events send the portal link as "View or edit". */
  isChurchBilled?: boolean;
  initialAnnouncements: AnnouncementRecord[];
  initialMessaging: MessagingWorkspaceData | null;
  canManage: boolean;
  /** May name a real registration in a test message, send a confirmation copy to a different address, or change who gets registration notices: needs sensitive data and registration management too. */
  canUseRegistrationDetails?: boolean;
  /** Communications managers and event managers: may mark an announcement essential, so it reaches people who opted out (#838). */
  canMarkEssential?: boolean;
  /** Registrations whose contact address opted out of announcements (#838). */
  announcementOptOuts?: EventAnnouncementOptOutRow[];
  initialView: CommunicationsView;
  openNew?: boolean;
  /** The header names and help contact from Platform settings, so a preview shows what delivery sends (#1443). */
  emailLayoutSettings?: EmailLayoutSettings;
};

type ApiResult = {
  messaging?: MessagingWorkspaceData;
  announcement?: AnnouncementRecord;
  reminderPreview?: BalanceReminderPreview;
  shirtSizePreview?: ShirtSizeRequestPreview;
  preview?: AnnouncementBroadcastPreview;
  operation?: {
    batchId?: string;
    messageId?: string;
    includedCount?: number;
    queuedCount?: number;
    capturedCount?: number;
    suppressedCount?: number;
    deliveryMode?: MessagingWorkspaceData["settings"]["deliveryMode"];
    replayed?: boolean;
  };
  messageCount?: number;
  skippedCount?: number;
  optedOutCount?: number;
  deliveryMode?: MessagingWorkspaceData["settings"]["deliveryMode"];
  error?: string;
  message?: string;
  issues?: Array<{ message?: string }>;
};

type MessagingSettingsDraft = {
  senderName: string;
  replyToEmail: string;
  internalNotificationEmails: string;
};

export { communicationsPanelId, communicationsTabId };

/** A view's panel when the tool row is shown (the row's button names it); just the view when it is not. */
function ViewPanel({ managed, view, children }: { managed: boolean; view: CommunicationsView; children: ReactNode }) {
  if (!managed) return <>{children}</>;
  return <div className={styles.panel} id={communicationsPanelId(view)}>{children}</div>;
}

/** The sender name field's starting value: the saved one, else the product name from Platform settings. */
function settingsDraftFromMessaging(
  messaging: MessagingWorkspaceData | null,
  productName: string,
): MessagingSettingsDraft {
  return {
    senderName: messaging?.settings.senderName ?? productName,
    replyToEmail: messaging?.settings.replyToEmail ?? "",
    internalNotificationEmails:
      messaging?.settings.internalNotificationEmails.join("\n") ?? "",
  };
}

/**
 * Preview values come from the one sample context the server also uses, rather
 * than a second copy maintained here. The copies drifted: the preview paired
 * one event's dates and venue with another event's lodging, which is exactly
 * the kind of mismatch a preview exists to rule out.
 */
const templateTokenKeys: readonly string[] = MESSAGE_TEMPLATE_TOKEN_KEYS;
const customMessageTokenKeys: readonly string[] = CUSTOM_MESSAGE_TOKEN_KEYS;
const templateTokenLabels: Readonly<Record<string, string>> = Object.fromEntries(
  MESSAGE_TEMPLATE_TOKEN_OPTIONS.map((option) => [option.key, option.label]),
);

/**
 * A preview has no registration and mints no private token, so the delivery
 * sentinels stand in for one. Both stand-ins are valid absolute URLs: a
 * template writes its portal link as `[text]({{portal_url}})`, and a bracketed
 * note in that position renders as broken markup rather than a button.
 */
const SECTION_FIX_MESSAGE = "Fix the highlighted sections, then save again.";
const PREVIEW_MANAGE_URL = "https://example.org/manage/preview-link-not-live";
/** The origin the preview treats as the site's own, so text-only previews show the same buttons delivery sends. */
const PREVIEW_ORIGINS = [new URL(PREVIEW_MANAGE_URL).origin];
const PREVIEW_MANAGE_API_URL = "https://example.org/api/public/manage/preview-link-not-live";

function withPreviewLinks(value: string) {
  return value
    .replaceAll(REGISTRATION_MANAGE_API_SENTINEL, PREVIEW_MANAGE_API_URL)
    .replaceAll(REGISTRATION_MANAGE_LINK_SENTINEL, PREVIEW_MANAGE_URL);
}
export { DELIVERY_PAGE_SIZE };

const deliveryFilters = DELIVERY_FILTERS;

/** The refresh address for one page of the log; the default query leaves the address bare. */
function deliveryReadUrl(eventId: string, query: DeliveryLogQuery): string {
  const params = new URLSearchParams();
  if (query.status !== "ALL") params.set("status", query.status);
  if (query.page > 1) params.set("page", String(query.page));
  const text = params.toString();
  return `/api/events/${eventId}/messages${text ? `?${text}` : ""}`;
}

const templateLabels: Record<string, string> = {
  REGISTRATION_CONFIRMATION_PAID: "Paid / no balance",
  REGISTRATION_CONFIRMATION_UNPAID: "Balance due",
  WORKER_CONFIRMATION: "Worker confirmation",
  INTERNAL_NEW_REGISTRATION: "Internal notice",
  WAITLIST_JOINED: "Waitlist joined",
  WAITLIST_PROMOTED: "Waitlist promoted",
  REGISTRATION_CANCELLED: "Registration cancelled",
  REGISTRATION_CONTACT_UPDATED: "Contact updated",
  PAYMENT_RECEIPT: "Payment receipt",
  MERCHANDISE_RECEIPT: "Merchandise receipt",
  BALANCE_REMINDER: "Balance reminder",
  REGISTRATION_TRANSFERRED_NEW_CONTACT: "Transfer · new contact",
  REGISTRATION_TRANSFERRED_PRIOR_CONTACT: "Transfer · prior contact",
  ATTENDEE_SUBSTITUTED: "Attendee substituted",
  EVENT_ANNOUNCEMENT: "Event announcement",
  CUSTOM_MESSAGE: "Custom message",
};

/**
 * Render a preview through the very same pipeline delivery uses, rather than a
 * second substitution written for the preview alone. That is what makes the
 * preview trustworthy: a token value that would be Markdown-escaped in a real
 * send is escaped here too, so staff never see formatting the real message
 * cannot produce.
 */
function renderPreview(subject: string, body: string, eventName: string, isChurchBilled: boolean, preheader = "") {
  const rendered = renderMessageTemplate(
    { subject, preheader, body: withChurchBilledLinkWording(body, isChurchBilled) },
    { ...SAMPLE_MESSAGE_TEMPLATE_CONTEXT, event_name: eventName },
  );
  return {
    subject: withPreviewLinks(rendered.subject),
    preheader: rendered.preheader ? withPreviewLinks(rendered.preheader) : null,
    body: withPreviewLinks(rendered.body),
    bodyHtml: withPreviewLinks(rendered.bodyHtml),
  };
}

function statusTone(status: MessageOutboxStatusValue) {
  if (status === "CAPTURED" || status === "SENT") return "green";
  if (status === "PENDING" || status === "PROCESSING") return "gold";
  if (status === "FAILED" || status === "CANCELLED") return "coral";
  return "purple";
}

function messageTypeLabel(message: Pick<MessageOutboxRecord, "templateKey" | "recipientKind">) {
  if (message.recipientKind === "TEST") return `Test · ${templateLabels[message.templateKey]}`;
  return templateLabels[message.templateKey] ?? message.templateKey.toLowerCase().replaceAll("_", " ");
}

/** Delivery and message states in capitalized words (#1453). These are not registration status words, so they keep their own names. */
const deliveryStatusLabels: Record<string, string> = {
  PENDING: "Queued",
  PROCESSING: "Processing",
  CAPTURED: "Captured",
  SENT: "Sent",
  FAILED: "Failed",
  SUPPRESSED: "Suppressed",
  CANCELLED: "Cancelled",
};

function friendlyStatus(status: string) {
  const known = deliveryStatusLabels[status];
  if (known) return known;
  const words = status.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function localDate(value: string | null) {
  return value ? new Date(value).toLocaleString() : "Not recorded";
}

const confirmationTemplateKeys = new Set([
  "REGISTRATION_CONFIRMATION_PAID",
  "REGISTRATION_CONFIRMATION_UNPAID",
  "WORKER_CONFIRMATION",
]);

function canResendConfirmation(message: MessageOutboxRecord | null) {
  return Boolean(
    message
    && message.recipientKind === "REGISTRANT"
    && message.registration
    && message.retryOfMessageId === null
    && confirmationTemplateKeys.has(message.templateKey)
    && !isRemovedMessage(message)
    && message.status !== "PENDING"
    && message.status !== "PROCESSING",
  );
}

export function CommunicationsWorkspace({
  eventId,
  eventName,
  isChurchBilled = false,
  initialAnnouncements,
  initialMessaging,
  canManage,
  canUseRegistrationDetails = false,
  canMarkEssential = false,
  announcementOptOuts = [],
  initialView,
  openNew = false,
  emailLayoutSettings = DEFAULT_EMAIL_LAYOUT_SETTINGS,
  help,
}: CommunicationsWorkspaceProps) {
  const { productName } = useBranding();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [view, setView] = useState<CommunicationsView>(canManage ? initialView : "announcements");
  const [announcements, setAnnouncements] = useState(initialAnnouncements);
  const [messaging, setMessaging] = useState(initialMessaging);
  // Files for the announcement being composed, and pictures uploaded for message bodies (#824).
  const [draftAttachments, setDraftAttachments] = useState<MessageFileRecord[]>([]);
  const [uploadedImages, setUploadedImages] = useState<MessageFileRecord[]>([]);
  const [imageData, setImageData] = useState<Record<string, string>>({});
  const [draftOpen, setDraftOpen] = useState(openNew && canManage);
  const [draftPrefill, setDraftPrefill] = useState<{ title: string; body: string; priority: string; preheader?: string; editId?: string } | null>(null);
  const [discardTarget, setDiscardTarget] = useState<AnnouncementRecord | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState("");
  // The composer's text is held here (not left in the DOM) so a failed save, or a dismissal the person backs out of, keeps it (#1104).
  const [draftValues, setDraftValues] = useState<AnnouncementDraftValues>(blankAnnouncementValues);
  const [draftBaseline, setDraftBaseline] = useState<AnnouncementDraftBaseline | null>(null);
  // The section list's findings show after the first save attempt, so a new empty section is not scolded (#837).
  const [sectionIssuesShown, setSectionIssuesShown] = useState(false);
  // Where focus goes after the composer switches between sections and plain text: the old control is gone (#837).
  const modeFocusRef = useRef<"sections" | "plain" | null>(null);
  const draftReviewingRef = useRef(false);
  // An attachment upload still running counts as unsaved work: it will add a file to this editor when it lands (#1104).
  const [draftUploading, setDraftUploading] = useState(false);
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const [saving, setSaving] = useState(false);
  // The site was restarting (#1263): what was typed stays, and Try again re-runs the same request.
  const [siteUpdating, setSiteUpdating] = useState<string | false>(false);
  const retryRef = useRef<(() => void) | null>(null);
  const [broadcastReview, setBroadcastReview] = useState<{
    announcement: AnnouncementRecord;
    preview: AnnouncementBroadcastPreview | null;
    /**
     * One batch id per loaded review, reused by every Send retry of it, so a
     * retry after an unclear failure replays the same batch server-side
     * instead of emailing everyone twice. A new one only comes with a newly
     * loaded review.
     */
    batchId: string;
  } | null>(null);
  const [broadcastReviewLoading, setBroadcastReviewLoading] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [broadcastReviewError, setBroadcastReviewError] = useState("");
  // Identifies the review request that is still open, so a preview that
  // arrives after Cancel (or after a newer review started) is dropped
  // instead of reopening the dialog.
  const broadcastReviewRequestRef = useRef(0);
  // A send whose outcome is unknown (network error, 5xx) keeps its batch id
  // per announcement, so cancelling and reopening the review retries the
  // same batch: the server replays it instead of emailing everyone again.
  const unsettledBroadcastBatchRef = useRef<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestedTemplateId = searchParams.get("template");
  const requestedMessageId = searchParams.get("message");
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    messaging?.templates.some((template) => template.id === requestedTemplateId)
      ? requestedTemplateId!
      : messaging?.templates[0]?.id ?? "",
  );
  const [selectedMessageId, setSelectedMessageId] = useState(
    messaging?.messages.some((message) => message.id === requestedMessageId)
      ? requestedMessageId!
      : messaging?.messages[0]?.id ?? "",
  );
  // The log is paged and filtered in the database; the status and page here are what the address and the last read say (#1492).
  const deliveryFilter: "ALL" | MessageOutboxStatusValue = messaging?.messageLog.status ?? "ALL";
  const selectedTemplate = messaging?.templates.find((template) => template.id === selectedTemplateId)
    ?? messaging?.templates[0]
    ?? null;
  const selectedMessage = messaging?.messages.find((message) => message.id === selectedMessageId)
    ?? null;
  const selectedMessageNeedsSenderRepair = Boolean(
    selectedMessage
    && messaging?.settings.deliveryMode === "EXTERNAL_EMAIL"
    && selectedMessage.status === "FAILED"
    && !selectedMessage.senderEmail?.trim(),
  );
  const senderRepairReady = Boolean(
    selectedMessageNeedsSenderRepair
    && messaging?.settings.senderEmail.trim(),
  );
  const [templateSubject, setTemplateSubject] = useState(selectedTemplate?.activeVersion?.subjectTemplate ?? "");
  const [templateBody, setTemplateBody] = useState(selectedTemplate?.activeVersion?.bodyTemplate ?? "");
  const [templatePreheader, setTemplatePreheader] = useState(selectedTemplate?.activeVersion?.preheaderTemplate ?? "");
  const [templateEnabled, setTemplateEnabled] = useState(selectedTemplate?.isEnabled ?? true);
  const [templateAttachments, setTemplateAttachments] = useState<MessageFileRecord[]>(
    selectedTemplate?.activeVersion?.attachments ?? [],
  );
  const [settingsDraft, setSettingsDraft] = useState<MessagingSettingsDraft>(
    () => settingsDraftFromMessaging(messaging, productName),
  );
  const [reminderConfirmed, setReminderConfirmed] = useState(false);
  const [reminderBatchId, setReminderBatchId] = useState("");
  const [shirtSizeConfirmed, setShirtSizeConfirmed] = useState(false);
  const [shirtSizeBatchId, setShirtSizeBatchId] = useState("");
  const [testRealDelivery, setTestRealDelivery] = useState(false);
  const [testConfirmationCode, setTestConfirmationCode] = useState("");
  const [testAcknowledgeExposure, setTestAcknowledgeExposure] = useState(false);
  const [resendRecipientEmail, setResendRecipientEmail] = useState("");
  const [resendConfirmed, setResendConfirmed] = useState(false);
  const [resendRequestId, setResendRequestId] = useState("");
  const [retryRequestId, setRetryRequestId] = useState("");

  const preview = useMemo(
    () => renderPreview(templateSubject, templateBody, eventName, isChurchBilled, templatePreheader),
    [templateSubject, templateBody, eventName, isChurchBilled, templatePreheader],
  );
  // The send check (#836): the very function the server runs when the version is published.
  const isCustomTemplate = selectedTemplate?.key === "CUSTOM_MESSAGE";
  const templateCheck = useMemo(() => runSendCheck({
    subject: templateSubject,
    body: templateBody,
    preheader: templatePreheader,
    anchors: TEMPLATE_CHECK_ANCHORS,
    context: { event_name: eventName },
    ...(isCustomTemplate ? { allowedTokens: new Set<string>(CUSTOM_MESSAGE_TOKEN_KEYS) } : {}),
  }), [templateSubject, templateBody, templatePreheader, isCustomTemplate, eventName]);
  // The announcement composer's check runs on the email as it will go out: the event announcement template around this text.
  const announcementTemplateVersion = messaging?.templates.find((template) => template.key === "EVENT_ANNOUNCEMENT")?.activeVersion ?? null;
  const [broadcastWarningsAcknowledged, setBroadcastWarningsAcknowledged] = useState(false);
  const announcementCheck = useMemo(() => {
    const fallback = DEFAULT_MESSAGE_TEMPLATES.EVENT_ANNOUNCEMENT;
    return runSendCheck(announcementSendCheckInput({
      templateSubject: announcementTemplateVersion?.subjectTemplate ?? fallback.subject,
      templateBody: announcementTemplateVersion?.bodyTemplate ?? fallback.body,
      templatePreheader: announcementTemplateVersion?.preheaderTemplate ?? null,
      announcement: { title: draftValues.title, body: draftValues.body, preheader: draftValues.preheader },
      anchors: ANNOUNCEMENT_CHECK_ANCHORS,
      eventName,
    }));
  }, [announcementTemplateVersion, draftValues.title, draftValues.body, draftValues.preheader, eventName]);
  const libraryImages = useMemo(() => {
    const known = new Set<string>();
    return [...uploadedImages, ...(messaging?.inlineImages ?? [])].filter((image) => {
      if (known.has(image.id)) return false;
      known.add(image.id);
      return true;
    });
  }, [uploadedImages, messaging?.inlineImages]);
  // The section list's findings (#837): the rules the server runs on save, plus uploaded pictures that are gone.
  const sectionIssues = useMemo(
    () => (draftValues.sections ? validateAnnouncementSections(draftValues.sections, { knownImageIds: new Set(libraryImages.map((image) => image.id)) }) : []),
    [draftValues.sections, libraryImages],
  );
  // The composer's preview: the published announcement template around this message, rendered as delivery renders it.
  const announcementPreview = useMemo(() => {
    if (!draftOpen || !draftValues.sections) return null;
    const fallback = DEFAULT_MESSAGE_TEMPLATES.EVENT_ANNOUNCEMENT;
    const rendered = renderMessageTemplate(
      {
        subject: announcementTemplateVersion?.subjectTemplate ?? fallback.subject,
        preheader: draftValues.preheader?.trim() ? draftValues.preheader : announcementTemplateVersion?.preheaderTemplate ?? null,
        body: withChurchBilledLinkWording(announcementTemplateVersion?.bodyTemplate ?? fallback.body, isChurchBilled),
      },
      { ...SAMPLE_MESSAGE_TEMPLATE_CONTEXT, event_name: eventName, announcement_title: draftValues.title.trim() || "Event update", announcement_body: draftValues.body },
    );
    return {
      subject: withPreviewLinks(rendered.subject),
      preheader: rendered.preheader ? withPreviewLinks(rendered.preheader) : null,
      // The text part as delivery sends it: the same flattening of the same message (#837).
      text: markdownToPlainText(withPreviewLinks(rendered.body)),
      bodyHtml: withPreviewLinks(rendered.bodyHtml),
    };
  }, [draftOpen, draftValues.sections, draftValues.title, draftValues.body, draftValues.preheader, announcementTemplateVersion, eventName, isChurchBilled]);
  // Pictures in a preview or a captured message load through the staff-only file route, as data, because the
  // preview frame is sandboxed and carries no session.
  const previewImageIds = useMemo(() => {
    const ids = new Set<string>();
    for (const html of [preview.bodyHtml, announcementPreview?.bodyHtml ?? "", messaging?.messages.find((message) => message.id === selectedMessageId)?.bodyHtml ?? ""]) {
      for (const match of html.matchAll(/<img src="msgfile:([A-Za-z0-9_-]{8,64})"/g)) ids.add(match[1]);
    }
    return [...ids];
  }, [preview.bodyHtml, announcementPreview?.bodyHtml, messaging?.messages, selectedMessageId]);
  useEffect(() => {
    const missing = previewImageIds.filter((id) => !(id in imageData));
    if (missing.length === 0) return;
    let cancelled = false;
    void Promise.all(missing.map(async (id) => {
      try {
        const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/message-files/${encodeURIComponent(id)}?disposition=inline`, { cache: "no-store" });
        if (!response.ok) return [id, ""] as const;
        const blob = await response.blob();
        const url = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
          reader.onerror = () => resolve("");
          reader.readAsDataURL(blob);
        });
        return [id, url] as const;
      } catch {
        return [id, ""] as const;
      }
    })).then((entries) => {
      if (cancelled) return;
      setImageData((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });
    return () => { cancelled = true; };
  }, [previewImageIds, imageData, eventId]);
  // The sandboxed preview cannot load the public logo address (the page only allows its own, blob: and data: images), so a
  // preview shows the event name where the sent email shows the logo (#283). Colors are the same.
  function previewEmailLook(look: EmailLook | null | undefined): EmailLook | null {
    return look ? { primary: look.primary, accent: look.accent, eventName: look.eventName } : null;
  }
  // A queued message with no stamp yet (never tried, or every earlier try ended before the stamp) gets the look published
  // when delivery next tries it, so it previews as the current one.
  // Club email (#283 follow-up) uses the look only when the event's switch is on; a look already stamped always wins.
  function messageEmailLook(message: { emailLook?: EmailLook | null; status: string; templateKey: string; clubLinked?: boolean }) {
    const queued = message.status === "PENDING" || message.status === "PROCESSING";
    return previewEmailLook(previewEmailLookChoice({
      templateKey: message.templateKey,
      clubLinked: message.clubLinked,
      stampedLook: message.emailLook,
      currentLook: messaging?.currentEmailLook,
      useCurrentWhenUnstamped: queued,
      clubEmailsUseRegistrationLook: messaging?.clubEmailsUseRegistrationLook,
    }));
  }
  function withPreviewImages(html: string) {
    return html.replace(/<img src="msgfile:([A-Za-z0-9_-]{8,64})"/g, (match, id: string) => (
      imageData[id] ? `<img src="${imageData[id]}"` : match
    ));
  }

  const templateDirty = Boolean(selectedTemplate && (
    templateSubject !== (selectedTemplate.activeVersion?.subjectTemplate ?? "")
    || templateBody !== (selectedTemplate.activeVersion?.bodyTemplate ?? "")
    || templatePreheader !== (selectedTemplate.activeVersion?.preheaderTemplate ?? "")
    || templateEnabled !== selectedTemplate.isEnabled
    || templateAttachments.map((file) => file.id).join(",")
      !== (selectedTemplate.activeVersion?.attachments ?? []).map((file) => file.id).join(",")
  ));
  // Inline email checks for the event's email settings (#1193), the same validator the server runs. An old saved reply-to is
  // flagged but never blocks; the address list names the line that fails, never the address.
  const [settingsTouched, setSettingsTouched] = useState({ replyTo: false, recipients: false });
  const replyToProblem = inlineFieldProblem("Reply-to email", "email", settingsDraft.replyToEmail, messaging?.settings.replyToEmail, settingsTouched.replyTo);
  const badRecipientLine = !canUseRegistrationDetails ? -1 : settingsDraft.internalNotificationEmails.split(/[\n,;]+/).map((email) => email.trim()).filter(Boolean).findIndex((email) => !isEmail(email));
  const recipientsProblem = badRecipientLine >= 0 && settingsTouched.recipients ? problemMessage(`Recipient ${badRecipientLine + 1}`, EMAIL_PROBLEM) : "";
  const savedSettingsDraft = settingsDraftFromMessaging(messaging, productName);
  const settingsDirty = JSON.stringify(settingsDraft) !== JSON.stringify(savedSettingsDraft);
  const reminderDirty = reminderConfirmed;
  const shirtSizeDirty = shirtSizeConfirmed;
  const resendDirty = resendConfirmed || resendRecipientEmail.trim().length > 0;
  useEffect(() => {
    const mode = modeFocusRef.current;
    if (!mode) return;
    modeFocusRef.current = null;
    window.setTimeout(() => {
      const field = document.getElementById("announcement-body");
      if (mode === "plain") {
        field?.focus();
        return;
      }
      const first = field?.querySelector<HTMLElement>('[data-section] input:not([type="file"]), [data-section] textarea, [data-section] select');
      (first ?? field?.querySelector<HTMLElement>("[data-add-group]"))?.focus();
    }, 0);
  });
  // The "fix the highlighted sections" banner goes away once every section is valid.
  const draftError = error === SECTION_FIX_MESSAGE && sectionIssues.length === 0 ? "" : error;

  const draftDirty = draftOpen && (draftUploading || announcementDraftIsDirty(
    draftBaseline,
    draftValues,
    draftAttachments.map((file) => file.id),
  ));
  const hasUnsavedChanges = templateDirty
    || draftDirty
    || settingsDirty
    || reminderDirty
    || shirtSizeDirty
    || resendDirty;
  useUnsavedChangesGuard(
    hasUnsavedChanges,
    "These communication changes have not been published or saved. Leave and discard them?",
  );

  const deliveryQueryRef = useRef<DeliveryLogQuery>(DEFAULT_DELIVERY_QUERY);
  useEffect(() => {
    deliveryQueryRef.current = messaging ? { status: messaging.messageLog.status, page: messaging.messageLog.page } : DEFAULT_DELIVERY_QUERY;
  }, [messaging]);
  const [refreshingDeliveries, setRefreshingDeliveries] = useState(false);
  // "Retry failed" (#860): preview, then confirm. The request id stays with one preview so a repeated click replays.
  const [retryFailedOpen, setRetryFailedOpen] = useState(false);
  const [retryFailedScope, setRetryFailedScope] = useState("EVENT");
  const [retryFailedPreview, setRetryFailedPreview] = useState<FailedMessagesRetryPreview | null>(null);
  const [retryFailedLoading, setRetryFailedLoading] = useState(false);
  const [retryFailedError, setRetryFailedError] = useState("");
  const retryFailedRequestRef = useRef<{ key: string; id: string } | null>(null);
  const retryFailedLoadRef = useRef(0);
  const deliverySlice = useMemo(
    () => messaging ? sliceFromCount(messaging.messages, messaging.messageLog.page, messaging.messageLog.total, messaging.messageLog.pageSize) : sliceFromCount([], 1, 0, DELIVERY_PAGE_SIZE),
    [messaging],
  );

  function setQuery(nextView: CommunicationsView, resource?: { template?: string; message?: string; status?: string; page?: number }) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("view", nextView);
    for (const key of ["template", "version", "message", "status", "page", "new"]) params.delete(key);
    if (resource?.template) params.set("template", resource.template);
    if (resource?.message) params.set("message", resource.message);
    if (resource?.status && resource.status !== "ALL") params.set("status", resource.status);
    if (resource?.page && resource.page > 1) params.set("page", String(resource.page));
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  function setDraftField(field: "title" | "body" | "priority" | "preheader", value: string) {
    setDraftValues((current) => ({ ...current, [field]: value }));
  }

  /** The composer's sections changed: the stored message is always what they compile to (#837). */
  function setDraftSections(next: AnnouncementSectionsPayload) {
    setDraftValues((current) => ({ ...current, sections: next, body: compileSectionsToMarkdown(next) }));
  }

  /** A change to the sections as they are now (an upload that finishes late must not undo what was typed since). */
  function updateDraftSections(update: (current: AnnouncementSectionsPayload) => AnnouncementSectionsPayload) {
    setDraftValues((current) => {
      if (!current.sections) return current;
      const next = update(current.sections);
      return { ...current, sections: next, body: compileSectionsToMarkdown(next) };
    });
  }

  /** "Build from sections": the message typed so far becomes the first text section, so nothing is lost. */
  function startSections() {
    const typed = draftValues.body.trim();
    setDraftSections({
      version: 1,
      sections: typed ? [{ ...blankSection("text"), text: typed } as AnnouncementSection] : [],
    });
    setSectionIssuesShown(false);
    modeFocusRef.current = "sections";
  }

  /** Back to one plain message: the compiled text stays, the sections as a list are dropped. */
  async function stopSections() {
    setError("");
    const plain = draftValues.sections ? sectionsToPlainMessage(draftValues.sections) : null;
    if (plain?.tooLong) {
      setError(`The message is ${plain.length.toLocaleString("en-US")} characters, and a plain-text message can hold ${LEGACY_ANNOUNCEMENT_BODY_MAX.toLocaleString("en-US")}. Shorten the sections first, or keep building from sections.`);
      return;
    }
    if ((draftValues.sections?.sections.length ?? 0) > 0) {
      const ok = await askConfirm({
        title: "Switch to plain text?",
        body: <p>The message keeps its text, but you will no longer be able to move or edit it as sections. You can build from sections again, which starts a new list. Nothing is published or sent.</p>,
        confirmLabel: "Switch to plain text",
        cancelLabel: "Keep sections",
        destructive: false,
      });
      if (!ok) return;
    }
    setDraftValues((current) => ({ ...current, sections: null, body: plain ? plain.body : current.body }));
    modeFocusRef.current = "plain";
  }

  function closeDraftEditor() {
    setError("");
    setDraftUploading(false);
    setDraftOpen(false);
    setDraftPrefill(null);
    setDraftBaseline(null);
    setSectionIssuesShown(false);
    setDraftValues(blankAnnouncementValues);
    setDraftAttachments([]);
  }

  /** Opens the composer on a loaded baseline: blank, the saved draft being edited, or the correction's prefill. */
  function openDraftEditor(
    values: AnnouncementDraftValues,
    attachments: MessageFileRecord[],
    prefill: { title: string; body: string; priority: string; preheader?: string; editId?: string } | null,
  ) {
    setError("");
    setNotice("");
    setDraftPrefill(prefill);
    setDraftValues(values);
    setDraftAttachments(attachments);
    setDraftBaseline(announcementDraftBaseline(values, attachments.map((file) => file.id)));
    setDraftOpen(true);
  }

  /**
   * Close, Cancel, Escape and the backdrop all come here: clean closes at once,
   * dirty asks Keep editing / Discard changes, saving waits (#1104). Closing
   * never saves, publishes or sends anything.
   */
  async function requestDraftClose() {
    const decision = editorCloseDecision({ saving, reviewing: draftReviewingRef.current, dirty: draftDirty });
    if (decision === "ignore") return;
    if (decision === "confirm") {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      draftReviewingRef.current = true;
      const discard = await askConfirm({ ...announcementDiscardPrompt, body: <p>{announcementDiscardPrompt.body}</p> });
      draftReviewingRef.current = false;
      if (!discard) {
        // Keep editing: focus returns to the field it was on, else the dialog.
        window.requestAnimationFrame(() => {
          const dialog = document.querySelector<HTMLElement>("[role='dialog'][aria-labelledby='draft-title']");
          if (previous && dialog?.contains(previous) && previous.isConnected) previous.focus();
          else dialog?.focus();
        });
        return;
      }
    }
    closeDraftEditor();
  }
  const draftDialogRef = useAccessibleDialog<HTMLElement>(draftOpen, () => { void requestDraftClose(); });

  function resetEditorDrafts() {
    setTemplateSubject(selectedTemplate?.activeVersion?.subjectTemplate ?? "");
    setTemplateBody(selectedTemplate?.activeVersion?.bodyTemplate ?? "");
    setTemplatePreheader(selectedTemplate?.activeVersion?.preheaderTemplate ?? "");
    setTemplateEnabled(selectedTemplate?.isEnabled ?? true);
    setTemplateAttachments(selectedTemplate?.activeVersion?.attachments ?? []);
    setSettingsDraft(settingsDraftFromMessaging(messaging, productName));
    setReminderConfirmed(false);
    setReminderBatchId("");
    setShirtSizeConfirmed(false);
    setShirtSizeBatchId("");
    setTestAcknowledgeExposure(false);
    setResendRecipientEmail("");
    setResendConfirmed(false);
    setResendRequestId("");
    setRetryRequestId("");
  }

  async function confirmDiscardEditorChanges() {
    if (!hasUnsavedChanges) return true;
    if (!(await askConfirm({
      title: "Discard the unpublished communication changes",
      body: <p>Edits to the announcement, template or message you have open are lost.</p>,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    }))) return false;
    resetEditorDrafts();
    return true;
  }

  async function changeView(nextView: CommunicationsView) {
    if (nextView === view) return;
    if (!(await confirmDiscardEditorChanges())) return;
    setError("");
    setNotice("");
    setView(nextView);
    setQuery(nextView);
  }

  const queuedOrSending = messaging
    ? messaging.counts.PENDING + messaging.counts.PROCESSING
    : 0;
  useEffect(() => {
    if (view !== "deliveries" || !canManage || queuedOrSending === 0) return;
    let stopped = false;
    const refresh = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const response = await fetch(deliveryReadUrl(eventId, deliveryQueryRef.current), { cache: "no-store" });
        const result = await response.json().catch(() => ({})) as ApiResult;
        if (!stopped && response.ok && result.messaging) setMessaging(result.messaging);
      } catch {
        // A missed refresh is harmless: the next tick or the Refresh button tries again.
      }
    };
    const timer = window.setInterval(refresh, DELIVERY_REFRESH_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view, canManage, queuedOrSending, eventId]);

  async function messagingRequest(url: string, init: RequestInit, successMessage: string): Promise<MessagingWorkspaceData | null> {
    setSaving(true);
    setError("");
    setNotice("");
    setSiteUpdating(false);
    try {
      const response = await submitJson(
        url,
        typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        { method: (init.method ?? "POST") as "POST" | "PUT" | "PATCH" | "DELETE" },
      );
      if (response.unavailable) {
        // A restart: the form keeps what was typed and Try again re-sends it (#1263).
        retryRef.current = () => void messagingRequest(url, init, successMessage);
        setSiteUpdating(unavailableMessage(response));
        return null;
      }
      const result = response.body as ApiResult;
      if (!response.ok || !result.messaging) {
        throw new Error(result.message ?? result.issues?.[0]?.message ?? "The communication request could not be completed.");
      }
      acceptMessaging(result.messaging);
      setNotice(successMessage);
      return result.messaging;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The communication request could not be completed.");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function createDraft(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (draftUploading) return;
    setSaving(true);
    setError("");
    setNotice("");
    const form = new FormData(submitEvent.currentTarget);
    const editId = draftPrefill?.editId;
    const sections = draftValues.sections ?? null;
    if (sections && sectionIssues.length > 0) {
      // The same findings the server enforces; they show beside the fields, and nothing is sent.
      setSectionIssuesShown(true);
      setSaving(false);
      setError(SECTION_FIX_MESSAGE);
      return;
    }
    const payload = {
      title: form.get("title"),
      body: sections ? compileSectionsToMarkdown(sections) : form.get("body"),
      sections,
      preheader: (draftValues.preheader ?? "").trim() || null,
      priority: form.get("priority"),
      attachmentFileIds: draftAttachments.map((file) => file.id),
    };
    await sendDraft(editId, payload);
  }

  async function sendDraft(editId: string | undefined, payload: Record<string, unknown>) {
    setSaving(true);
    setError("");
    setSiteUpdating(false);
    try {
      const response = await submitJson(
        editId ? `/api/events/${eventId}/announcements/${editId}` : `/api/events/${eventId}/announcements`,
        payload,
        { method: editId ? "PUT" : "POST" },
      );
      // A restart: the composer keeps the draft text and Try again re-sends it (#1263).
      if (response.unavailable) {
        retryRef.current = () => void sendDraft(editId, payload);
        setSiteUpdating(unavailableMessage(response));
        return;
      }
      const result = response.body as ApiResult;
      if (!response.ok || !result.announcement) {
        throw new Error(result.message ?? result.issues?.[0]?.message ?? (editId ? "Unable to save the draft." : "Unable to create the draft."));
      }
      if (editId) {
        setAnnouncements((current) => current.map((row) => row.id === editId ? { ...row, ...result.announcement! } : row));
      } else {
        setAnnouncements((current) => [result.announcement!, ...current]);
      }
      closeDraftEditor();
      setNotice(editId ? "Announcement draft saved. Nothing was published or sent." : "Announcement draft created. Nothing was published or sent.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to create the draft.");
    } finally {
      setSaving(false);
    }
  }

  /**
   * Edit a draft (#571 F-9): reopens the composer with the draft's own text.
   * Saving updates the draft in place; it never publishes or sends anything.
   */
  function startDraftEdit(announcement: AnnouncementRecord) {
    openDraftEditor(
      { title: announcement.title, body: announcement.body, priority: announcement.priority, preheader: announcement.preheader ?? "", sections: announcement.sections ?? null },
      announcement.attachments ?? [],
      { title: announcement.title, body: announcement.body, priority: announcement.priority, preheader: announcement.preheader ?? "", editId: announcement.id },
    );
  }

  function cancelDiscard() {
    if (discarding) return;
    setDiscardTarget(null);
    setDiscardError("");
  }

  /** Discard a draft (#571 F-9), after confirmation. Audited; nothing is sent. */
  async function confirmDiscard() {
    if (!discardTarget || discarding) return;
    setDiscarding(true);
    setDiscardError("");
    try {
      const response = await fetch(`/api/events/${eventId}/announcements/${discardTarget.id}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok) throw new Error(result.message ?? "Unable to discard the draft.");
      const id = discardTarget.id;
      setAnnouncements((current) => current.filter((row) => row.id !== id));
      setDiscardTarget(null);
      setNotice("Announcement draft discarded. Nothing was sent.");
    } catch (caught) {
      setDiscardError(caught instanceof Error ? caught.message : "Unable to discard the draft.");
    } finally {
      setDiscarding(false);
    }
  }

  async function publishAnnouncement(id: string) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/announcements/${id}`, { method: "PATCH" });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.announcement) throw new Error(result.message ?? "Unable to publish the announcement.");
      setAnnouncements((current) => current.map((row) => row.id === id
        ? { ...row, status: "PUBLISHED", publishedAt: result.announcement!.publishedAt }
        : row));
      setNotice("Announcement published to the local event feed.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to publish the announcement.");
    } finally {
      setSaving(false);
    }
  }

  async function setAnnouncementPinned(announcement: AnnouncementRecord, pinned: boolean) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/announcements/${announcement.id}/pin`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.announcement) throw new Error(result.message ?? "Unable to update the announcement pin.");
      setAnnouncements((current) => current.map((row) => row.id === announcement.id
        ? { ...row, pinnedAt: result.announcement!.pinnedAt }
        : row));
      setNotice(pinned ? "Official update pinned to the attendee timeline." : "Official update returned to chronological order.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the announcement pin.");
    } finally {
      setSaving(false);
    }
  }

  /** Marks an announcement essential, or clears it (#838): a communications or event manager's call, audited on the server. */
  async function setAnnouncementEssential(announcement: AnnouncementRecord, essential: boolean) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/announcements/${announcement.id}/essential`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ essential }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok) throw new Error(result.message ?? "Unable to update the essential mark.");
      setAnnouncements((current) => current.map((row) => row.id === announcement.id ? { ...row, isEssential: essential } : row));
      setNotice(essential
        ? "Marked essential: this announcement reaches people who opted out, including emails already queued but not yet sent."
        : "No longer essential: people who opted out are skipped, including emails already queued but not yet sent.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the essential mark.");
    } finally {
      setSaving(false);
    }
  }

  /**
   * Opens the review step (#472) rather than sending anything: the dialog
   * loads a fresh preview — recipient count, audience, subject, delivery
   * mode — and only `confirmBroadcast` below, run from an explicit confirm
   * in that dialog, ever calls the send endpoint.
   */
  async function broadcastAnnouncement(announcement: AnnouncementRecord): Promise<boolean> {
    const requestId = broadcastReviewRequestRef.current + 1;
    broadcastReviewRequestRef.current = requestId;
    const batchId = unsettledBroadcastBatchRef.current[announcement.id] ?? crypto.randomUUID();
    setBroadcastReview({ announcement, preview: null, batchId });
    setBroadcastWarningsAcknowledged(false);
    setBroadcastReviewError("");
    setBroadcastReviewLoading(true);
    try {
      const response = await fetch(
        `/api/events/${eventId}/announcements/${announcement.id}/broadcast`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "preview" }),
        },
      );
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.preview) {
        throw new Error(result.message ?? "Unable to review this announcement.");
      }
      if (broadcastReviewRequestRef.current !== requestId) return false;
      setBroadcastReview({ announcement, preview: result.preview, batchId });
      return true;
    } catch (caught) {
      if (broadcastReviewRequestRef.current !== requestId) return false;
      setBroadcastReviewError(caught instanceof Error ? caught.message : "Unable to review this announcement.");
      return false;
    } finally {
      if (broadcastReviewRequestRef.current === requestId) setBroadcastReviewLoading(false);
    }
  }

  function cancelBroadcastReview() {
    if (broadcasting) return;
    broadcastReviewRequestRef.current += 1;
    setBroadcastReviewLoading(false);
    setBroadcastReview(null);
    setBroadcastReviewError("");
  }

  async function confirmBroadcast() {
    if (!broadcastReview?.preview) return;
    if (!announcementBroadcastConfirmState({
      loading: broadcastReviewLoading,
      error: broadcastReviewError,
      preview: broadcastReview.preview,
      warningsAcknowledged: broadcastWarningsAcknowledged,
    }).canConfirm) return;
    const { announcement, preview, batchId } = broadcastReview;
    setBroadcasting(true);
    setBroadcastReviewError("");
    unsettledBroadcastBatchRef.current[announcement.id] = batchId;
    try {
      const response = await fetch(
        `/api/events/${eventId}/announcements/${announcement.id}/broadcast`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            batchId,
            previewFingerprint: preview.fingerprint,
            // The warnings staff ticked the acknowledgement for (#836); the server checks every current one is here.
            acknowledgedWarningIds: broadcastWarningsAcknowledged ? preview.sendCheck.warnings.map((warning) => warning.id) : [],
          }),
        },
      );
      // A success or a 4xx is a definite answer (a 4xx never commits a send),
      // so the next review may start a new batch.
      if (response.status < 500) delete unsettledBroadcastBatchRef.current[announcement.id];
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (response.status === 409 && (result.error === "PREVIEW_CHANGED" || result.error === "PREVIEW_REQUIRED")) {
        // The reviewed audience is out of date: reload the review so staff
        // confirm against what would actually be sent now.
        // The reloaded review brings its own new batch id.
        setBroadcasting(false);
        const reloaded = await broadcastAnnouncement(announcement);
        // A failed reload keeps its own error rather than this one.
        if (reloaded) {
          setBroadcastReviewError(result.message ?? "The review changed. Check it again before sending.");
        }
        return;
      }
      if (!response.ok || typeof result.messageCount !== "number") {
        throw new Error(result.message ?? "Unable to prepare the announcement email.");
      }
      const skipped = result.skippedCount
        ? ` ${result.skippedCount} registration${result.skippedCount === 1 ? " was" : "s were"} skipped${result.optedOutCount ? ` (${result.optedOutCount} opted out of announcements)` : ""}.`
        : "";
      if (result.deliveryMode === "EXTERNAL_EMAIL") {
        setNotice(`${result.messageCount} announcement email${result.messageCount === 1 ? " was" : "s were"} processed.${skipped}`);
      } else if (result.deliveryMode === "LOCAL_CAPTURE") {
        setNotice(`${result.messageCount} announcement preview${result.messageCount === 1 ? " was" : "s were"} captured locally; no email was sent.${skipped}`);
      } else {
        setNotice(`${result.messageCount} announcement delivery row${result.messageCount === 1 ? " was" : "s were"} recorded as suppressed; delivery is off.${skipped}`);
      }
      setBroadcastReview(null);
      router.refresh();
    } catch (caught) {
      setBroadcastReviewError(caught instanceof Error ? caught.message : "Unable to prepare the announcement email.");
    } finally {
      setBroadcasting(false);
    }
  }

  /**
   * "Send a correction" (#472): a published announcement is never edited in
   * place — this opens a new draft, prefilled with the original's text and
   * priority, which then needs its own publish and its own send review.
   */
  function startCorrection(announcement: AnnouncementRecord) {
    const prefill = {
      title: `Correction: ${announcement.title}`,
      body: announcement.body,
      priority: announcement.priority,
      preheader: announcement.preheader ?? "",
    };
    openDraftEditor({ title: prefill.title, body: prefill.body, priority: prefill.priority, preheader: prefill.preheader, sections: announcement.sections ?? null }, [], prefill);
  }

  async function publishTemplate(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (!selectedTemplate) return;
    const updated = await messagingRequest(
      `/api/events/${eventId}/message-templates/${selectedTemplate.id}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectTemplate: templateSubject,
          bodyTemplate: templateBody,
          preheaderTemplate: templatePreheader.trim() || null,
          isEnabled: templateEnabled,
          attachmentFileIds: templateAttachments.map((file) => file.id),
        }),
      },
      "A new immutable template version was published for future messages.",
    );
    if (updated) {
      const refreshed = updated.templates.find((template) => template.id === selectedTemplate.id);
      if (refreshed) {
        setSelectedTemplateId(refreshed.id);
        setTemplateSubject(refreshed.activeVersion?.subjectTemplate ?? "");
        setTemplateBody(refreshed.activeVersion?.bodyTemplate ?? "");
        setTemplatePreheader(refreshed.activeVersion?.preheaderTemplate ?? "");
        setTemplateEnabled(refreshed.isEnabled);
        setTemplateAttachments(refreshed.activeVersion?.attachments ?? []);
      }
    }
  }

  async function createTestCapture(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (!selectedTemplate) return;
    const form = new FormData(submitEvent.currentTarget);
    const updated = await messagingRequest(
      `/api/events/${eventId}/message-templates/${selectedTemplate.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientEmail: form.get("recipientEmail"),
          recipientName: form.get("recipientName"),
          realDelivery: testRealDelivery,
          confirmationCode: testConfirmationCode.trim(),
          acknowledgeLinkExposure: testAcknowledgeExposure,
        }),
      },
      testRealDelivery
        ? `A real test message was sent to ${form.get("recipientEmail")} from the central sender. Check the Delivery log for the provider result.`
        : "The test message was captured locally. No email was sent.",
    );
    setTestAcknowledgeExposure(false);
    if (updated?.messages[0]) setSelectedMessageId(updated.messages[0].id);
  }

  async function saveSettings(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setSettingsTouched({ replyTo: true, recipients: true });
    if (replyToProblem.blocking || badRecipientLine >= 0) {
      setError("Check the highlighted email addresses and try again.");
      return;
    }
    const recipients = settingsDraft.internalNotificationEmails
      .split(/[\n,;]+/)
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const updated = await messagingRequest(
      `/api/events/${eventId}/messaging-settings`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          senderName: settingsDraft.senderName,
          replyToEmail: settingsDraft.replyToEmail,
          ...(canUseRegistrationDetails ? { internalNotificationEmails: recipients } : {}),
        }),
      },
      savedMessage(),
    );
    if (updated) setSettingsDraft(settingsDraftFromMessaging(updated, productName));
  }

  async function processQueue() {
    await messagingRequest(
      `/api/events/${eventId}/messages/process`,
      { method: "POST" },
      messaging?.settings.deliveryMode === "EXTERNAL_EMAIL"
        ? "The available email queue was processed. Delivery status will keep updating as the email provider reports back."
        : "All available queued messages were processed into local previews.",
    );
  }

  /** Reads one page of the log from the server (the status and page are the database's filter and offset). */
  async function readDeliveries(query: DeliveryLogQuery = deliveryQueryRef.current) {
    const response = await fetch(deliveryReadUrl(eventId, query), { cache: "no-store" });
    const result = await response.json().catch(() => ({})) as ApiResult;
    if (!response.ok || !result.messaging) {
      throw new Error(result.message ?? "The delivery log could not be refreshed.");
    }
    setMessaging(result.messaging);
    return result.messaging;
  }

  /** A response from an action carries the log's first page; keep the page and filter the person was on. */
  function acceptMessaging(next: MessagingWorkspaceData, showNewest = false) {
    setMessaging(next);
    const query = deliveryQueryRef.current;
    // After an action that selects a new message the first page of every status is what is shown, so it is not re-read.
    if (!showNewest && (query.status !== "ALL" || query.page > 1)) void readDeliveries(query).catch(() => {});
  }

  async function refreshDeliveries() {
    setRefreshingDeliveries(true);
    setError("");
    try {
      await readDeliveries();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The delivery log could not be refreshed.");
    } finally {
      setRefreshingDeliveries(false);
    }
  }

  async function loadRetryFailedPreview(scopeValue: string) {
    const requestNumber = retryFailedLoadRef.current + 1;
    retryFailedLoadRef.current = requestNumber;
    // "LATEST" opens on the newest failed batch; the server answers with the batch it chose.
    if (scopeValue !== "LATEST") setRetryFailedScope(scopeValue);
    setRetryFailedLoading(true);
    setRetryFailedError("");
    try {
      const query = scopeValue === "EVENT"
        ? ""
        : scopeValue === "LATEST"
          ? "?scope=latest"
          : `?batchId=${encodeURIComponent(scopeValue)}`;
      const response = await fetch(`/api/events/${eventId}/messages/retry-failed${query}`, { cache: "no-store" });
      const result = await response.json().catch(() => ({})) as { preview?: FailedMessagesRetryPreview; message?: string };
      if (requestNumber !== retryFailedLoadRef.current) return;
      if (!response.ok || !result.preview) {
        throw new Error(result.message ?? "The failed messages could not be previewed.");
      }
      setRetryFailedPreview(result.preview);
      setRetryFailedScope(result.preview.scope.type === "BATCH" ? result.preview.scope.batchId : "EVENT");
    } catch (caught) {
      if (requestNumber !== retryFailedLoadRef.current) return;
      setRetryFailedPreview(null);
      setRetryFailedError(caught instanceof Error ? caught.message : "The failed messages could not be previewed.");
    } finally {
      if (requestNumber === retryFailedLoadRef.current) setRetryFailedLoading(false);
    }
  }

  function openRetryFailed() {
    setRetryFailedOpen(true);
    setNotice("");
    setError("");
    void loadRetryFailedPreview("LATEST");
  }

  function closeRetryFailed() {
    retryFailedLoadRef.current += 1;
    setRetryFailedOpen(false);
    setRetryFailedPreview(null);
    setRetryFailedError("");
    setRetryFailedLoading(false);
  }

  async function confirmRetryFailed() {
    if (!retryFailedPreview || retryFailedPreview.queueCount === 0 || retryFailedPreview.blocker) return;
    const scope = retryFailedPreview.scope;
    const key = `${scope.type === "BATCH" ? scope.batchId : "EVENT"}:${retryFailedPreview.fingerprint}`;
    // The same preview keeps the same request id, so a second click or a retry after a dropped connection replays.
    if (retryFailedRequestRef.current?.key !== key) {
      retryFailedRequestRef.current = { key, id: crypto.randomUUID() };
    }
    setSaving(true);
    setRetryFailedError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/messages/retry-failed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientRequestId: retryFailedRequestRef.current.id,
          scope,
          previewFingerprint: retryFailedPreview.fingerprint,
        }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult & { operation?: FailedMessagesRetryResult };
      if (!response.ok || !result.messaging || !result.operation) {
        throw new Error(result.message ?? result.issues?.[0]?.message ?? "The failed messages could not be retried.");
      }
      const operation = result.operation;
      acceptMessaging(result.messaging);
      retryFailedRequestRef.current = null;
      closeRetryFailed();
      setNotice(
        operation.replayed
          ? "This retry was already queued, so nothing was duplicated."
          : `Queued ${operation.queuedCount} retr${operation.queuedCount === 1 ? "y" : "ies"}`
            + (operation.skippedCount > 0 ? `; ${operation.skippedCount} skipped` : "")
            + (operation.remainingCount > 0 ? `; ${operation.remainingCount} more can be retried in another request` : "")
            + ". They are sent by the email queue in batches, not now. The counts refresh while they send.",
      );
    } catch (caught) {
      setRetryFailedError(caught instanceof Error ? caught.message : "The failed messages could not be retried.");
    } finally {
      setSaving(false);
    }
  }

  async function retryMessage() {
    if (!selectedMessage) return;
    const clientRequestId = retryRequestId || crypto.randomUUID();
    setRetryRequestId(clientRequestId);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `/api/events/${eventId}/messages/${selectedMessage.id}/retry`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(messageRetryRequestPayload(
            selectedMessage,
            clientRequestId,
          )),
        },
      );
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.messaging || !result.operation?.messageId) {
        throw new Error(
          result.message
          ?? result.issues?.[0]?.message
          ?? "The message retry could not be completed.",
        );
      }
      // The new message is the newest, so show the log's first page with every status: it is on screen and in the address.
      acceptMessaging(result.messaging, true);
      setSelectedMessageId(result.operation.messageId);
      setQuery("deliveries", { message: result.operation.messageId, status: "ALL", page: 1 });
      setRetryRequestId("");
      setNotice(result.operation.replayed
        ? "This exact retry was already recorded, so no duplicate delivery copy was created."
        : messaging?.settings.deliveryMode === "EXTERNAL_EMAIL"
          ? "A new audited retry was processed through the email provider."
          : "A new audited copy was captured locally. No email was sent.");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The message retry could not be completed.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function refreshReminderPreview() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/balance-reminders`, { cache: "no-store" });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.reminderPreview) {
        throw new Error(result.message ?? "The reminder preview could not be refreshed.");
      }
      setMessaging((current) => current
        ? { ...current, reminderPreview: result.reminderPreview! }
        : current);
      setReminderConfirmed(false);
      setReminderBatchId("");
      setNotice("The reminder audience was recalculated from current registrations and payments.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The reminder preview could not be refreshed.");
    } finally {
      setSaving(false);
    }
  }

  async function refreshShirtSizePreview() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/shirt-size-requests`, { cache: "no-store" });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.shirtSizePreview) {
        throw new Error(result.message ?? "The shirt-size preview could not be refreshed.");
      }
      setMessaging((current) => current
        ? { ...current, shirtSizePreview: result.shirtSizePreview! }
        : current);
      setShirtSizeConfirmed(false);
      setShirtSizeBatchId("");
      setNotice("The shirt-size audience was recalculated from current attendee answers.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The shirt-size preview could not be refreshed.");
    } finally {
      setSaving(false);
    }
  }

  async function createShirtSizeBatch(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (!messaging || !shirtSizeConfirmed) return;
    const clientBatchId = shirtSizeBatchId || crypto.randomUUID();
    setShirtSizeBatchId(clientBatchId);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/shirt-size-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previewFingerprint: messaging.shirtSizePreview.fingerprint,
          batchId: clientBatchId,
        }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.messaging || !result.operation) {
        if (result.shirtSizePreview) {
          setMessaging((current) => current
            ? { ...current, shirtSizePreview: result.shirtSizePreview! }
            : current);
          setShirtSizeConfirmed(false);
          setShirtSizeBatchId("");
        }
        throw new Error(result.message ?? "The shirt-size request batch could not be created.");
      }
      acceptMessaging(result.messaging);
      setShirtSizeConfirmed(false);
      setShirtSizeBatchId("");
      if (result.operation.replayed) {
        setNotice("This exact batch was already recorded, so no duplicate messages were created.");
      } else if (result.operation.deliveryMode === "EXTERNAL_EMAIL") {
        setNotice(`${result.operation.queuedCount ?? 0} shirt-size request${result.operation.queuedCount === 1 ? " is" : "s are"} queued but not sent. Review the Delivery log, then use Process email queue when ready.`);
      } else if (result.operation.deliveryMode === "LOCAL_CAPTURE") {
        setNotice(`${result.operation.capturedCount ?? 0} shirt-size request${result.operation.capturedCount === 1 ? " was" : "s were"} captured locally. No email was sent.`);
      } else {
        setNotice(`${result.operation.suppressedCount ?? 0} shirt-size request row${result.operation.suppressedCount === 1 ? " was" : "s were"} recorded as suppressed. Delivery is off, so no email was sent.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The shirt-size request batch could not be created.");
    } finally {
      setSaving(false);
    }
  }

  async function createReminderBatch(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (!messaging || !reminderConfirmed) return;
    const clientBatchId = reminderBatchId || crypto.randomUUID();
    setReminderBatchId(clientBatchId);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${eventId}/balance-reminders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previewFingerprint: messaging.reminderPreview.fingerprint,
          batchId: clientBatchId,
        }),
      });
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.messaging || !result.operation) {
        if (result.reminderPreview) {
          setMessaging((current) => current
            ? { ...current, reminderPreview: result.reminderPreview! }
            : current);
          setReminderConfirmed(false);
          setReminderBatchId("");
        }
        throw new Error(result.message ?? "The reminder batch could not be created.");
      }
      acceptMessaging(result.messaging);
      setReminderConfirmed(false);
      setReminderBatchId("");
      if (result.operation.replayed) {
        setNotice("This exact batch was already recorded, so no duplicate messages were created.");
      } else if (result.operation.deliveryMode === "EXTERNAL_EMAIL") {
        setNotice(`${result.operation.queuedCount ?? 0} reminder email${result.operation.queuedCount === 1 ? " is" : "s are"} queued but not sent. Review the Delivery log, then use Process email queue when ready.`);
      } else if (result.operation.deliveryMode === "LOCAL_CAPTURE") {
        setNotice(`${result.operation.capturedCount ?? 0} reminder preview${result.operation.capturedCount === 1 ? " was" : "s were"} captured locally. No email was sent.`);
      } else {
        setNotice(`${result.operation.suppressedCount ?? 0} reminder row${result.operation.suppressedCount === 1 ? " was" : "s were"} recorded as suppressed. Delivery is off, so no email was sent.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The reminder batch could not be created.");
    } finally {
      setSaving(false);
    }
  }

  async function resendConfirmation(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (!selectedMessage || !resendConfirmed || !canResendConfirmation(selectedMessage)) return;
    const clientRequestId = resendRequestId || crypto.randomUUID();
    setResendRequestId(clientRequestId);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `/api/events/${eventId}/messages/${selectedMessage.id}/resend-confirmation`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientRequestId,
            correctedRecipientEmail: resendRecipientEmail.trim(),
          }),
        },
      );
      const result = await response.json().catch(() => ({})) as ApiResult;
      if (!response.ok || !result.messaging || !result.operation?.messageId) {
        throw new Error(result.message ?? "The confirmation copy could not be created.");
      }
      // The new message is the newest, so show the log's first page with every status: it is on screen and in the address.
      acceptMessaging(result.messaging, true);
      setSelectedMessageId(result.operation.messageId);
      setQuery("deliveries", { message: result.operation.messageId, status: "ALL", page: 1 });
      setResendRecipientEmail("");
      setResendConfirmed(false);
      setResendRequestId("");
      if (result.operation.replayed) {
        setNotice("This confirmation action was already recorded, so no duplicate copy was created.");
      } else if (result.operation.deliveryMode === "EXTERNAL_EMAIL") {
        setNotice("The confirmation copy is queued but has not been sent. Use Process email queue when you are ready to send it.");
      } else if (result.operation.deliveryMode === "LOCAL_CAPTURE") {
        setNotice("The confirmation copy was captured locally. No email was sent and the registration contact was not changed.");
      } else {
        setNotice("The confirmation copy was recorded as suppressed. Delivery is off, so no email was sent.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The confirmation copy could not be created.");
    } finally {
      setSaving(false);
    }
  }

  async function selectTemplate(id: string) {
    if (id === selectedTemplate?.id) return;
    if (!(await confirmDiscardEditorChanges())) return;
    const template = messaging?.templates.find((candidate) => candidate.id === id);
    setSelectedTemplateId(id);
    setTemplateSubject(template?.activeVersion?.subjectTemplate ?? "");
    setTemplateBody(template?.activeVersion?.bodyTemplate ?? "");
    setTemplatePreheader(template?.activeVersion?.preheaderTemplate ?? "");
    setTemplateEnabled(template?.isEnabled ?? true);
    setTemplateAttachments(template?.activeVersion?.attachments ?? []);
    setQuery("templates", { template: id });
  }

  async function selectMessage(id: string) {
    if (id === selectedMessage?.id) return;
    if (!(await confirmDiscardEditorChanges())) return;
    setSelectedMessageId(id);
    setResendRecipientEmail("");
    setResendConfirmed(false);
    setResendRequestId("");
    setRetryRequestId("");
    setQuery("deliveries", { message: id, status: deliveryFilter, page: messaging?.messageLog.page });
  }

  async function chooseDeliveryFilter(filter: "ALL" | MessageOutboxStatusValue) {
    if (filter === deliveryFilter) return;
    if (!(await confirmDiscardEditorChanges())) return;
    await goToDeliveryPage({ status: filter, page: 1 });
  }

  /** A new filter or page is a new read of the log: the database filters and offsets, the address keeps the choice. */
  async function goToDeliveryPage(query: DeliveryLogQuery) {
    setRefreshingDeliveries(true);
    setError("");
    try {
      const next = await readDeliveries(query);
      setQuery("deliveries", { message: selectedMessageId, status: next.messageLog.status, page: next.messageLog.page });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The delivery log could not be refreshed.");
    } finally {
      setRefreshingDeliveries(false);
    }
  }

  const broadcastConfirm = announcementBroadcastConfirmState(broadcastReview
    ? { loading: broadcastReviewLoading, error: broadcastReviewError, preview: broadcastReview.preview, warningsAcknowledged: broadcastWarningsAcknowledged }
    : null);

  return (
    <section className="page-stack communications-workspace">
      {confirmDialog}
      <PageHeader
        title={staffPageTitles.emails}
        description={`Announcements, reminders and the delivery record for ${eventName}.`}
        extra={help ? <div className={styles.helpSlot}>{help}</div> : undefined}
        primary={canManage && view === "announcements" ? (
          <button className="primary-button" type="button" onClick={() => openDraftEditor(blankAnnouncementValues, [], null)}>
            <Plus aria-hidden="true" size={17} /> New announcement
          </button>
        ) : undefined}
        below={canManage ? (
          <CommunicationsTabs
            current={view}
            deliveryCount={messaging ? Object.values(messaging.counts).reduce((sum, count) => sum + count, 0) : undefined}
            eventId={eventId}
            onSelectView={(next) => void changeView(next)}
            // Only the open view is in the page (and only once its data is), so only its button names a panel.
            panelFor={view === "announcements" || messaging ? view : null}
          />
        ) : undefined}
      />

      {siteUpdating && !draftOpen && <SubmitRetryNotice message={siteUpdating} busy={saving} onRetry={() => retryRef.current?.()} />}
      {error && !draftOpen && <div className="inline-notice error" role="alert"><AlertTriangle size={17} aria-hidden="true" /> {error}</div>}
      {notice && <div className="inline-notice success" role="status"><CheckCircle2 size={17} aria-hidden="true" /> {notice}</div>}

      {view === "announcements" && (
        <ViewPanel managed={canManage} view="announcements">
        <h2 className="sr-only">Announcements</h2>
        <div className="communications-grid">
          <section className="announcement-list">
            {announcements.map((announcement) => (
              <article className={`announcement-card ${announcement.status === "PUBLISHED" ? "published" : "draft"}`} key={announcement.id} id={`announcement-${announcement.id}`}>
                <div className="announcement-head">
                  <span className="announcement-icon"><Megaphone aria-hidden="true" size={18} /></span>
                  <span className={`status-chip ${announcement.status === "PUBLISHED" ? "green" : "gold"}`}>{friendlyStatus(announcement.status)}</span>
                  {announcement.isEssential && (
                    <span className="status-chip coral" title="Sent to people who opted out of announcements">Essential</span>
                  )}
                </div>
                <h3 className={styles.wrap}>{announcement.title}</h3>
                <p className={styles.wrap}>{announcementDisplaySource(announcement)}</p>
                <footer>
                  <span>All attendees · {friendlyStatus(announcement.priority)}</span>
                  <span>{announcement.publishedAt ? new Date(announcement.publishedAt).toLocaleDateString() : "Not published"}</span>
                </footer>
                {canManage && announcement.status === "DRAFT" && (
                  <div className="announcement-actions">
                    <button className="secondary-button" type="button" disabled={saving} onClick={() => publishAnnouncement(announcement.id)}>
                      <Send aria-hidden="true" size={16} /> Publish to event feed
                    </button>
                    <ActionsMenu label="More" ariaLabel={`More actions for ${announcement.title}`}>
                      <li>
                        <button type="button" disabled={saving} onClick={() => startDraftEdit(announcement)}>Edit draft</button>
                      </li>
                      <li className="actions-menu-divider">
                        <button className="actions-menu-danger" type="button" disabled={saving} onClick={() => { setDiscardError(""); setDiscardTarget(announcement); }}>
                          Discard draft
                        </button>
                      </li>
                    </ActionsMenu>
                  </div>
                )}
                {(canManage || canMarkEssential) && announcement.status === "PUBLISHED" && (
                  <>
                    <div className="announcement-actions">
                      {canManage && (
                        <button className="secondary-button" type="button" disabled={saving || broadcastReviewLoading} onClick={() => void broadcastAnnouncement(announcement)}>
                          <Mail aria-hidden="true" size={16} /> Email active registrations
                        </button>
                      )}
                      <ActionsMenu label="More" ariaLabel={`More actions for ${announcement.title}`}>
                        {canManage && (
                          <li>
                            <button type="button" disabled={saving} onClick={() => void setAnnouncementPinned(announcement, !announcement.pinnedAt)}>
                              <Pin aria-hidden="true" size={16} /> {announcement.pinnedAt ? "Unpin update" : "Pin to timeline"}
                            </button>
                          </li>
                        )}
                        {canManage && (
                          <li>
                            <button type="button" disabled={saving} onClick={() => startCorrection(announcement)}>Send a correction</button>
                          </li>
                        )}
                        {canMarkEssential && (
                          <li>
                            <button type="button" disabled={saving} onClick={() => void setAnnouncementEssential(announcement, !announcement.isEssential)}>
                              {announcement.isEssential ? "Clear essential mark" : "Mark essential (reaches people who opted out)"}
                            </button>
                          </li>
                        )}
                      </ActionsMenu>
                    </div>
                    {canManage && <p className="quiet-copy">Published announcements can&apos;t be edited. A correction creates a new draft; it needs its own publish and its own send review before anyone receives it.</p>}
                  </>
                )}
              </article>
            ))}
            {announcements.length === 0 && (
              <>
                <EmptyState action={{ label: "New announcement", onClick: () => openDraftEditor(blankAnnouncementValues, [], null) }} actionClass="secondary-button" canCreate={canManage} className="empty-state panel" hint="Ask an event administrator to create one when attendees need an update." icon={<Megaphone aria-hidden="true" size={24} />} title="No announcements yet">Create a draft when attendees need an event-feed update.</EmptyState>
                <EventSetupHelp context="announcements" id="announcements-none" />
              </>
            )}
          </section>
          <aside className="panel audience-panel">
            <span className="announcement-icon purple"><Send aria-hidden="true" size={20} /></span>
            <h2>Publish first, email deliberately</h2>
            <p>Publishing updates the event page and attendee hub. A separate confirmed action emails active registration contacts using the central sender and this event’s display name and reply-to.</p>
            <ul><li>Staff-reviewed drafts</li><li>No automatic email on publish</li><li>Audited, event-scoped broadcasts</li></ul>
            {canManage && (
              <section aria-label="Opted out of announcements">
                <p className="eyebrow">Opted out of announcements</p>
                {announcementOptOuts.length === 0
                  ? <p className="quiet-copy">Nobody in this event has opted out. Announcement emails carry an unsubscribe link; other messages (confirmations, receipts, reminders) are never affected.</p>
                  : (
                    <ul>
                      {announcementOptOuts.map((row) => (
                        <li key={row.registrationId}>
                          <strong>{row.contactName || row.confirmationCode}</strong> · {row.confirmationCode} · {row.email}
                          {" "}— {row.scope === "ALL" ? `all ${productName} announcements` : "this event's announcements"}
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            )}
          </aside>
        </div>
        </ViewPanel>
      )}

      {view === "reminders" && messaging && (
        <ViewPanel managed={canManage} view="reminders">
        <div className="reminder-workspace">
          <section className="panel reminder-preview-panel">
            <div className="message-delivery-toolbar">
              <div>
                <p className="eyebrow">Step 1 · review only</p>
                <h2>Review the current balance audience</h2>
                <p>
                  This preview does not create or send anything. It includes only submitted or confirmed registrations with a server-calculated balance above $0 and a valid contact email.
                </p>
              </div>
              <button className="secondary-button" type="button" onClick={refreshReminderPreview} disabled={saving}>
                <RefreshCw className={saving ? "spin" : ""} size={16} aria-hidden="true" />
                Refresh preview
              </button>
            </div>

            <div className="reminder-summary" aria-label="Reminder audience summary">
              <article>
                <span className="message-stat-icon green"><Users size={18} aria-hidden="true" /></span>
                <small>Included recipients</small>
                <strong>{messaging.reminderPreview.includedCount}</strong>
              </article>
              <article>
                <span className="message-stat-icon gold"><WalletCards size={18} aria-hidden="true" /></span>
                <small>Total balance</small>
                <strong><Money cents={messaging.reminderPreview.totalBalanceCents} /></strong>
              </article>
              <article>
                <span className="message-stat-icon purple"><AlertTriangle size={18} aria-hidden="true" /></span>
                <small>Skipped registrations</small>
                <strong>{messaging.reminderPreview.skippedCount}</strong>
              </article>
            </div>

            <div className="reminder-skip-reasons">
              <div>
                <p className="eyebrow">Why registrations were skipped</p>
                <ul>
                  {messaging.reminderPreview.skipReasons.map((reason) => (
                    <li key={reason.code}>
                      <span>{reason.label}</span>
                      <strong>{reason.count}</strong>
                    </li>
                  ))}
                </ul>
              </div>
              <p>
                Balances use successful payments minus successful refunds. Draft, waitlisted, and cancelled registrations are never included.
              </p>
            </div>

            <div className="reminder-recipient-table-wrap">
              <table className="reminder-recipient-table">
                <caption>
                  Recipient rows calculated {localDate(messaging.reminderPreview.generatedAt)}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Registrant</th>
                    <th scope="col">Confirmation</th>
                    <th scope="col">Email destination</th>
                    <th scope="col">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {messaging.reminderPreview.recipients.map((recipient) => (
                    <tr key={recipient.registrationId}>
                      <td>{recipient.recipientName}</td>
                      <td>{recipient.confirmationCode}</td>
                      <td>{recipient.recipientEmail}</td>
                      <td><Money cents={recipient.balanceCents} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {messaging.reminderPreview.recipients.length === 0 && (
                <EmptyState hint="Nothing to do here. Reminders become possible when a registration has a balance and a valid contact email." icon={<CheckCircle2 size={24} aria-hidden="true" />} title="No balance reminders are needed">No active registration currently has both a balance due and a valid contact email.</EmptyState>
              )}
            </div>
          </section>

          <form className="panel reminder-confirm-panel" onSubmit={createReminderBatch}>
            <div>
              <p className="eyebrow">Step 2 · explicit action</p>
              <h2>
                {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? "Create the reviewed email queue"
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? "Create local reminder previews"
                    : "Record a suppressed reminder batch"}
              </h2>
              <p>
                {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? "This creates queued email rows only. It does not send them; a separate Process email queue action in the Delivery log is still required."
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? `This renders and captures the reviewed reminders inside ${productName}. No email provider is contacted.`
                    : "Delivery is off. The reviewed rows will be recorded as suppressed for audit history, and no email will be sent."}
              </p>
            </div>
            {!messaging.reminderPreview.templateEnabled && (
              <div className="inline-notice error" role="alert">
                <AlertTriangle size={17} aria-hidden="true" />
                The Balance reminder template is disabled. This batch will be recorded as suppressed even if the delivery mode is on.
              </div>
            )}
            <label className="message-enabled-toggle reminder-confirm-check">
              <input
                type="checkbox"
                checked={reminderConfirmed}
                required
                onChange={(event) => setReminderConfirmed(event.target.checked)}
              />
              <span>
                <strong>I reviewed all {messaging.reminderPreview.includedCount} recipient{messaging.reminderPreview.includedCount === 1 ? "" : "s"} and the total balance of <Money cents={messaging.reminderPreview.totalBalanceCents} />.</strong>
                <small>
                  I understand this action uses the exact preview above. If a registration, payment, refund, email, template, or sender setting changes, {productName} will stop and require a new review.
                </small>
              </span>
            </label>
            {reminderDirty && <span className="unsaved-dot" role="status">Confirmation not submitted</span>}
            <button
              className="primary-button full-button"
              type="submit"
              disabled={saving || !reminderConfirmed || messaging.reminderPreview.includedCount === 0}
            >
              <Bell size={16} aria-hidden="true" />
              {saving
                ? "Creating reviewed batch…"
                : messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? `Queue ${messaging.reminderPreview.includedCount} reminder email${messaging.reminderPreview.includedCount === 1 ? "" : "s"}`
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? `Capture ${messaging.reminderPreview.includedCount} local preview${messaging.reminderPreview.includedCount === 1 ? "" : "s"}`
                    : `Record ${messaging.reminderPreview.includedCount} suppressed row${messaging.reminderPreview.includedCount === 1 ? "" : "s"}`}
            </button>
          </form>
        </div>
        </ViewPanel>
      )}

      {view === "shirt-sizes" && messaging && (
        <ViewPanel managed={canManage} view="shirt-sizes">
        <div className="reminder-workspace">
          <section className="panel reminder-preview-panel">
            <div className="message-delivery-toolbar">
              <div>
                <p className="eyebrow">Step 1 · review only</p>
                <h2>Review who is still missing a shirt size</h2>
                <p>
                  This preview does not create or send anything. It includes submitted or confirmed registrations with a valid contact email where at least one attendee has no shirt size recorded.
                </p>
              </div>
              <button className="secondary-button" type="button" onClick={refreshShirtSizePreview} disabled={saving}>
                <RefreshCw className={saving ? "spin" : ""} size={16} aria-hidden="true" />
                Refresh preview
              </button>
            </div>

            <div className="reminder-summary" aria-label="Shirt size audience summary">
              <article>
                <span className="message-stat-icon green"><Users size={18} aria-hidden="true" /></span>
                <small>Included recipients</small>
                <strong>{messaging.shirtSizePreview.includedCount}</strong>
              </article>
              <article>
                <span className="message-stat-icon gold"><Shirt size={18} aria-hidden="true" /></span>
                <small>Attendees missing a size</small>
                <strong>{messaging.shirtSizePreview.missingAttendeeCount}</strong>
              </article>
              <article>
                <span className="message-stat-icon purple"><AlertTriangle size={18} aria-hidden="true" /></span>
                <small>Skipped registrations</small>
                <strong>{messaging.shirtSizePreview.skippedCount}</strong>
              </article>
            </div>

            <div className="reminder-skip-reasons">
              <div>
                <p className="eyebrow">Why registrations were skipped</p>
                <ul>
                  {messaging.shirtSizePreview.skipReasons.map((reason) => (
                    <li key={reason.code}>
                      <span>{reason.label}</span>
                      <strong>{reason.count}</strong>
                    </li>
                  ))}
                </ul>
              </div>
              <p>
                A partly answered registration is still included, and the message names only the attendees who still need a size. Draft, waitlisted, and cancelled registrations are never included.
              </p>
            </div>

            <div className="reminder-recipient-table-wrap">
              <table className="reminder-recipient-table">
                <caption>
                  Recipient rows calculated {localDate(messaging.shirtSizePreview.generatedAt)}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Registrant</th>
                    <th scope="col">Confirmation</th>
                    <th scope="col">Email destination</th>
                    <th scope="col">Still missing</th>
                  </tr>
                </thead>
                <tbody>
                  {messaging.shirtSizePreview.recipients.map((recipient) => (
                    <tr key={recipient.registrationId}>
                      <td>{recipient.recipientName}</td>
                      <td>{recipient.confirmationCode}</td>
                      <td>{recipient.recipientEmail}</td>
                      <td>
                        {recipient.missingCount} of {recipient.attendeeCount}
                        <small>{recipient.missingAttendeeNames.join(", ")}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {messaging.shirtSizePreview.recipients.length === 0 && (
                messaging.shirtSizePreview.eventSupportsShirtSizes ? (
                  <EmptyState hint="Nothing to do here. Requests become possible when a registration is missing a shirt size." icon={<CheckCircle2 size={24} aria-hidden="true" />} title="Every attendee has a shirt size">No active registration is currently missing a shirt size with a valid contact email.</EmptyState>
                ) : (
                  <EmptyState hint="Nothing to do here. Shirt-size requests are only for events that ask for a size." icon={<AlertTriangle size={24} aria-hidden="true" />} title="This event does not collect shirt sizes">Registrants of this event have no shirt-size question on their private page, so a request would send them to a page that cannot answer it.</EmptyState>
                )
              )}
            </div>
          </section>

          <form className="panel reminder-confirm-panel" onSubmit={createShirtSizeBatch}>
            <div>
              <p className="eyebrow">Step 2 · explicit action</p>
              <h2>
                {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? "Create the reviewed email queue"
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? "Create local shirt-size previews"
                    : "Record a suppressed shirt-size batch"}
              </h2>
              <p>
                {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? "This creates queued email rows only. It does not send them; a separate Process email queue action in the Delivery log is still required."
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? `This renders and captures the reviewed requests inside ${productName}. No email provider is contacted.`
                    : "Delivery is off. The reviewed rows will be recorded as suppressed for audit history, and no email will be sent."}
              </p>
              <p>
                Each message carries a freshly issued private management link, so a registrant who was migrated without an account reaches self-service from this message and chooses a size for each attendee there.
              </p>
            </div>
            {!messaging.shirtSizePreview.templateEnabled && (
              <div className="inline-notice error" role="alert">
                <AlertTriangle size={17} aria-hidden="true" />
                The Shirt size request template is disabled. This batch will be recorded as suppressed even if the delivery mode is on.
              </div>
            )}
            <label className="message-enabled-toggle reminder-confirm-check">
              <input
                type="checkbox"
                checked={shirtSizeConfirmed}
                required
                onChange={(event) => setShirtSizeConfirmed(event.target.checked)}
              />
              <span>
                <strong>I reviewed all {messaging.shirtSizePreview.includedCount} recipient{messaging.shirtSizePreview.includedCount === 1 ? "" : "s"} covering {messaging.shirtSizePreview.missingAttendeeCount} attendee{messaging.shirtSizePreview.missingAttendeeCount === 1 ? "" : "s"} without a size.</strong>
                <small>
                  I understand this action uses the exact preview above. If an attendee answers, or a registration, email, template, or sender setting changes, {productName} will stop and require a new review.
                </small>
              </span>
            </label>
            {shirtSizeDirty && <span className="unsaved-dot" role="status">Confirmation not submitted</span>}
            <button
              className="primary-button full-button"
              type="submit"
              disabled={saving || !shirtSizeConfirmed || messaging.shirtSizePreview.includedCount === 0}
            >
              <Shirt size={16} aria-hidden="true" />
              {saving
                ? "Creating reviewed batch…"
                : messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? `Queue ${messaging.shirtSizePreview.includedCount} shirt-size email${messaging.shirtSizePreview.includedCount === 1 ? "" : "s"}`
                  : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                    ? `Capture ${messaging.shirtSizePreview.includedCount} local preview${messaging.shirtSizePreview.includedCount === 1 ? "" : "s"}`
                    : `Record ${messaging.shirtSizePreview.includedCount} suppressed row${messaging.shirtSizePreview.includedCount === 1 ? "" : "s"}`}
            </button>
          </form>
        </div>
        </ViewPanel>
      )}

      {view === "templates" && messaging && (
        <ViewPanel managed={canManage} view="templates">
        <div className="message-template-layout">
          <aside className="panel message-template-list">
            <div className="section-heading"><div><h2>Templates</h2></div></div>
            <div>
              {messaging.templates.map((template) => (
                <button
                  aria-pressed={selectedTemplate?.id === template.id}
                  className={selectedTemplate?.id === template.id ? "selected" : ""}
                  type="button"
                  onClick={() => selectTemplate(template.id)}
                  key={template.id}
                >
                  <span className="message-template-mark"><Mail size={16} aria-hidden="true" /></span>
                  <span><strong>{template.name}</strong><small>{template.activeVersion ? `Version ${template.activeVersion.versionNumber}` : "Not published yet"} · {template.isEnabled ? "enabled" : "disabled"}</small></span>
                </button>
              ))}
            </div>
          </aside>

          {selectedTemplate ? (
            <form className="panel message-template-editor" onSubmit={publishTemplate}>
              <div className="section-heading">
                <div><p className="eyebrow">{templateLabels[selectedTemplate.key]}</p><h2>{selectedTemplate.name}</h2><p>{selectedTemplate.description}</p></div>
                <span className={`status-chip ${templateEnabled ? "green" : "purple"}`}>{templateEnabled ? "enabled" : "disabled"}</span>
              </div>
              <div className="message-safety-banner"><Clock3 size={18} aria-hidden="true" /><span><strong>Publishing affects future messages only.</strong><small>Existing queued and captured rows keep their exact subject and body snapshots.</small></span></div>
              {selectedTemplate.key === "CUSTOM_MESSAGE" && (
                <p className="quiet-copy">
                  This starts blank. Write the subject and message, add pictures, links, and attachments, then publish. Email selected sends it, with each person&apos;s own check-in QR codes and seminar choices where you add them from the token list.
                </p>
              )}
              <label>Subject<input id="template-subject" value={templateSubject} maxLength={180} required onChange={(event) => setTemplateSubject(event.target.value)} /></label>
              <label>
                Inbox preview line (optional)
                <input id="template-preheader" value={templatePreheader} maxLength={PREHEADER_MAX_LENGTH} onChange={(event) => setTemplatePreheader(event.target.value)} aria-describedby="template-preheader-help" />
                <small id="template-preheader-help" className="field-help">Shown under the subject in Gmail, Outlook and on phones, instead of &ldquo;{productName}&rdquo;. Plain text on one line; the same {"{{tokens}}"} as the subject.</small>
              </label>
              <div className="message-body-field" id="template-body">
                <strong>Message body</strong>
                <MessageBodyEditor
                  key={selectedTemplate.id}
                  value={templateBody}
                  tokens={selectedTemplate.key === "CUSTOM_MESSAGE" ? customMessageTokenKeys : templateTokenKeys}
                  tokenLabels={templateTokenLabels}
                  imageLibrary={{
                    eventId,
                    images: libraryImages,
                    onUploaded: (file) => setUploadedImages((current) => [file, ...current]),
                  }}
                  onChange={setTemplateBody}
                />
              </div>
              <MessageAttachmentsField
                eventId={eventId}
                files={templateAttachments}
                onChange={setTemplateAttachments}
                disabled={saving}
                help="Sent with every message made from this template. Publishing a new version carries them forward unless you remove them."
              />
              <label className="message-enabled-toggle">
                <input type="checkbox" checked={templateEnabled} onChange={(event) => setTemplateEnabled(event.target.checked)} />
                <span><strong>Queue this message type</strong><small>When disabled, registrations retain a suppressed audit row instead of a pending message.</small></span>
              </label>
              <SendCheckPanel result={templateCheck} idPrefix="template" onJump={(finding) => jumpToSendCheckField(finding.anchor)} />
              <div className="builder-actions">
                {templateDirty && <span className="unsaved-dot" role="status">Unpublished changes</span>}
                <button className="primary-button" type="submit" disabled={saving || !templateDirty || templateCheck.hasErrors}><Save size={16} aria-hidden="true" /> {saving ? "Publishing…" : "Publish new version"}</button>
              </div>
              <h3>Version history</h3>
              <div className="message-version-history">
                {selectedTemplate.versions.map((version) => (
                  <div key={version.id}>
                    <span><strong>Version {version.versionNumber}</strong><small>{version.createdBy ?? "System default"} · {new Date(version.createdAt).toLocaleString()}</small></span>
                    <span className={`status-chip ${version.status === "PUBLISHED" ? "green" : "purple"}`}>{friendlyStatus(version.status)}</span>
                  </div>
                ))}
              </div>
            </form>
          ) : <EmptyState className="panel empty-state" hint="Message templates are provided by the system. Ask a system administrator if none are listed." icon={<FileText size={25} />} title="No templates available">There are no message templates to edit.</EmptyState>}

          {selectedTemplate && (
            <aside className="message-preview-column">
              <article className="panel message-email-preview">
                <div className="message-preview-head"><span><Mail size={17} aria-hidden="true" /></span><div><strong>Template preview</strong><small>Formatted exactly as delivery renders it. Never sends email.</small></div></div>
                <dl>
                  <div><dt>From</dt><dd>{messaging.settings.senderName}{messaging.settings.senderEmail ? ` <${messaging.settings.senderEmail}>` : ""}</dd></div>
                  <div><dt>Reply to</dt><dd>{messaging.settings.replyToEmail || "Not configured"}</dd></div>
                  <div><dt>Subject</dt><dd>{preview.subject || "No subject"}</dd></div>
                  <div><dt>Preview</dt><dd>{preview.preheader ?? `None. Inboxes show “${productName}”.`}</dd></div>
                </dl>
                <iframe
                  className="message-body-html"
                  title="Template preview"
                  sandbox=""
                  srcDoc={renderEmailHtmlDocument({
                    title: preview.subject || "Template preview",
                    preheader: preview.preheader,
                    bodyHtml: withPreviewImages(preview.bodyHtml),
                    ...emailPreviewLayout(emailLayoutSettings, selectedTemplate.key, messaging.settings.replyToEmail, "recipient@example.org"),
                    // The event's published look, as delivery will use it for a message first attempted now (#283).
                    eventLook: previewEmailLook(previewEmailLookChoice({
                      templateKey: selectedTemplate.key,
                      currentLook: messaging.currentEmailLook,
                      useCurrentWhenUnstamped: true,
                      clubEmailsUseRegistrationLook: messaging.clubEmailsUseRegistrationLook,
                    })),
                  })}
                />
                <div className="message-preview-attachments">
                  <strong>Attachments</strong>
                  {templateAttachments.length > 0 ? (
                    <ul>
                      {templateAttachments.map((file) => (
                        <li key={file.id}>{file.filename} <small>({formatFileSize(file.sizeBytes)})</small></li>
                      ))}
                    </ul>
                  ) : <p className="quiet-copy">None. Messages made from this template carry no files.</p>}
                </div>
                <details className="message-body-plain">
                  <summary>Plain-text fallback</summary>
                  <pre>{preview.body || "No message body"}</pre>
                </details>
              </article>
              <form className="panel message-test-form" onSubmit={createTestCapture}>
                <h2>{testRealDelivery ? "Send a real test message" : "Capture a test message"}</h2>
                <p>
                  {testRealDelivery
                    ? "This sends one real email to the address below, from the central sender with this event’s display name and reply-to, so you can check what a registrant receives before a batch goes to everyone."
                    : "This creates a delivery-log row and attempt. It never contacts an email provider."}
                </p>
                {(selectedTemplate.activeVersion?.attachments.length ?? 0) > 0 && (
                  <p className="message-test-attachments">
                    The published version&apos;s attachments go with the test: {selectedTemplate.activeVersion?.attachments.map((file) => `${file.filename} (${formatFileSize(file.sizeBytes)})`).join(", ")}.
                  </p>
                )}
                <label>Recipient name<input name="recipientName" defaultValue="Local Test Recipient" required /></label>
                <label>
                  {testRealDelivery ? "Real recipient" : "Fictitious recipient"}
                  <input
                    name="recipientEmail"
                    type="email"
                    defaultValue="message.preview@example.test"
                    required
                  />
                </label>
                <label className="message-enabled-toggle">
                  <input
                    type="checkbox"
                    checked={testRealDelivery}
                    disabled={messaging.settings.deliveryMode !== "EXTERNAL_EMAIL"}
                    onChange={(event) => setTestRealDelivery(event.target.checked)}
                  />
                  <span>
                    <strong>Actually email this address</strong>
                    <small>
                      {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                        ? "Uses this event’s sender, reply-to, and domain — the parts a local capture cannot check."
                        : "Available once real email is on for this event and the central sender is set (System management → Email)."}
                    </small>
                  </span>
                </label>
                {canUseRegistrationDetails ? (
                  <label>
                    Real registration (optional)
                    <input
                      name="confirmationCode"
                      value={testConfirmationCode}
                      placeholder="e.g. WR26-1780602786558-7AC3"
                      onChange={(event) => setTestConfirmationCode(event.target.value)}
                    />
                    <small>
                      Blank uses sample data and a placeholder link. Name a confirmation code to render that registration’s real details, and the private link in the message becomes a working one.
                    </small>
                  </label>
                ) : (
                  <p>
                    Tests use sample data and a placeholder link. Naming a real registration needs permission to view sensitive data and manage registrations. Ask this event&rsquo;s Event Admin or a system administrator for access.
                  </p>
                )}
                {testConfirmationCode.trim() && testRealDelivery && (
                  <label className="message-enabled-toggle reminder-confirm-check">
                    <input
                      type="checkbox"
                      checked={testAcknowledgeExposure}
                      required
                      onChange={(event) => setTestAcknowledgeExposure(event.target.checked)}
                    />
                    <span>
                      <strong>I understand this emails a working private link to that registration.</strong>
                      <small>
                        Whoever receives it can open that registration, change its contact details, and see its balance. Send it to an address you control, and prefer a registration of your own. This is recorded against the registration and the address.
                      </small>
                    </span>
                  </label>
                )}
                <button className="secondary-button" type="submit" disabled={saving || messaging.settings.deliveryMode === "DISABLED"}>
                  <FlaskConical size={16} aria-hidden="true" />
                  {saving
                    ? (testRealDelivery ? "Sending…" : "Capturing…")
                    : (testRealDelivery ? "Send real test email" : "Capture locally")}
                </button>
              </form>
            </aside>
          )}
        </div>
        </ViewPanel>
      )}

      {view === "deliveries" && messaging && (
        <ViewPanel managed={canManage} view="deliveries">
        <div className="message-delivery-stack">
          <section className="message-delivery-summary">
            <article className="panel"><span className="message-stat-icon gold"><Clock3 size={18} /></span><small>Queued</small><strong>{messaging.counts.PENDING + messaging.counts.PROCESSING}</strong></article>
            <article className="panel"><span className="message-stat-icon green"><CheckCircle2 size={18} /></span><small>Sent / accepted</small><strong>{messaging.counts.SENT}</strong></article>
            <article className="panel"><span className="message-stat-icon purple"><FlaskConical size={18} /></span><small>Local previews</small><strong>{messaging.counts.CAPTURED}</strong></article>
            <article className="panel"><span className="message-stat-icon coral"><AlertTriangle size={18} /></span><small>Failed</small><strong>{messaging.counts.FAILED}</strong></article>
          </section>
          <section className="panel message-delivery-panel">
            <div className="message-delivery-toolbar">
              <div><h2>Delivery log</h2><p>Local preview, provider acceptance, and final delivery events are kept as separate facts. {MESSAGE_RETENTION_NOTE}</p></div>
              <div className="message-delivery-actions">
                <button className="secondary-button" type="button" onClick={refreshDeliveries} disabled={refreshingDeliveries}>
                  <RefreshCw className={refreshingDeliveries ? "spin" : ""} size={16} aria-hidden="true" /> Refresh
                </button>
                <button className="secondary-button" type="button" onClick={processQueue} disabled={saving || messaging.settings.deliveryMode === "DISABLED"}>
                  <RefreshCw className={saving ? "spin" : ""} size={16} aria-hidden="true" /> {messaging.settings.deliveryMode === "EXTERNAL_EMAIL" ? "Process email queue" : "Process local previews"}
                </button>
              </div>
            </div>
            {queuedOrSending > 0 && (
              <p className="inline-notice" role="status">{queuedOrSending} message{queuedOrSending === 1 ? " is" : "s are"} queued or sending. This log refreshes on its own every {DELIVERY_REFRESH_INTERVAL_MS / 1000} seconds while this tab is open.</p>
            )}
            {messaging.counts.FAILED > 0 && (
              <section className="retry-failed-panel" aria-label="Retry failed messages">
                <div className="retry-failed-head">
                  <div>
                    <strong>{messaging.counts.FAILED} failed message{messaging.counts.FAILED === 1 ? "" : "s"}</strong>
                    <p>A failed message is retried only if nothing in its retry chain (the original, its copies and any resend) was sent, queued or cancelled, and the same person was not sent the same email since. You review the list first, and nothing is retried until you confirm.</p>
                  </div>
                  {!retryFailedOpen && (
                    <button className="secondary-button" type="button" onClick={openRetryFailed} disabled={saving}>
                      <RefreshCw size={16} aria-hidden="true" /> Retry failed
                    </button>
                  )}
                </div>
                {retryFailedOpen && (
                  <div className="retry-failed-review">
                    <label>Which failed messages
                      <select value={retryFailedScope} onChange={(changeEvent) => void loadRetryFailedPreview(changeEvent.target.value)} disabled={saving || retryFailedLoading}>
                        <option value="EVENT">Recent failures in this event, last {retryFailedPreview?.eventScopeDays ?? 7} days{retryFailedPreview ? ` (${retryFailedPreview.eventFailedCount} failed in all)` : ""}</option>
                        {(retryFailedPreview?.batches ?? []).map((batch) => (
                          <option value={batch.batchId} key={batch.batchId}>
                            {(templateLabels[batch.templateKey] ?? batch.templateKey.toLowerCase().replaceAll("_", " "))} · {new Date(batch.sentAt).toLocaleDateString()} · {batch.failedCount} failed
                          </option>
                        ))}
                      </select>
                    </label>
                    {retryFailedLoading && <p className="quiet-copy" role="status">Checking the failed messages…</p>}
                    {retryFailedError && <p className="inline-notice error" role="alert">{retryFailedError}</p>}
                    {retryFailedPreview && !retryFailedLoading && (
                      <>
                        <dl className="retry-failed-counts">
                          <div><dt>Failed in this scope</dt><dd>{retryFailedPreview.failedCount}</dd></div>
                          <div><dt>Will be retried now</dt><dd>{retryFailedPreview.queueCount}</dd></div>
                          <div><dt>Skipped</dt><dd>{retryFailedPreview.failedCount - retryFailedPreview.eligibleCount}</dd></div>
                        </dl>
                        {retryFailedPreview.skipped.length > 0 && (
                          <ul className="retry-failed-skips">
                            {retryFailedPreview.skipped.map((item) => (
                              <li key={item.reason}><span>{item.label}</span><strong>{item.count}</strong></li>
                            ))}
                          </ul>
                        )}
                        {retryFailedPreview.eventScopeDays !== null && (
                          <p className="inline-notice" role="status">The whole-event choice retries only failures from the last {retryFailedPreview.eventScopeDays} days. Choose a batch to retry an older send.</p>
                        )}
                        {retryFailedPreview.remainingCount > 0 && (
                          <p className="inline-notice" role="status">One request retries up to {retryFailedPreview.cap} messages. {retryFailedPreview.remainingCount} more can be retried afterwards.</p>
                        )}
                        {retryFailedPreview.blocker && <p className="inline-notice error" role="alert">{retryFailedPreview.blocker.message}</p>}
                        <p className="field-help">If these failed because the email provider&apos;s sending limit was reached, wait until the limit has reset before you confirm. The copies are queued now and sent by the email queue in batches.</p>
                      </>
                    )}
                    <div className="retry-failed-actions">
                      <button className="primary-button" type="button" onClick={confirmRetryFailed} disabled={saving || retryFailedLoading || !retryFailedPreview || retryFailedPreview.queueCount === 0 || Boolean(retryFailedPreview.blocker)}>
                        <Send size={16} aria-hidden="true" /> {retryFailedPreview && retryFailedPreview.queueCount > 0 ? `Queue ${retryFailedPreview.queueCount} retr${retryFailedPreview.queueCount === 1 ? "y" : "ies"}` : "Nothing to retry"}
                      </button>
                      <button className="secondary-button" type="button" onClick={closeRetryFailed} disabled={saving}>Cancel</button>
                    </div>
                  </div>
                )}
              </section>
            )}
            <div className="message-delivery-filters" role="group" aria-label="Filter messages">
              {deliveryFilters.map((filter) => (
                <button aria-pressed={deliveryFilter === filter} className={deliveryFilter === filter ? "active" : ""} type="button" onClick={() => chooseDeliveryFilter(filter)} key={filter}>
                  {filter === "ALL" ? "All" : friendlyStatus(filter)}
                </button>
              ))}
            </div>
            <div className="message-delivery-layout">
              <div className="message-delivery-list">
                {deliverySlice.items.map((message) => (
                  <button aria-pressed={selectedMessage?.id === message.id} className={selectedMessage?.id === message.id ? "selected" : ""} type="button" onClick={() => selectMessage(message.id)} key={message.id}>
                    <span className={`message-delivery-icon ${statusTone(message.status)}`}><Mail size={17} aria-hidden="true" /></span>
                    <span><strong>{message.recipientName || message.recipientEmail}</strong><small>{message.recipientEmail} · {messageTypeLabel(message)}</small></span>
                    <span><span className={`status-chip ${statusTone(message.status)}`}>{friendlyStatus(message.status)}</span><small>{new Date(message.createdAt).toLocaleString()}</small></span>
                  </button>
                ))}
                <ListPager label="Delivery log pages" noun="messages" nounOne="message" onPage={(page) => void goToDeliveryPage({ status: deliveryFilter, page })} slice={deliverySlice} />
                {messaging.messages.length === 0 && (deliveryFilter === "ALL"
                  ? <EmptyState hint="Messages are logged here as the system sends or captures them, for example after a registration or a template test." icon={<Inbox size={24} />} title="No messages yet">Nothing has been sent or captured for this event.</EmptyState>
                  : <NoMatchesState clear={{ onClick: () => void chooseDeliveryFilter("ALL") }} icon={<Inbox size={24} />} noun="messages" />)}
              </div>
              <aside className="message-delivery-detail">
                {selectedMessage ? (
                  <>
                    <div className="message-detail-head">
                      <div><p className="eyebrow">{messageTypeLabel(selectedMessage)}</p><h2>{selectedMessage.subject}</h2></div>
                      <span className={`status-chip ${statusTone(selectedMessage.status)}`}>{friendlyStatus(selectedMessage.status)}</span>
                    </div>
                    <dl className="message-detail-meta">
                      <div><dt>Recipient</dt><dd>{selectedMessage.recipientEmail}</dd></div>
                      <div><dt>Preview line</dt><dd>{selectedMessage.preheader ?? "None"}</dd></div>
                      <div><dt>Sender snapshot</dt><dd>{selectedMessage.senderName}{selectedMessage.senderEmail ? ` <${selectedMessage.senderEmail}>` : ""}</dd></div>
                      <div><dt>Registration</dt><dd>{selectedMessage.registration?.confirmationCode ?? "Test / detached message"}</dd></div>
                      <div><dt>Template</dt><dd>{selectedMessage.templateVersion ? `Version ${selectedMessage.templateVersion.versionNumber}` : "System fallback snapshot"}</dd></div>
                      <div><dt>Provider delivery</dt><dd>{selectedMessage.providerDeliveryStatus ? friendlyStatus(selectedMessage.providerDeliveryStatus) : selectedMessage.status === "CAPTURED" ? "Local preview only" : "Not reported"}</dd></div>
                      <div><dt>Provider message</dt><dd>{selectedMessage.providerMessageId ?? "Not assigned"}</dd></div>
                    </dl>
                    {selectedMessage.files.length > 0 && (
                      <div className="message-preview-attachments">
                        <strong>Sent with this message</strong>
                        <ul>
                          {selectedMessage.files.map((file) => (
                            <li key={file.id}>
                              {file.filename} <small>({formatFileSize(file.sizeBytes)}{file.disposition === "INLINE" ? ", embedded picture" : file.disposition === "LINK" ? ", private link" : ", attachment"})</small>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {isRemovedMessage(selectedMessage) ? <p className="quiet-copy">{REMOVED_CONTENT_NOTE}</p> : (
                      <>
                      <p className="message-body-note">The private link and pass image below are stand-ins. Delivery mints a fresh one-per-message link that is never stored here.</p>
                      {selectedMessage.bodyHtml ? (
                        <iframe
                          className="message-body-html"
                          title="Captured message"
                          sandbox=""
                          srcDoc={renderEmailHtmlDocument({
                            title: selectedMessage.subject,
                            preheader: selectedMessage.preheader ? withPreviewLinks(selectedMessage.preheader) : null,
                            // The fragment stored at enqueue, shown as-is. Re-rendering
                            // the text here would re-parse registrant values as Markdown
                            // long after the safe render already decided they were not.
                            bodyHtml: withPreviewImages(withPreviewLinks(selectedMessage.bodyHtml)),
                            ...emailPreviewLayout(emailLayoutSettings, selectedMessage.templateKey, selectedMessage.replyToEmail ?? null, selectedMessage.recipientEmail, selectedMessage.clubLinked),
                            // The look stamped on this message when it was first attempted; none stamped means the platform layout unless it is still queued (#283).
                            eventLook: messageEmailLook(selectedMessage),
                          })}
                        />
                      ) : (
                        <iframe
                          className="message-body-html"
                          title="Captured message"
                          sandbox=""
                          // Written from the text as plain paragraphs, as delivery does. The preview's stand-in manage link counts
                          // as the site's own address, so the same lines become buttons here as in the sent email.
                          srcDoc={renderEmailHtmlDocument({
                            title: selectedMessage.subject,
                            preheader: selectedMessage.preheader ? withPreviewLinks(selectedMessage.preheader) : null,
                            bodyHtml: plainTextToEmailBodyHtml(withPreviewLinks(selectedMessage.bodyText), { buttonOrigins: PREVIEW_ORIGINS, productName: emailLayoutSettings.productName }),
                            ...emailPreviewLayout(emailLayoutSettings, selectedMessage.templateKey, selectedMessage.replyToEmail ?? null, selectedMessage.recipientEmail, selectedMessage.clubLinked),
                            // The look stamped on this message when it was first attempted; none stamped means the platform layout unless it is still queued (#283).
                            eventLook: messageEmailLook(selectedMessage),
                          })}
                        />
                      )}
                      <details className="message-body-plain">
                        <summary>Plain-text fallback</summary>
                        <pre className="message-body-snapshot">{withPreviewLinks(selectedMessage.bodyText)}</pre>
                      </details>
                      </>
                    )}
                    <h3>Attempts</h3>
                    <div className="message-attempts">
                      {selectedMessage.attempts.map((attempt) => (
                        <div key={attempt.id}>
                          <span className={`message-attempt-dot ${attempt.status.toLowerCase()}`} />
                          <span><strong>Attempt {attempt.attemptNumber} · {friendlyStatus(attempt.status)}</strong><small>{attempt.provider} · {localDate(attempt.completedAt ?? attempt.startedAt)}</small>{attempt.providerMessageId && <small>Provider ID: {attempt.providerMessageId}</small>}{attempt.errorMessage && <small className="form-error">{attempt.errorMessage}</small>}</span>
                        </div>
                      ))}
                      {selectedMessage.attempts.length === 0 && <p className="quiet-copy">No processing attempt has been recorded.</p>}
                    </div>
                    {selectedMessageNeedsSenderRepair && (
                      <div className={`message-retry-notice ${senderRepairReady ? "" : "is-blocked"}`} role="status">
                        <AlertTriangle size={18} aria-hidden="true" />
                        <span>
                          <strong>The original sender snapshot is blank.</strong>
                          <small>
                            {senderRepairReady
                              ? `A corrected copy can keep this subject and body while using the central sender, ${messaging.settings.senderEmail}. The failed row remains unchanged for audit history.`
                              : "Ask a system administrator to set the central sender on System management → Email before creating a corrected copy."}
                          </small>
                        </span>
                      </div>
                    )}
                    {canResendConfirmation(selectedMessage) && (
                      <form className="confirmation-resend-form" onSubmit={resendConfirmation}>
                        <div>
                          <p className="eyebrow">Audited confirmation copy</p>
                          <h3>Resend this registration confirmation</h3>
                          <p>
                            The subject and body above will be copied exactly.{canUseRegistrationDetails ? " A corrected destination applies only to this copy and never changes the person or registration contact record." : ""} If the original sender was blank, the copy uses the event’s current sender.
                          </p>
                        </div>
                        {canUseRegistrationDetails ? (
                          <label>
                            Corrected email for this copy (optional)
                            <input
                              type="email"
                              value={resendRecipientEmail}
                              maxLength={254}
                              placeholder={selectedMessage.recipientEmail}
                              onChange={(event) => setResendRecipientEmail(event.target.value)}
                            />
                            <small>Leave blank to use {selectedMessage.recipientEmail}.</small>
                          </label>
                        ) : (
                          <div>
                            <p>
                              This copy goes to {selectedMessage.recipientEmail}. Sending it to a different address needs permission to view sensitive data and manage registrations.
                            </p>
                          </div>
                        )}
                        <label className="message-enabled-toggle">
                          <input
                            type="checkbox"
                            checked={resendConfirmed}
                            required
                            onChange={(event) => setResendConfirmed(event.target.checked)}
                          />
                          <span>
                            <strong>
                              {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                                ? `I reviewed the destination and want to queue one email to ${resendRecipientEmail.trim() || selectedMessage.recipientEmail}.`
                                : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                                  ? "I want to create one local confirmation preview. No email will be sent."
                                  : "I understand delivery is off and this copy will be recorded as suppressed."}
                            </strong>
                            <small>
                              Repeating the same request cannot create a duplicate. In email mode, a separate queue-processing action is required to send it.
                            </small>
                          </span>
                        </label>
                        {resendDirty && <span className="unsaved-dot" role="status">Confirmation-copy changes not submitted</span>}
                        <button
                          className="secondary-button"
                          type="submit"
                          disabled={
                            saving
                            || !resendConfirmed
                            || (selectedMessageNeedsSenderRepair && !senderRepairReady)
                          }
                        >
                          <Send size={16} aria-hidden="true" />
                          {saving
                            ? "Creating copy…"
                            : messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                              ? selectedMessageNeedsSenderRepair
                                ? "Queue corrected confirmation"
                                : "Queue confirmation email"
                              : messaging.settings.deliveryMode === "LOCAL_CAPTURE"
                                ? "Capture confirmation locally"
                                : "Record suppressed copy"}
                        </button>
                      </form>
                    )}
                    {!canResendConfirmation(selectedMessage) && !isRemovedMessage(selectedMessage) && (
                      <button
                        className="secondary-button"
                        type="button"
                        onClick={retryMessage}
                        disabled={
                          saving
                          || messaging.settings.deliveryMode === "DISABLED"
                          || (selectedMessageNeedsSenderRepair && !senderRepairReady)
                          || selectedMessage.status === "PENDING"
                          || selectedMessage.status === "PROCESSING"
                          || (
                            messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                            && selectedMessage.status !== "FAILED"
                          )
                        }
                      >
                        <RefreshCw size={16} aria-hidden="true" /> {messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                          ? selectedMessageNeedsSenderRepair
                            ? "Send corrected copy"
                            : "Retry failed email"
                          : "Capture another audited copy"}
                      </button>
                    )}
                  </>
                ) : <EmptyState announce={false} headingLevel={3} hint="Choose a row to see its subject, body, and delivery attempts." icon={<Mail size={24} />} title="Select a message" />}
              </aside>
            </div>
          </section>
        </div>
        </ViewPanel>
      )}

      {view === "settings" && messaging && (
        <ViewPanel managed={canManage} view="settings">
        <div className="message-settings-layout">
          <form className="panel message-settings-form" onSubmit={saveSettings}>
            <div className="section-heading"><div><h2>Sender & notifications</h2><p>These values are snapshotted onto future outbox rows.</p></div></div>
            <p className="message-delivery-state" data-state={messaging.settings.deliveryReason === "PAUSED" ? "paused" : messaging.settings.deliveryMode === "EXTERNAL_EMAIL" ? "on" : "capture"} role="status">
              {messaging.settings.deliveryReason === "PAUSED"
                ? "Paused by a system administrator"
                : messaging.settings.deliveryReason === "SENDER_MISSING"
                  ? "Email is waiting: the central sender is not set (System management → Email)"
                : messaging.settings.deliveryMode === "EXTERNAL_EMAIL"
                  ? "Email: on (set on System management → Email)"
                  : "Email: not sent from this environment (set on System management → Email)"}
            </p>
            <p className="field-help">
              Email goes out from {messaging.settings.senderEmail ? <strong>{messaging.settings.senderEmail}</strong> : "the central sender address (not set yet)"}, the same for every event.
              You can change only the display name and the reply-to for this event.
            </p>
            <div className="form-grid two-column">
              <label>Display name<input name="senderName" value={settingsDraft.senderName} minLength={2} maxLength={120} required onChange={(event) => setSettingsDraft((current) => ({ ...current, senderName: event.target.value }))} /><small>Shown as the sender, for example &quot;Women&apos;s Retreat Team&quot;. The platform name is {messaging.settings.centralSenderName}.</small></label>
              <label>Reply-to email<input name="replyToEmail" type="email" inputMode="email" autoComplete="off" aria-invalid={replyToProblem.message ? true : undefined} aria-describedby={replyToProblem.message ? "reply-to-error" : undefined} onBlur={() => setSettingsTouched((current) => ({ ...current, replyTo: true }))} value={settingsDraft.replyToEmail} placeholder={messaging.settings.centralReplyToEmail || "registration@example.test"} onChange={(event) => setSettingsDraft((current) => ({ ...current, replyToEmail: event.target.value }))} /><small>Leave blank to use the platform reply-to{messaging.settings.centralReplyToEmail ? ` (${messaging.settings.centralReplyToEmail})` : ""}.</small>{replyToProblem.message && <small className="field-error" id="reply-to-error" role="alert">{replyToProblem.message}</small>}</label>
            </div>
            {canUseRegistrationDetails ? (
              <label>Internal registration recipients<textarea name="internalNotificationEmails" aria-invalid={recipientsProblem ? true : undefined} aria-describedby={recipientsProblem ? "internal-recipients-error" : undefined} onBlur={() => setSettingsTouched((current) => ({ ...current, recipients: true }))} value={settingsDraft.internalNotificationEmails} rows={5} placeholder={"registration@example.test\nfinance@example.test"} onChange={(event) => setSettingsDraft((current) => ({ ...current, internalNotificationEmails: event.target.value }))} /><small>One email per line. Every new public registration creates one internal-notice row per recipient.</small>{recipientsProblem && <small className="field-error" id="internal-recipients-error" role="alert">{recipientsProblem}</small>}</label>
            ) : (
              <div className={styles.recipientList}>
                <h3>Internal registration recipients</h3>
                {messaging.settings.internalNotificationEmails.length > 0
                  ? <ul>{messaging.settings.internalNotificationEmails.map((email) => <li key={email}>{email}</li>)}</ul>
                  : <p>No one gets a notice yet.</p>}
                <p>Changing this list needs permission to view sensitive data and manage registrations.</p>
              </div>
            )}
            <div className="builder-actions">{settingsDirty && <span className="unsaved-dot" role="status">Unsaved changes</span>}<button className="primary-button" type="submit" disabled={saving || !settingsDirty}><Save size={16} aria-hidden="true" /> {saving ? "Saving…" : "Save settings"}</button></div>
          </form>
          <aside className="panel message-boundary-card">
            <span>{messaging.settings.providerConfigured ? <Send size={22} aria-hidden="true" /> : <FlaskConical size={22} aria-hidden="true" />}</span>
            <h2>{messaging.settings.providerConfigured ? "Email provider is configured" : "Real email is locked"}</h2>
            <p>{messaging.settings.providerConfigured ? "Real delivery is on for every event unless a system administrator pauses it. Local template tests remain previews." : "Local preview exercises rendering, outbox idempotency, attempts, and staff review without transmitting attendee data."}</p>
            <ul><li>Provider API: {messaging.settings.providerConfigured ? "configured" : "not configured"}</li><li>Delivery webhook: {messaging.settings.webhookConfigured ? "configured" : "not configured"}</li><li>Registration commits before processing</li><li>Retries preserve the original message snapshot</li></ul>
            {!messaging.settings.providerConfigured ? <EventSetupHelp context="email delivery" id="email-provider-locked" /> : !messaging.settings.webhookConfigured ? <EventSetupHelp context="the email delivery webhook" id="email-webhook-missing" /> : null}
          </aside>
        </div>
        </ViewPanel>
      )}

      {draftOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) void requestDraftClose(); }}>
          <section className="modal-card" ref={draftDialogRef} role="dialog" aria-modal="true" aria-labelledby="draft-title" tabIndex={-1}>
            <div className="modal-head">
              <div><h2 id="draft-title">{draftPrefill?.editId ? "Edit announcement draft" : draftPrefill ? "Send a correction" : "Create an announcement"}</h2></div>
              <button className="icon-button modal-close-button" type="button" onClick={() => void requestDraftClose()} aria-label="Close dialog"><X aria-hidden="true" size={18} /></button>
            </div>
            {draftPrefill?.editId && (
              <p className="quiet-copy">Saving updates this draft only. Nothing is published or sent.</p>
            )}
            {draftPrefill && !draftPrefill.editId && (
              <p className="quiet-copy">This creates a new draft for the same audience — all attendees. Nothing is sent yet: publish the draft, then review and send it like any announcement. The original announcement stays unchanged.</p>
            )}
            {!draftPrefill && (
              <p className="quiet-copy">Saving creates a draft only. Nothing is published to the feed or sent.</p>
            )}
            {siteUpdating && <SubmitRetryNotice message={siteUpdating} busy={saving} onRetry={() => retryRef.current?.()} />}
            {draftError && <div className="inline-notice error" role="alert"><AlertTriangle size={17} aria-hidden="true" /> {draftError} Your edits are still here.</div>}
            <form className="form-stack" onSubmit={createDraft} key={draftPrefill?.editId ? `edit-${draftPrefill.editId}` : draftPrefill ? "correction" : "new"}>
              <label>Title<input id="announcement-title" name="title" minLength={3} maxLength={120} required placeholder="Friday arrival information" value={draftValues.title} onChange={(event) => setDraftField("title", event.target.value)} /></label>
              {draftValues.sections ? (
                <div className="message-body-field" id="announcement-body" tabIndex={-1}>
                  <strong>Message, built from sections</strong>
                  <p className="field-help">Add, edit and reorder sections. The email, its plain-text version and the attendee feed are all made from them.</p>
                  <AnnouncementSectionsEditor
                    eventId={eventId}
                    value={draftValues.sections}
                    onChange={updateDraftSections}
                    onUploadingChange={setDraftUploading}
                    images={libraryImages}
                    onImageUploaded={(file) => setUploadedImages((current) => [file, ...current])}
                    issues={sectionIssues}
                    showIssues={sectionIssuesShown}
                    disabled={saving}
                  />
                  <div className={sectionStyles.modeRow}>
                    <button className="secondary-button" type="button" disabled={saving} onClick={() => void stopSections()}>Switch to plain text</button>
                  </div>
                  {announcementPreview && (
                    <div className={sectionStyles.preview}>
                      <strong>Preview of the email</strong>
                      <p className="field-help">Formatted as delivery renders it, with sample values for any registration details. Never sends email.</p>
                      <iframe
                        className={sectionStyles.previewFrame}
                        title="Announcement email preview"
                        sandbox=""
                        srcDoc={renderEmailHtmlDocument({
                          title: announcementPreview.subject || "Announcement preview",
                          preheader: announcementPreview.preheader,
                          bodyHtml: withPreviewImages(announcementPreview.bodyHtml),
                          ...emailPreviewLayout(emailLayoutSettings, "EVENT_ANNOUNCEMENT", messaging?.settings.replyToEmail ?? null, "recipient@example.org"),
                          eventLook: previewEmailLook(previewEmailLookChoice({
                            templateKey: "EVENT_ANNOUNCEMENT",
                            currentLook: messaging?.currentEmailLook,
                            useCurrentWhenUnstamped: true,
                            clubEmailsUseRegistrationLook: messaging?.clubEmailsUseRegistrationLook,
                          })),
                        })}
                      />
                      <details>
                        <summary className={sectionStyles.previewSummary}>Plain-text version</summary>
                        <pre className={sectionStyles.plainText}>{announcementPreview.text}</pre>
                      </details>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <label>Message<textarea id="announcement-body" name="body" minLength={5} maxLength={2000} required rows={6} placeholder="Share the details attendees need…" value={draftValues.body} onChange={(event) => setDraftField("body", event.target.value)} /></label>
                  <div className={sectionStyles.modeRow}>
                    <button className="secondary-button" type="button" disabled={saving} onClick={startSections}>Build from sections instead</button>
                  </div>
                </>
              )}
              <label>
                Inbox preview line for the email (optional)
                <input id="announcement-preheader" name="preheader" maxLength={PREHEADER_MAX_LENGTH} value={draftValues.preheader ?? ""} onChange={(event) => setDraftField("preheader", event.target.value)} aria-describedby="announcement-preheader-help" />
                <small id="announcement-preheader-help" className="field-help">Shown under the subject in the inbox. Leave it blank to use the template&apos;s line, if it has one. Not shown in the attendee feed.</small>
              </label>
              <label>Priority<select name="priority" value={draftValues.priority} onChange={(event) => setDraftField("priority", event.target.value)}><option value="NORMAL">Normal</option><option value="IMPORTANT">Important</option><option value="URGENT">Urgent</option></select></label>
              <MessageAttachmentsField
                eventId={eventId}
                files={draftAttachments}
                onChange={setDraftAttachments}
                onUploadingChange={setDraftUploading}
                dropLateUploads
                disabled={saving}
                help="Attached to the email when this announcement is sent. They are not shown in the attendee feed."
              />
              <SendCheckPanel
                result={announcementCheck}
                idPrefix="announcement"
                onJump={(finding) => jumpToSendCheckField(finding.anchor)}
                fieldLabels={{ subject: "title", body: "message", preheader: "preview line" }}
              />
              <p className="field-help">Shown on the event page and as a banner on attendees&apos; accounts.</p>
              <div className="form-actions"><button className="secondary-button" type="button" onClick={() => void requestDraftClose()} disabled={saving}>Cancel</button><button className="primary-button" type="submit" disabled={saving || draftUploading}>{saving ? "Saving…" : draftPrefill?.editId ? "Save changes" : "Save draft"}</button></div>
            </form>
          </section>
        </div>
      )}

      <ConfirmDialog
        busy={discarding}
        busyLabel="Discarding…"
        confirmLabel="Discard draft"
        destructive
        error={discardError}
        onCancel={cancelDiscard}
        onConfirm={() => void confirmDiscard()}
        open={Boolean(discardTarget)}
        title="Discard this draft?"
      >
        <p>
          The draft <strong translate="no">{discardTarget?.title}</strong> will be deleted. It was never
          published, and discarding it does not send anything to anyone. The discard is recorded in the audit log.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        busy={broadcasting}
        busyLabel="Sending…"
        confirmDisabled={!broadcastConfirm.canConfirm}
        confirmLabel="Send this announcement"
        error={broadcastReviewError}
        onCancel={cancelBroadcastReview}
        onConfirm={() => void confirmBroadcast()}
        open={Boolean(broadcastReview)}
        title="Review before sending"
      >
        {broadcastReviewLoading ? (
          <p className="quiet-copy">Loading the recipient review…</p>
        ) : broadcastReview?.preview ? (
          <AnnouncementBroadcastReviewFacts
            preview={broadcastReview.preview}
            warningsAcknowledged={broadcastWarningsAcknowledged}
            onWarningsAcknowledgedChange={setBroadcastWarningsAcknowledged}
          />
        ) : null}
        {broadcastConfirm.reason && <p className="quiet-copy">{broadcastConfirm.reason}</p>}
      </ConfirmDialog>
    </section>
  );
}
