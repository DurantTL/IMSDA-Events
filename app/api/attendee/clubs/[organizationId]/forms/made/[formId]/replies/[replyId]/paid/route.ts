import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { setMadeFormReplyPaid } from "@/modules/club-made-forms/repository";

type RouteContext = { params: Promise<{ organizationId: string; formId: string; replyId: string }> };

const paidSchema = z.object({ paid: z.boolean() }).strict();

/** Ticks or clears the hand-kept Paid mark on one reply (#2098). No money moves here. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId, replyId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const { paid } = paidSchema.parse(await readClubFormJson(request));
    const { reopened } = await setMadeFormReplyPaid(viewer, organizationId, formId, replyId, paid);
    return Response.json({ ok: true, paid, reopened }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Marking a club-made form reply paid");
  }
}

export const POST = withRequestContext(postHandler);
