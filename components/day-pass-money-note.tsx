import { withCurrentEvent } from "@/components/staff-navigation";
import { formatDayPassMoney } from "@/modules/day-passes/domain";
import { getDayPassMoneySummary } from "@/modules/day-passes/repository";
import styles from "./day-pass-money-note.module.css";

/**
 * Day pass money (#1706), shown on the event money report and the closeout as its own line. Day passes are separate
 * orders, never part of a registration balance, so these amounts are not in the totals above. Nothing renders unless the
 * event has day pass orders.
 */
export async function DayPassMoneyNote({ eventId }: { eventId: string }) {
  const summary = await getDayPassMoneySummary(eventId);
  if (!summary) return null;
  return (
    <section aria-labelledby="day_pass_money_title" className={styles.panel} data-testid="day-pass-money">
      <h2 className={styles.heading} id="day_pass_money_title">Day passes (not in these totals)</h2>
      <p className={styles.text}>
        Paid day pass orders: <strong>{formatDayPassMoney(summary.paidCents)}</strong> across {summary.paidOrders} {summary.paidOrders === 1 ? "order" : "orders"}.
        These are recorded by staff and are kept apart from registration payments and balances, and the money report&apos;s CSV download does not include them.
      </p>
      {summary.unpaidHeldOrders > 0 && (
        <p className={styles.warning} role="status">
          {summary.unpaidHeldOrders} unpaid day pass {summary.unpaidHeldOrders === 1 ? "order" : "orders"} ({formatDayPassMoney(summary.unpaidHeldCents)}) {summary.unpaidHeldOrders === 1 ? "is" : "are"} still holding passes. Record the payment or cancel {summary.unpaidHeldOrders === 1 ? "it" : "them"} on the Day passes page before closing the event.
        </p>
      )}
      <a className={`secondary-button ${styles.link}`} href={withCurrentEvent("/more/day-passes", eventId)}>Open day passes</a>
    </section>
  );
}
