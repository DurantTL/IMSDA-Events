import type { Metadata } from "next";
import { staffPageTitles, withCurrentEvent } from "@/components/staff-navigation";
import { AccessRestricted } from "@/components/access-restricted";
import { MoneyAcrossEventsView } from "@/components/money-across-events";
import { resolveEventContext } from "@/modules/events/selection";
import { parseDateRange } from "@/modules/payments/money-across-events-domain";
import { loadMoneyAcrossEvents, loadSquareReadState } from "@/modules/payments/money-across-events-repository";

export const metadata: Metadata = { title: staffPageTitles.moneyAcrossEvents };

type Search = { event?: string; chosen?: string | string[]; picked?: string; all?: string; from?: string; to?: string };

export default async function MoneyAcrossEventsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { event: requested, chosen, picked, all, from, to } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_FINANCE")) {
    return <AccessRestricted title="Finance is restricted" detail="Only event administrators and finance managers can open money across events." whoToAsk="your event administrator" />;
  }
  // A first visit shows this event; "all" is every event; a submitted form shows exactly what was ticked, even nothing.
  const ids = all === "1" ? null : chosen !== undefined ? [chosen].flat() : picked ? [] : [event.id];
  const range = parseDateRange(from, to);
  const { choices, data } = await loadMoneyAcrossEvents(user, ids, range);
  const allSelected = all === "1";
  const squareState = await loadSquareReadState();
  return <MoneyAcrossEventsView allSelected={allSelected} backHref={withCurrentEvent("/finance/money-report", event.id)} eventId={event.id} choices={choices} data={data} squareState={squareState} />;
}
