import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { revokeMadeFormLink } from "@/modules/club-made-forms/repository";

type RouteContext = { params: Promise<{ organizationId: string; formId: string; linkId: string }> };

/** Withdraws one family's open link to a club-made form (#2098). */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId, linkId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    await revokeMadeFormLink(viewer, organizationId, formId, linkId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Withdrawing a club-made form link");
  }
}

export const POST = withRequestContext(postHandler);
