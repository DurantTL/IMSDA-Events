import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { EmailDeliverySection } from "@/components/email-delivery-section";
import { EmailHealthSection } from "@/components/email-health-section";
import { MessageFileStorageSection } from "@/components/message-file-storage-section";
import { getMessageFileStorageUsage } from "@/modules/communications/message-file-usage";
import { NotificationsWorkspace } from "@/components/notifications-workspace";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PageHeader } from "@/components/page-header";
import { getCurrentSession } from "@/modules/access/current-session";
import { listEventEmailStates } from "@/modules/communications/event-email-pause";
import { isEmailEnvironmentConfigured, isPlatformEmailConfigured } from "@/modules/communications/effective-delivery";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import { getEmailAvailability, getSesRegion } from "@/integrations/email/provider";
import { listEventStaffListSummaries } from "@/modules/notifications/event-lists";
import { listNotificationSwitches } from "@/modules/notifications/settings";
import { getAdminAttentionSummary } from "@/modules/system-admin/attention-repository";
import { buildEmailHealth } from "@/modules/system-admin/email-health";
import { listFailedEmails } from "@/modules/communications/failed-email-repository";
import { logError } from "@/lib/logger";
import { listActiveSuppressions } from "@/modules/communications/email-suppression";
import { sesSuppressionListUrl } from "@/modules/communications/suppression-labels";
import { getPlatformSettings } from "@/modules/system-admin/platform-settings";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";

export const metadata: Metadata = { title: "Email" };

/**
 * System management > Email (#1043): the one place for email. Delivery & sender (the central sender and the paused
 * events), Staff alerts (#1016, unchanged) and Email health (what the #1032 bell computes). System administrators only.
 */
export default async function EmailPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");

  const [switches, settings, eventLists, emailEvents, attention, suppressions, fileUsage, failedEmails] = await Promise.all([
    listNotificationSwitches(),
    getPlatformSettings(),
    listEventStaffListSummaries(),
    listEventEmailStates(),
    getAdminAttentionSummary(),
    listActiveSuppressions(),
    getMessageFileStorageUsage(),
    listFailedEmails().catch((error) => {
      logError("Email page could not list failed email", error);
      return null;
    }),
  ]);
  const availability = getEmailAvailability();
  const health = buildEmailHealth(attention, {
    configured: availability.deliveryConfigured,
    webhookConfigured: availability.webhookConfigured,
    accountEmailConfigured: isAccountEmailConfigured(),
    centralSenderSet: Boolean(settings.defaultSenderEmail),
  }, suppressions, sesSuppressionListUrl(getSesRegion()));

  return (
    <section className="page-stack notifications-page">
      <AdminSectionHeaderFor path="/admin/email" section="system" />
      <PageHeader
        description="Who email comes from, which events are paused, the automatic staff alerts, and whether email is getting through."
        secondary={<Link className="secondary-button" href="/communications">Open the delivery log</Link>}
        title="Email"
      />
      <EmailDeliverySection
        events={emailEvents}
        platformConfigured={isPlatformEmailConfigured(settings.defaultSenderEmail)}
        senderMissing={isEmailEnvironmentConfigured() && !settings.defaultSenderEmail}
        sender={{
          name: settings.defaultSenderName,
          email: settings.defaultSenderEmail ?? "",
          replyTo: settings.defaultReplyToEmail ?? "",
        }}
      />
      <NotificationsWorkspace
        addresses={{
          supportContact: settings.supportContact,
          securityAlertEmail: settings.securityAlertEmail,
          newClubApplicationEmail: settings.newClubApplicationEmail,
          conferenceOrdersEmail: settings.conferenceOrdersEmail,
        }}
        embedded
        events={eventLists}
        switches={switches}
      />
      <EmailHealthSection failedEmails={failedEmails} health={health} />
      <MessageFileStorageSection usage={fileUsage} />
    </section>
  );
}
