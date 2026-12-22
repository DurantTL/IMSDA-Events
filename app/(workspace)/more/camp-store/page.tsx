import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { CampStoreWorkspace } from "@/components/camp-store-workspace";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { CAMP_STORE_MODULE_KEY } from "@/modules/camp-store/domain";
import { listItems, listMerchandiseChoices } from "@/modules/camp-store/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.campStore };
export const dynamic = "force-dynamic";

/**
 * Camp store items and stock (#94 slice 1). CONFIGURE_EVENT, the permission merchandise uses, checked here and by every API
 * route. No sales, tender or money are recorded anywhere in this slice.
 */
export default async function CampStorePage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <PageHeader title={staffPageTitles.campStore} />
        <AccessRestricted title="The camp store is restricted" detail="Changing store items or stock needs configuration access." whoToAsk="your event administrator" />
      </>
    );
  }
  if (!(await isModuleEnabled(event.id, CAMP_STORE_MODULE_KEY))) {
    return (
      <>
        <PageHeader title={staffPageTitles.campStore} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The camp store is off for this event. Anything already recorded is kept.</p>
            {user.globalRole === "SYSTEM_ADMIN"
              ? <Link className="secondary-button" href={`/more?event=${encodeURIComponent(event.id)}`}>Set up: turn on Camp store</Link>
              : <p>Ask a system administrator to turn it on.</p>}
          </div>
        </section>
      </>
    );
  }
  const [items, choices] = await Promise.all([listItems(event.id), listMerchandiseChoices(event.id)]);
  return (
    <>
      <PageHeader description="What the store sells and how much of it is on hand. Sales and money are not recorded here." title={staffPageTitles.campStore} />
      <CampStoreWorkspace eventId={event.id} initial={{ items, choices }} />
    </>
  );
}
