import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { deleteMadeFormSample, updateMadeFormSample } from "@/modules/club-made-forms/samples";
import { requireSystemAdministrator } from "@/modules/organizations/access";

type RouteContext = { params: Promise<{ sampleId: string }> };

/** A system administrator saves a sample club-made form (#2099). Forms clubs already started from it are not changed. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { sampleId } = await context.params;
    const admin = await requireSystemAdministrator();
    await updateMadeFormSample(admin, sampleId, await readClubFormJson(request));
    return Response.json({ form: { id: sampleId } }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Saving a sample club-made form");
  }
}

export const PATCH = withRequestContext(patchHandler);

/** A system administrator deletes a sample (#2099). Forms clubs started from it stay. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { sampleId } = await context.params;
    const admin = await requireSystemAdministrator();
    await deleteMadeFormSample(admin, sampleId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Deleting a sample club-made form");
  }
}

export const DELETE = withRequestContext(deleteHandler);
