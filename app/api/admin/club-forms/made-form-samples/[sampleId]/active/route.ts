import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { setMadeFormSampleActive } from "@/modules/club-made-forms/samples";
import { requireSystemAdministrator } from "@/modules/organizations/access";

type RouteContext = { params: Promise<{ sampleId: string }> };

const bodySchema = z.object({ active: z.boolean() }).strict();

/** A system administrator hides a sample from clubs or shows it again (#2099). */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { sampleId } = await context.params;
    const admin = await requireSystemAdministrator();
    const { active } = bodySchema.parse(await readClubFormJson(request));
    const result = await setMadeFormSampleActive(admin, sampleId, active);
    return Response.json({ active: result.isActive }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Showing or hiding a sample club-made form");
  }
}

export const POST = withRequestContext(postHandler);
