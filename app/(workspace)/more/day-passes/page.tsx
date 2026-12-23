import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { ColumnHeader } from "@/components/column-header";
import { DayPassOrderActions, DayPassSettingsForm, DayPassTypeEditor, DayPassTypeToggle } from "@/components/day-passes-staff";
import styles from "@/components/day-passes-staff.module.css";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote } from "@/components/list-sort";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { dateTimeInZone } from "@/lib/format-date-time";
import { serverSort } from "@/lib/list-sort";
import { parsePageParam } from "@/lib/pagination";
import { DAY_PASS_ORDERS_SORT_COLUMNS, sortLine } from "@/lib/staff-sort-columns";
import { dayPassStatusTone, dayPassStatusWords, formatDayPassDate, formatDayPassMoney } from "@/modules/day-passes/domain";
import { getDayPassDashboard } from "@/modules/day-passes/repository";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.dayPasses };
export const dynamic = "force-dynamic";

/** Day passes (#1706): define the passes, set the hold time and order limit, and record payments. Finance access only. */
export default async function DayPassesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const requested = typeof query.event === "string" ? query.event : undefined;
  const { event, permissions } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_FINANCE")) {
    return (
      <>
        <PageHeader title={staffPageTitles.dayPasses} />
        <AccessRestricted title="Day passes are restricted" detail="Setting up passes and recording their payments needs finance access." whoToAsk="your event administrator" />
      </>
    );
  }
  const sorting = serverSort("/more/day-passes", query, DAY_PASS_ORDERS_SORT_COLUMNS, { key: "date", dir: "desc" });
  const dashboard = await getDayPassDashboard(event.id, { page: parsePageParam(typeof query.page === "string" ? query.page : undefined), sort: { key: sorting.order.key ?? "date", dir: sorting.order.dir } });
  if (!dashboard.enabled) {
    return (
      <>
        <PageHeader description="Passes for single days, sold without naming each person." title={staffPageTitles.dayPasses} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p>Day passes are <strong>off</strong> for this event.</p>
            <p>A system administrator turns them on under <Link className="text-button" href={`/more/features?event=${encodeURIComponent(event.id)}`}>Event features</Link>. Nothing changes for the event until then.</p>
          </div>
        </section>
      </>
    );
  }
  const slice = dashboard.orders;
  const pageHref = (page: number) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (typeof value === "string" && name !== "page") params.set(name, value);
    if (page > 1) params.set("page", String(page));
    const text = params.toString();
    return `/more/day-passes${text ? `?${text}` : ""}`;
  };
  const onSale = dashboard.holdMinutes !== null && dashboard.maxUnpaidPerEmail !== null && dashboard.types.some((type) => type.isActive);
  const when = (value: string) => dateTimeInZone(value, event.timezone);
  return (
    <>
      <PageHeader description="Passes for single days, sold without naming each person. Payments are recorded here after they are taken." title={staffPageTitles.dayPasses} />
      <section className="page-stack">
        <div className="panel page-stack">
          <h2>Hold time and order limit</h2>
          <DayPassSettingsForm eventId={event.id} holdMinutes={dashboard.holdMinutes} maxUnpaidPerEmail={dashboard.maxUnpaidPerEmail} />
          <p className={styles.note}>
            {onSale ? <>Passes are on sale on the <Link className="text-button" href={`/events/${encodeURIComponent(event.slug)}/day-passes`}>public day passes page</Link>.</> : "Nothing is on sale yet. Set both numbers above and add at least one pass."}
          </p>
        </div>

        <div className="panel page-stack">
          <h2>Passes</h2>
          <div><DayPassTypeEditor eventId={event.id} /></div>
          {dashboard.types.length === 0 ? <p className={styles.note}>No passes yet. Add one with its day, price and quantity.</p> : (
            <ul className={styles.cards}>
              {dashboard.types.map((type) => (
                <li className={styles.card} key={type.id}>
                  <div className={styles.cardHead}>
                    <strong>{type.name}</strong>
                    <span className={`status-chip ${type.isActive ? "green" : "neutral"}`}>{type.isActive ? "On sale" : "Switched off"}</span>
                  </div>
                  <p className={styles.facts}>
                    <span>Valid {formatDayPassDate(type.validOn)}</span>
                    <span>{formatDayPassMoney(type.priceCents)} each, limit {type.quantityLimit}, up to {type.unpaidHoldLimit} held unpaid</span>
                    <span>{type.paid} paid, {type.heldUnpaid} held unpaid, {type.remaining} left</span>
                  </p>
                  <div className={styles.actions}>
                    <DayPassTypeEditor eventId={event.id} type={type} />
                    <DayPassTypeToggle eventId={event.id} type={type} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="panel page-stack">
          <h2>Orders</h2>
          {slice.total === 0 ? <p className={styles.note}>No orders yet.</p> : (
            <>
              {sorting.order.key && <SortOrderNote>{sortLine(sorting.order)}</SortOrderNote>}
              <div className="report-table-wrap">
                <table className="report-table table-cards table-cards-xwide" role="table">
                  <caption className="sr-only">Day pass orders</caption>
                  <thead role="rowgroup">
                    <tr role="row">
                      <ColumnHeader column="code" label="Order code" sorting={sorting} />
                      <ColumnHeader column="purchaser" label="Buyer" sorting={sorting} />
                      <ColumnHeader column="date" label="Placed" sorting={sorting} />
                      <th role="columnheader" scope="col">Passes</th>
                      <ColumnHeader column="total" label="Total" sorting={sorting} />
                      <ColumnHeader column="status" label="Status" sorting={sorting} />
                      <th role="columnheader" scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {slice.items.map((order) => (
                      <tr role="row" key={order.id}>
                        <th role="rowheader" scope="row">{order.confirmationCode}</th>
                        <td {...cardCell("Buyer")}>{order.buyerName ? <span translate="no">{order.buyerName}<br />{order.buyerEmail}</span> : <span className={styles.note}>Details cleared</span>}</td>
                        <td {...cardCell("Placed")}>{when(order.createdAt)}{order.status === "PENDING" && <small className={styles.note}><br />Hold {order.displayStatus === "HOLD_EXPIRED" ? "ended" : "ends"} {when(order.holdExpiresAt)}</small>}</td>
                        <td {...cardCell("Passes")}><ul className={styles.lines}>{order.lines.map((line) => <li key={line.id}>{line.quantity} × {line.name}, {formatDayPassDate(line.validOn)}</li>)}</ul></td>
                        <td {...cardCell("Total")}>{formatDayPassMoney(order.totalCents)}{order.paymentLine && <small className={styles.note}><br />{order.paymentLine}</small>}</td>
                        <td {...cardCell("Status")}><span className={`status-chip ${dayPassStatusTone[order.displayStatus]}`}>{dayPassStatusWords[order.displayStatus]}</span>{order.cancelReason && <small className={styles.note}><br />{order.cancelReason}</small>}</td>
                        <td {...cardCell("Actions")}><DayPassOrderActions buyerCleared={order.buyerCleared} canClearBuyer={order.canClearBuyer} code={order.confirmationCode} eventId={event.id} orderId={order.id} status={order.status} totalCents={order.totalCents} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListPager hrefFor={pageHref} label="Day pass order pages" noun="orders" nounOne="order" slice={slice} />
            </>
          )}
        </div>
      </section>
    </>
  );
}
