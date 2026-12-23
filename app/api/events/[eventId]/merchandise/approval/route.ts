import { z } from "zod";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { withRequestContext } from "@/lib/request-context";
import { approveAndOpenCatalogSales, closeCatalogSales, MerchandiseCatalogApprovalError, setCatalogOnlinePayment } from "@/modules/merchandise/catalog-approval";
import { getMerchandiseCatalog } from "@/modules/merchandise/catalog-repository";

const onlinePaymentSchema = z.strictObject({ enabled: z.boolean() });

type Context = { params: Promise<{ eventId: string }> };

/** Approving and closing merchandise sales is for system administrators only,
 * so this does not use the event CONFIGURE_EVENT permission. POST approves and
 * opens sales; DELETE closes them; PATCH turns card payment on or off (#147). */
async function handle(request: Request, context: Context, action: "approve" | "close" | "online-payment") {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { user } = await getCurrentSession();
    if (!user) return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Authentication is required." }, { status: 401 });
    if (user.globalRole !== "SYSTEM_ADMIN") {
      return Response.json({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can approve or close merchandise sales." }, { status: 403 });
    }
    const { eventId } = await context.params;
    const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!event) return Response.json({ error: "EVENT_NOT_FOUND", message: "That event no longer exists." }, { status: 404 });
    if (action === "approve") await approveAndOpenCatalogSales(eventId, user.id);
    else if (action === "close") await closeCatalogSales(eventId, user.id);
    else {
      const body = onlinePaymentSchema.safeParse(await request.json().catch(() => null));
      if (!body.success) return Response.json({ error: "INVALID_REQUEST", message: "Say whether card payment should be on or off." }, { status: 400 });
      await setCatalogOnlinePayment(eventId, user.id, body.data.enabled);
    }
    return Response.json(await getMerchandiseCatalog(eventId));
  } catch (error) {
    if (error instanceof MerchandiseCatalogApprovalError) return Response.json({ error: error.code, message: error.message }, { status: 409 });
    logError("merchandise.catalog_approval_failed", error);
    return Response.json({ error: "MERCHANDISE_APPROVAL_FAILED", message: "The merchandise approval request could not be completed." }, { status: 500 });
  }
}

export const POST = withRequestContext((request: Request, context: Context) => handle(request, context, "approve"));
export const DELETE = withRequestContext((request: Request, context: Context) => handle(request, context, "close"));
export const PATCH = withRequestContext((request: Request, context: Context) => handle(request, context, "online-payment"));
