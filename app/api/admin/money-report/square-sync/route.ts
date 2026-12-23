import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { listMoneyReportEvents } from "@/modules/payments/money-across-events-repository";
import { syncSquarePayouts } from "@/modules/payments/square-payouts-sync";

/**
 * "Get latest from Square" on Money across events (#2340): reads payouts from Square. For anyone with finance access
 * to at least one event. Reads Square only; no payment or balance changes.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { user } = await getCurrentSession();
    if (!user) return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Sign in to continue." }, { status: 401 });
    if ((await listMoneyReportEvents(user)).length === 0) {
      return Response.json({ error: "PERMISSION_DENIED", message: "You do not have access to money reports." }, { status: 403 });
    }
    const result = await syncSquarePayouts({ manual: true });
    await writeAuditLog({
      actorUserId: user.id,
      action: "SQUARE_PAYOUTS_READ",
      entityType: "SquarePayout",
      summary: "Read the latest payouts from Square.",
      metadata: { status: result.status },
    });
    return Response.json(result);
  } catch (error) {
    logError("Reading Square payouts on request failed", error);
    return Response.json({ error: "SQUARE_SYNC_FAILED", message: "Square could not be read." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
