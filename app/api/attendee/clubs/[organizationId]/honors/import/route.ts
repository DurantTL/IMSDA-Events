import { withRequestContext } from "@/lib/request-context";
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { saveHonorsGridImport, undoHonorsGridImport } from "@/modules/honors/grid-import-repository";
import { honorsGridSaveSchema, honorsGridUndoSchema } from "@/modules/honors/grid-import-schemas";
import { requireHonorsEditAccess, requireHonorsVoidAccess } from "@/modules/honors/member-honor-access";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";

type RouteContext = { params: Promise<{ organizationId: string }> };

/** Room for the largest save the schema allows. */
const MAX_BODY_BYTES = 600_000;

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const text = await readBodyWithLimit(request, maxBytes);
  try {
    return JSON.parse(text ?? "");
  } catch {
    return null;
  }
}

/** Saves the honors a director chose from a spreadsheet. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const actor = await requireHonorsEditAccess(organizationId);
    const { records } = honorsGridSaveSchema.parse(await readJson(request, MAX_BODY_BYTES));
    return Response.json(await saveHonorsGridImport(organizationId, records, actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return memberHonorApiError(error, "Saving the spreadsheet honors");
  }
}

/** Undoes one save. Voiding honors is for the director and deputy. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const actor = await requireHonorsVoidAccess(organizationId);
    const { batchId } = honorsGridUndoSchema.parse(await readJson(request, 1_000));
    return Response.json(await undoHonorsGridImport(organizationId, batchId, actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return memberHonorApiError(error, "Undoing the spreadsheet save");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
