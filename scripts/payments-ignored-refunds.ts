/**
 * Records Square refunds whose webhook notice was stored as ignored because no payment matched it then.
 *
 *   npm run payments:ignored-refunds             # lists what would be recorded; writes nothing
 *   npm run payments:ignored-refunds -- --apply  # records them
 *   npm run payments:ignored-refunds -- --apply --reviewed <refundId>[,<refundId>]
 *
 * --apply records every refund listed as WOULD_RECORD, not only the ones named after --reviewed. An id named there that
 * matches no stored notice prints a warning.
 *
 * NEEDS_REVIEW means the payment already shows a refund under another reference. Compare them with Square first; name the
 * Square refund id after --reviewed only when it is a different refund.
 *
 * It takes no money and moves none. With --apply it records each completed refund against its payment, the same way the
 * webhook does, and sends no email. Safe to run again. It follows the same Square Production lock as the app.
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--reviewed");
  const reviewed = at === -1 ? [] : (argv[at + 1] ?? "").split(",").filter(Boolean);
  const rest = argv.filter((_, index) => at === -1 || (index !== at && index !== at + 1));
  if (rest.some((argument) => argument !== "--apply") || (at !== -1 && (reviewed.length === 0 || reviewed[0]!.startsWith("--")))) {
    throw new Error("Usage: npm run payments:ignored-refunds [-- --apply [--reviewed <refundId>,...]]\n--apply records every WOULD_RECORD refund, not only the ones named after --reviewed.");
  }
  const apply = argv.includes("--apply");
  const { getSquareConfiguration } = await import("@/modules/payments/square-config");
  const configuration = getSquareConfiguration();
  if (!configuration.paymentConfigured || !configuration.webhookConfigured) {
    throw new Error(`Square is not fully configured (${configuration.issue ?? "webhook settings are missing"}).`);
  }
  const { recordIgnoredSquareRefunds } = await import("@/modules/payments/square-ignored-refunds");
  const { formatCents } = await import("@/modules/payments/format-cents");
  const { getPrisma } = await import("@/lib/prisma");
  try {
    const outcomes = await recordIgnoredSquareRefunds({ apply, reviewed, configuration });
    console.log(`Square ${configuration.environment}, location ${configuration.locationId}`);
    console.log(apply ? "Recording refunds.\n" : "Dry run: nothing is written. Add --apply to record.\n");
    for (const row of outcomes) {
      const amount = row.amountCents === undefined ? "" : ` ${formatCents(row.amountCents)}`;
      const code = row.confirmationCode ? ` registration ${row.confirmationCode}` : "";
      console.log(`  [${row.outcome}] ${row.providerRefundId}${amount}${code}${row.reason ? ` - ${row.reason}` : ""}`);
      for (const existing of row.existingRefunds ?? []) {
        console.log(`      already recorded: ${formatCents(existing.amountCents)} under ${existing.reference ?? "no reference"}`);
      }
    }
    if (outcomes.length === 0) console.log("No ignored refund notices.");
    for (const id of reviewed.filter((named) => !outcomes.some((row) => row.providerRefundId === named))) {
      console.warn(`  Warning: ${id} matches no ignored refund notice.`);
    }
    if (outcomes.some((row) => row.outcome === "FAILED")) process.exitCode = 1;
  } finally {
    await getPrisma().$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "The refunds could not be checked.");
  process.exit(1);
});
