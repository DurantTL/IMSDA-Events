import { withRequestContext } from "@/lib/request-context";
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { addToHonorArchive, deleteFromHonorArchive } from "@/modules/honors/archive-repository";
import { honorArchiveAddSchema, honorArchiveDeleteSchema } from "@/modules/honors/grid-import-schemas";
import { requireHonorsArchiveAccess } from "@/modules/honors/member-honor-access";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";

type RouteContext = { params: Promise<{ organizationId: string }> };

function parseJson(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return null;
  }
}

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const actor = await requireHonorsArchiveAccess(organizationId);
    const text = await readBodyWithLimit(request, 600_000);
    if (text === null) return Response.json({ error: "INVALID_HONOR_ENTRY_REQUEST", message: "That is too much at once. Split the spreadsheet." }, { status: 413 });
    const { entries } = honorArchiveAddSchema.parse(parseJson(text));
    return Response.json(await addToHonorArchive(organizationId, entries, actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return memberHonorApiError(error, "Adding to the past-member archive");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const actor = await requireHonorsArchiveAccess(organizationId);
    const body = honorArchiveDeleteSchema.parse(parseJson(await readBodyWithLimit(request, 1_000)));
    return Response.json(await deleteFromHonorArchive(organizationId, "all" in body ? null : body.nameKey, actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return memberHonorApiError(error, "Deleting from the past-member archive");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
