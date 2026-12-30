import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { honorApiError } from "@/modules/honors/api-errors";
import { requireHonorPermission } from "@/modules/honors/access";
import { bulkUpdateHonorOfferings, createHonorOffering } from "@/modules/honors/repository";
import { honorOfferingBulkUpdateSchema, honorOfferingInputSchema } from "@/modules/honors/schemas";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const input = honorOfferingInputSchema.parse(await request.json());
    return Response.json(await createHonorOffering(eventId, input, access.user.id), { status: 201 });
  } catch (error) {
    return honorApiError(error, "Adding an honor offering");
  }
}

/** Youth seats or per-club limit on several classes at once. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const input = honorOfferingBulkUpdateSchema.parse(await request.json());
    return Response.json(await bulkUpdateHonorOfferings(eventId, input, access.user.id));
  } catch (error) {
    return honorApiError(error, "Updating several honor classes");
  }
}

export const POST = withRequestContext(postHandler);
export const PATCH = withRequestContext(patchHandler);
