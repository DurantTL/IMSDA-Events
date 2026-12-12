import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { resolveBadgeScan } from "@/modules/constituency-session/badge-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

const scanSchema = z.object({ code: z.string().max(2_000) }).strict();

/**
 * Turns a scanned delegate badge into a delegate id for the check-in station (#2047, slice 3). It only looks the delegate up:
 * nothing is checked in until staff confirm on the station. System administrator only, module on, checked on every request.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    await requireConstituencyAccess(eventId);
    const body = scanSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await resolveBadgeScan(eventId, body.code), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Reading the badge");
  }
}

export const POST = withRequestContext(postHandler);
