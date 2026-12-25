/**
 * Child of scripts/verify-event-scoring.ts and scripts/verify-baptism-follow-up.ts: runs against the app's own client with
 * DATABASE_URL set to a one-connection pool. As a one-ministry coordinator it saves something unchanged, so the club check
 * runs inside the save's transaction. Prints one JSON line with how long it took.
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const { getPrisma } = await import("../../lib/prisma");
  const { CT_TOOL: tool, CT_ACCOUNT_ID: accountId, CT_EVENT_ID: eventId, CT_ROW_ID: rowId } = process.env as Record<string, string>;
  const actor = { kind: "area-coordinator" as const, accountId };
  const prisma = getPrisma();
  const started = Date.now();
  if (tool === "scoring") {
    const { applyEventScoringAction } = await import("../../modules/event-scoring/service");
    const row = await prisma.scoredActivity.findUniqueOrThrow({ where: { id: rowId } });
    await applyEventScoringAction(actor, eventId, { action: "saveScoredEvent", scoredEvent: { id: rowId, name: row.name, kind: row.kind, unit: row.unit, higherWins: row.higherWins, ribbonMode: "PLACES", ribbonPlaces: 3, ribbonBands: [] } });
  } else {
    const { updateBaptismFollowUp } = await import("../../modules/baptism-follow-up/follow-up");
    const row = await prisma.baptismFollowUp.findUniqueOrThrow({ where: { id: rowId } });
    await updateBaptismFollowUp(actor, eventId, rowId, { note: row.followUpNote ?? "", expectedFollowedUpAt: row.followedUpAt?.toISOString() ?? null, expectedNote: row.followUpNote });
  }
  console.log(JSON.stringify({ ms: Date.now() - started }));
  await prisma.$disconnect();
}

main().catch((error) => { console.error(error); process.exit(1); });
