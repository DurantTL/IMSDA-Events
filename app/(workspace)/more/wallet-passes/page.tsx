import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import { WALLET_MODULE_KEY } from "@/modules/wallet/domain";
import { readyWalletProviders } from "@/modules/wallet/settings";

export const metadata: Metadata = { title: staffPageTitles.walletPasses };
export const dynamic = "force-dynamic";

/** Whether this event offers the optional wallet buttons (#267). Nothing is edited here. */
export default async function WalletPassesPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <PageHeader title={staffPageTitles.walletPasses} />
        <AccessRestricted title="Wallet passes are restricted" detail="Event administrators look after the event's optional tools." whoToAsk="your event administrator" />
      </>
    );
  }
  const enabled = await isModuleEnabled(event.id, WALLET_MODULE_KEY);
  const ready = await readyWalletProviders();
  return (
    <>
      <PageHeader description="An optional button beside each ticket. Email, printing and name lookup at check-in work without it." title={staffPageTitles.walletPasses} />
      <section className="page-stack">
        <div className="panel page-stack">
          <p>This event: <strong>{enabled ? "On" : "Off"}</strong></p>
          <p>Apple Wallet: <strong>{ready.includes("APPLE") ? "Ready" : "Not set up"}</strong></p>
          <p>Google Wallet: <strong>{ready.includes("GOOGLE") ? "Ready" : "Not set up"}</strong></p>
          {!enabled && <p>A system administrator turns it on under <Link className="text-button" href={`/more/features?event=${encodeURIComponent(event.slug)}`}>Event features</Link>.</p>}
          {user.globalRole === "SYSTEM_ADMIN" && <p><Link className="text-button" href="/admin/settings?tab=alerts">Add or change the wallet accounts</Link></p>}
        </div>
      </section>
    </>
  );
}
