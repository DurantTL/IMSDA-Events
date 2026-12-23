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
  /** Square refunded some of this payment and no refund row here matches it. */
  refundNotHere: boolean;
};

/** Square's identifiers are long and unbroken; a short typed receipt number or a name is not one. */
const squareShaped = /^[A-Za-z0-9_-]{22,192}$/;

/** Fees Square can report on their own line, with the amount in the net rather than in the fee. */
const separateFeeTypes = new Set(["FEE", "PROCESSING_FEE", "TAX_ON_FEE", "FREE_PROCESSING", "THIRD_PARTY_FEE", "THIRD_PARTY_FEE_REFUND"]);

export type SquareReadState = { configured: boolean; lastReadAt: string | null; problem: string | null; pendingPayouts: number };

const empty = (status: SquareStatus): SquareFigure => ({ status, feeCents: null, depositedCents: null, onTheWayCents: null, depositDate: null, amountDiffers: false, refundNotHere: false });

function figureFor(cents: number, kind: SquareKey["kind"], lines: readonly SquareLine[]): SquareFigure {
  const saleType = kind === "refund" ? "REFUND" : "CHARGE";
  const good = lines.filter((line) => line.payoutStatus !== "FAILED");
  // The sale or refund itself. Without it, a dispute or fee line alone would read as a payment with no fee.
  const original = good.filter((line) => line.type === saleType);
  if (original.length === 0) return empty(lines.some((line) => line.type === saleType) ? "Deposit failed" : "Not reported by Square yet");
  const sum = (rows: readonly SquareLine[], pick: (line: SquareLine) => number) => rows.reduce((total, line) => total + pick(line), 0);
  const paid = good.filter((line) => line.payoutStatus === "PAID");
  const onTheWay = good.filter((line) => line.payoutStatus !== "PAID");
  return {
    status: onTheWay.length === 0 ? "Deposited" : paid.length === 0 ? "On the way to the bank" : "Partly deposited",
    feeCents: sum(good, (line) => line.feeCents - (separateFeeTypes.has(line.type) && line.feeCents === 0 ? line.netCents : 0)),
    depositedCents: sum(paid, (line) => line.netCents),
    onTheWayCents: sum(onTheWay, (line) => line.netCents),
    depositDate: paid.map((line) => line.arrivalDate).filter((date): date is string => Boolean(date)).sort().at(-1) ?? null,
    amountDiffers: sum(original, (line) => line.grossCents) !== cents,
    refundNotHere: false,
  };
}

/**
 * The Square figure for each row, in order. `card` is false for cash and checks, which get none. Among the rows given
 * (the chosen events), a payment or refund is counted once, so typing one reference twice never doubles its fee.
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
  // Refunds made in Square's own dashboard, or recorded here without Square's reference.
  const refundsHere = new Set(rows.flatMap(({ card, key }) => (card && key?.kind === "refund" ? [key.id] : [])));
  const refundedElsewhere = new Set(lines.flatMap((line) =>
    line.type === "REFUND" && line.payoutStatus !== "FAILED" && line.providerPaymentId && !refundsHere.has(line.providerRefundId ?? "") ? [line.providerPaymentId] : []));
  return rows.map(({ cents, card, key }) => {
    if (!card) return null;
    if (!key) return empty("Card payment not matched to Square");
    const found = (key.kind === "refund" ? byRefund : byPayment).get(key.id);
    if (!found) return empty(squareShaped.test(key.id) ? "Not reported by Square yet" : "Card payment not matched to Square");
    const claim = `${key.kind}:${key.id}`;
    if (used.has(claim)) return empty("Same Square payment as another row");
    used.add(claim);
    const figure = figureFor(cents, key.kind, found);
    return key.kind === "payment" && refundedElsewhere.has(key.id) ? { ...figure, refundNotHere: true } : figure;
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
  refundNotHereRows: number;
};

export function totalSquare(rows: ReadonlyArray<{ cents: number; square: SquareFigure | null }>): SquareTotals {
  const totals: SquareTotals = {
    reportedCents: 0, reportedRows: 0, feeCents: 0, depositedCents: 0, onTheWayCents: 0,
    notReportedCents: 0, notReportedRows: 0, notMatchedCents: 0, notMatchedRows: 0,
    failedCents: 0, failedRows: 0, amountDiffersRows: 0, refundNotHereRows: 0,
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
      if (square.refundNotHere) totals.refundNotHereRows += 1;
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
export function squareAmount(totals: SquareTotals, cents: number): number | "Not reported yet" | "Deposit failed" | "Not matched to Square" | null {
  if (totals.reportedRows > 0) return cents;
  if (totals.notReportedRows > 0) return "Not reported yet";
  if (totals.failedRows > 0) return "Deposit failed";
  return totals.notMatchedRows > 0 ? "Not matched to Square" : null;
}
