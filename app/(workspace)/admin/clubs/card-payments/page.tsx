import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ClubAutopayReview } from "@/components/club-autopay-review";
import { StaffClubCardPayments } from "@/components/club-card-payments";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { listUnansweredAutoCharges } from "@/modules/club-payments/autopay-review";
import { listConnectionsForStaff } from "@/modules/club-payments/repository";

export const metadata: Metadata = { title: "Club card payments", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Club card payment connections (#2093): which churches' payment accounts clubs have connected, with the business name and
 * status, and the conference's approve, pause and disconnect. Only a system administrator or an active Clubs
 * Administrator; anyone else is sent to "no access" and a signed-out visitor to sign in. It shows no totals and never a
 * credential.
 */
export default async function ClubCardPaymentsAdminPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const { active, disconnected } = await listConnectionsForStaff();
  const unanswered = await listUnansweredAutoCharges();
  return (
    <>
      <AdminPageHeader path="/admin/clubs/card-payments" />
      <section className="page-stack">
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Club administration" title="Club card payments" />
          <p className="field-help">
            A club&apos;s director connects the local church&apos;s own Square, Stripe or PayPal account. Approve a connection once the church
            treasurer has signed off. Pausing or disconnecting stops that club&apos;s card payments at once. You see only the
            business name and status here, never totals or credentials (an automatic charge that got no answer is listed with its amount). The conference takes no cut.
          </p>
          <StaffClubCardPayments active={active} disconnected={disconnected} />
          <ClubAutopayReview charges={unanswered} />
        </div>
      </section>
    </>
  );
}
