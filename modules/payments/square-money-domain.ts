/**
 * What Square kept and what reached the bank for each card payment and refund (#2340). Pure rules. Nothing Square has
 * not reported is ever shown as zero, and these figures change no total or balance.
 */

/** Where our row looks in Square's payout lines. */
export type SquareKey = { kind: "payment" | "refund"; id: string };

/** One stored payout line, with the state of the payout it is in. */
export type SquareLine = {
  type: string;
  grossCents: number;
  feeCents: number;
  netCents: number;
  providerPaymentId: string | null;
  providerRefundId: string | null;
  payoutStatus: string;
  arrivalDate: string | null;
};

export type SquareStatus =
  | "Deposited"
  | "On the way to the bank"
  | "Partly deposited"
  | "Deposit failed"
  | "Not reported by Square yet"
  | "Card payment not matched to Square"
  | "Same Square payment as another row";

export type SquareFigure = {
  status: SquareStatus;
  /** Null until Square has reported this money in a payout that did not fail. */
  feeCents: number | null;
  depositedCents: number | null;
  onTheWayCents: number | null;
  depositDate: string | null;
  /** Square's amount for the payment or refund differs from ours. */
  amountDiffers: boolean;
};

/** Square's identifiers are long and unbroken; a short typed receipt number or a name is not one. */
const squareShaped = /^[A-Za-z0-9_-]{22,192}$/;

const empty = (status: SquareStatus): SquareFigure => ({ status, feeCents: null, depositedCents: null, onTheWayCents: null, depositDate: null, amountDiffers: false });

function figureFor(cents: number, lines: readonly SquareLine[]): SquareFigure {
  const good = lines.filter((line) => line.payoutStatus !== "FAILED");
  if (good.length === 0) return empty("Deposit failed");
  const sum = (rows: readonly SquareLine[], pick: (line: SquareLine) => number) => rows.reduce((total, line) => total + pick(line), 0);
  const paid = good.filter((line) => line.payoutStatus === "PAID");
  const onTheWay = good.filter((line) => line.payoutStatus !== "PAID");
  // The sale or refund itself, not the disputes and adjustments that can follow it.
  const original = good.filter((line) => line.type === "CHARGE" || line.type === "REFUND");
  return {
    status: onTheWay.length === 0 ? "Deposited" : paid.length === 0 ? "On the way to the bank" : "Partly deposited",
    feeCents: sum(good, (line) => line.feeCents),
    depositedCents: sum(paid, (line) => line.netCents),
    onTheWayCents: sum(onTheWay, (line) => line.netCents),
    depositDate: paid.map((line) => line.arrivalDate).filter((date): date is string => Boolean(date)).sort().at(-1) ?? null,
    amountDiffers: original.length > 0 && sum(original, (line) => line.grossCents) !== cents,
  };
}

/**
 * The Square figure for each row, in order. `card` is false for cash and checks, which get none. A payment or refund
 * is counted on one row only, so typing the same Square reference twice never counts its fee or deposit twice.
 */
export function squareFigures(
  rows: ReadonlyArray<{ cents: number; card: boolean; key: SquareKey | null }>,
  lines: readonly SquareLine[],
): Array<SquareFigure | null> {
  const byPayment = new Map<string, SquareLine[]>();
  const byRefund = new Map<string, SquareLine[]>();
  for (const line of lines) {
    const [map, id] = line.providerRefundId ? [byRefund, line.providerRefundId] : [byPayment, line.providerPaymentId];
    if (!id) continue;
    map.set(id, [...(map.get(id) ?? []), line]);
  }
  const used = new Set<string>();
  return rows.map(({ cents, card, key }) => {
    if (!card) return null;
    if (!key) return empty("Card payment not matched to Square");
    const found = (key.kind === "refund" ? byRefund : byPayment).get(key.id);
    if (!found) return empty(squareShaped.test(key.id) ? "Not reported by Square yet" : "Card payment not matched to Square");
    const claim = `${key.kind}:${key.id}`;
    if (used.has(claim)) return empty("Same Square payment as another row");
    used.add(claim);
    return figureFor(cents, found);
  });
}

export type SquareTotals = {
  /** Our amount for the card rows Square has reported. */
  reportedCents: number;
  reportedRows: number;
  feeCents: number;
  depositedCents: number;
  onTheWayCents: number;
  notReportedCents: number;
  notReportedRows: number;
  notMatchedCents: number;
  notMatchedRows: number;
  failedCents: number;
  failedRows: number;
  amountDiffersRows: number;
};

export function totalSquare(rows: ReadonlyArray<{ cents: number; square: SquareFigure | null }>): SquareTotals {
  const totals: SquareTotals = {
    reportedCents: 0, reportedRows: 0, feeCents: 0, depositedCents: 0, onTheWayCents: 0,
    notReportedCents: 0, notReportedRows: 0, notMatchedCents: 0, notMatchedRows: 0,
    failedCents: 0, failedRows: 0, amountDiffersRows: 0,
  };
  for (const { cents, square } of rows) {
    if (!square) continue;
    if (square.feeCents !== null) {
      totals.reportedCents += cents;
      totals.reportedRows += 1;
      totals.feeCents += square.feeCents;
      totals.depositedCents += square.depositedCents ?? 0;
      totals.onTheWayCents += square.onTheWayCents ?? 0;
      if (square.amountDiffers) totals.amountDiffersRows += 1;
    } else if (square.status === "Not reported by Square yet") {
      totals.notReportedCents += cents;
      totals.notReportedRows += 1;
    } else if (square.status === "Deposit failed") {
      totals.failedCents += cents;
      totals.failedRows += 1;
    } else {
      // Counted elsewhere when it is the same payment twice; either way it has no figures of its own.
      totals.notMatchedCents += cents;
      totals.notMatchedRows += 1;
    }
  }
  return totals;
}

/** A total to show: a number once Square has reported something, words when it has not, blank with no card money. */
export function squareAmount(totals: SquareTotals, cents: number): number | "Not reported yet" | null {
  if (totals.reportedRows > 0) return cents;
  return totals.notReportedRows + totals.failedRows > 0 ? "Not reported yet" : null;
}
