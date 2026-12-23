import type { Metadata } from "next";
import { staffPageTitles, withCurrentEvent } from "@/components/staff-navigation";
import { AccessRestricted } from "@/components/access-restricted";
import { MoneyAcrossEventsView } from "@/components/money-across-events";
import { resolveEventContext } from "@/modules/events/selection";
import { parseDateRange } from "@/modules/payments/money-across-events-domain";
import { loadMoneyAcrossEvents } from "@/modules/payments/money-across-events-repository";

export const metadata: Metadata = { title: staffPageTitles.moneyAcrossEvents };

type Search = { event?: string; chosen?: string | string[]; from?: string; to?: string };

export default async function MoneyAcrossEventsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { event: requested, chosen, from, to } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_FINANCE") && !permissions.includes("VIEW_REPORTS")) {
    return <AccessRestricted title="Finance is restricted" detail="Only event administrators, finance managers and people who can view reports can open money reports." whoToAsk="your event administrator" />;
  }
  const ids = chosen === undefined ? null : [chosen].flat();
  const range = parseDateRange(from, to);
  const { choices, data } = await loadMoneyAcrossEvents(user, ids, range);
  return <MoneyAcrossEventsView backHref={withCurrentEvent("/finance/money-report", event.id)} eventId={event.id} choices={choices} data={data} />;
}
