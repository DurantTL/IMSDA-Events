import type { Metadata } from "next";
import { AccessRestricted } from "@/components/access-restricted";
import { FinanceWorkspace } from "@/components/finance-workspace";
import { resolveEventContext } from "@/modules/events/selection";
import { countOpenChurchSponsorFlags } from "@/modules/promo-codes/church-sponsor-lodging";
import { listRegistrations } from "@/modules/registrations/repository";
import { StaffApprovalsFinance } from "@/components/staff-approvals-finance";
import { listStaffApprovalsForFinance } from "@/modules/staff-invitations/finance-approvals";
import { staffPageTitles } from "@/components/staff-navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { LivePageRefresh } from "@/components/live-page-refresh";
import { SplitPayments } from "@/components/split-payments";
import { formatPersonName } from "@/lib/person-name";
import { activeFinancialStatuses, attendeeBalanceCents } from "@/modules/registrations/finance-view";
import { listSplitPayments } from "@/modules/payments/split-payment-repository";
import { getSplitPaymentsSwitch } from "@/modules/payments/split-payment-switch";

export const metadata: Metadata = { title: staffPageTitles.payments };

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ event?: string; filter?: string; registration?: string }> }) {
  const { event: requested, filter, registration } = await searchParams;
  const { event, permissions } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_FINANCE")) {
    return <AccessRestricted title="Finance is restricted" detail="Only event administrators and finance managers can view payment, refund, and balance details." whoToAsk="your event administrator" />;
  }
  const [registrations, openChurchFlags, staffApprovals, splitSwitch, splitPayments] = await Promise.all([listRegistrations(event.id), countOpenChurchSponsorFlags(event.id), listStaffApprovalsForFinance(event.id), getSplitPaymentsSwitch(), listSplitPayments(event.id)]);
  return (
    <>
      <AdminPageHeader path="/finance" eventId={event.id} />
      <LivePageRefresh />
    {openChurchFlags > 0 ? (
      <p role="note" className="form-error" data-testid="church-sponsor-flag-notice">
        {openChurchFlags} church-sponsored lodging {openChurchFlags === 1 ? "change was" : "changes were"} made after the church&apos;s invoice was finalized and need the finance office. <a href={`/finance/church-owed?event=${encodeURIComponent(event.id)}`}>Review them under Owed by churches</a>.
      </p>
    ) : null}
    <FinanceWorkspace
      key={event.id}
      eventId={event.id}
      initialRegistrations={registrations}
      canManage={permissions.includes("MANAGE_FINANCE")}
      initialFilter={filter}
      initialRegistrationId={registration}
    />
    {splitSwitch.enabled || splitPayments.length > 0 ? (
      <SplitPayments
        key={`split-${event.id}`}
        eventId={event.id}
        enabled={splitSwitch.enabled}
        initialSplits={splitPayments}
        candidates={registrations
          .filter((row) => activeFinancialStatuses.has(row.status) && attendeeBalanceCents(row) > 0)
          .map((row) => ({ registrationId: row.id, confirmationCode: row.confirmationCode, name: formatPersonName(row.accountHolder), balanceCents: row.balanceCents }))}
      />
    ) : null}
    <StaffApprovalsFinance eventId={event.id} rows={staffApprovals.rows} totals={staffApprovals.totals} />
    </>
  );
}
