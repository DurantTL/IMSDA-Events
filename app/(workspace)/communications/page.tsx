import type { Metadata } from "next";
import { CommunicationsWorkspace } from "@/components/communications-workspace";
import { getPrisma } from "@/lib/prisma";
import { loadEmailLayoutSettings } from "@/modules/communications/email-layout-settings";
import { DELIVERY_PAGE_SIZE, parseDeliveryQuery } from "@/modules/communications/delivery-log-model";
import { getMessagingWorkspace } from "@/modules/communications/messaging-repository";
import { listEventAnnouncementOptOuts } from "@/modules/communications/email-preferences-repository";
import { listAnnouncements } from "@/modules/communications/repository";
import type { CommunicationsView, MessagingWorkspaceData } from "@/modules/communications/types";
import { StaffContextualHelp } from "@/components/contextual-help-slot";
import { AccessRestricted } from "@/components/access-restricted";
import { PageHeader } from "@/components/page-header";
import { resolveEventContext } from "@/modules/events/selection";
import { staffPageTitles } from "@/components/staff-navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { loadBranding } from "@/modules/system-admin/branding";

export const metadata: Metadata = { title: staffPageTitles.emails };

/** What the page shows for a viewer who cannot manage messaging: the product name from Platform settings is the sender. */
const emptyMessaging = (productName: string): MessagingWorkspaceData => ({
  settings: {
    deliveryMode: "LOCAL_CAPTURE",
    deliveryReason: "NOT_CONFIGURED",
    senderName: productName,
    senderEmail: "",
    centralSenderName: productName,
    centralReplyToEmail: "",
    replyToEmail: "",
    internalNotificationEmails: [],
    providerConfigured: false,
    webhookConfigured: false,
  },
  templates: [],
  messages: [],
  messageLog: { total: 0, page: 1, pageSize: DELIVERY_PAGE_SIZE, status: "ALL" },
  inlineImages: [],
  counts: {
    PENDING: 0,
    PROCESSING: 0,
    CAPTURED: 0,
    SENT: 0,
    FAILED: 0,
    SUPPRESSED: 0,
    CANCELLED: 0,
  },
  reminderPreview: {
    fingerprint: "",
    generatedAt: new Date(0).toISOString(),
    includedCount: 0,
    skippedCount: 0,
    totalBalanceCents: 0,
    deliveryMode: "LOCAL_CAPTURE",
    templateEnabled: true,
    templateVersionNumber: null,
    recipients: [],
    skipReasons: [
      { code: "INACTIVE_REGISTRATION", label: "Not submitted or confirmed", count: 0 },
      { code: "NO_BALANCE_DUE", label: "No balance is due", count: 0 },
      { code: "INVALID_CONTACT_EMAIL", label: "Missing or invalid contact email", count: 0 },
    ],
  },
  shirtSizePreview: {
    fingerprint: "",
    generatedAt: new Date(0).toISOString(),
    eventSupportsShirtSizes: false,
    includedCount: 0,
    skippedCount: 0,
    missingAttendeeCount: 0,
    deliveryMode: "LOCAL_CAPTURE",
    templateEnabled: true,
    templateVersionNumber: null,
    recipients: [],
    skipReasons: [
      { code: "INACTIVE_REGISTRATION", label: "Not submitted or confirmed", count: 0 },
      { code: "ALL_SIZES_RECORDED", label: "Every attendee already has a shirt size", count: 0 },
      { code: "NO_ATTENDEES", label: "No attendees on the registration", count: 0 },
      { code: "INVALID_CONTACT_EMAIL", label: "Missing or invalid contact email", count: 0 },
    ],
  },
});

const communicationViews = new Set<CommunicationsView>([
  "announcements",
  "reminders",
  "shirt-sizes",
  "templates",
  "deliveries",
  "settings",
]);

export default async function CommunicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; new?: string; view?: string; status?: string; page?: string }>;
}) {
  const { event: requested, new: openNew, view: requestedView, status, page } = await searchParams;
  const { event, permissions } = await resolveEventContext(requested);
  // Event data needs the event view permission; kitchen staff (#1029) hold only the kitchen counts permission.
  if (!permissions.includes("VIEW_EVENT")) {
    // The page draws its own title (#1772), so the restricted state keeps the page's one h1 too.
    return (
      <>
        <PageHeader title={staffPageTitles.emails} />
        <AccessRestricted title="Emails are restricted" detail="Your event role does not include this page." whoToAsk="your event administrator" />
      </>
    );
  }
  const canManage = permissions.includes("MANAGE_COMMUNICATIONS");
  const { productName } = await loadBranding();
  const [announcements, messaging, optOuts] = await Promise.all([
    listAnnouncements(event.id),
    canManage ? getMessagingWorkspace(event.id, parseDeliveryQuery({ status, page })) : Promise.resolve(emptyMessaging(productName)),
    canManage ? listEventAnnouncementOptOuts(event.id) : Promise.resolve([]),
  ]);
  const initialView = canManage && communicationViews.has(requestedView as CommunicationsView)
    ? requestedView as CommunicationsView
    : "announcements";
  return (
    <>
      <AdminPageHeader path="/communications" eventId={event.id} />
    <CommunicationsWorkspace
      help={<StaffContextualHelp guideId="resolve-email-problem" event={requested} />}
      key={event.id}
      eventId={event.id}
      eventName={event.name}
      isChurchBilled={event.billingMode === "DEFERRED_ORGANIZATION_INVOICE"}
      initialAnnouncements={announcements}
      initialMessaging={messaging}
      canManage={canManage}
      canUseRegistrationDetails={permissions.includes("VIEW_SENSITIVE_DATA") && permissions.includes("MANAGE_REGISTRATION")}
      canMarkEssential={canManage || permissions.includes("CONFIGURE_EVENT")}
      announcementOptOuts={optOuts}
      initialView={initialView}
      openNew={openNew === "1"}
      emailLayoutSettings={await loadEmailLayoutSettings(getPrisma())}
    />
    </>
  );
}
