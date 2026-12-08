import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, IMPORT_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { MAX_IMPORT_CHARACTERS } from "@/modules/constituency-session/domain";
import { confirmDelegateImport, previewDelegateImport } from "@/modules/constituency-session/repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

const bodySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("preview"), csv: z.string().max(MAX_IMPORT_CHARACTERS) }).strict(),
  z.object({
    mode: z.literal("confirm"),
    csv: z.string().max(MAX_IMPORT_CHARACTERS),
    /** The preview's digest: confirming saves only what that preview showed. */
    digest: z.string().regex(/^[0-9a-f]{32}$/),
  }).strict(),
]);

/**
 * The delegate CSV import (#2047). `preview` reads the file and reports every row without saving anything; `confirm` saves
 * what the preview showed. The file is parsed in memory and never stored or logged. System administrator only, module on.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const body = bodySchema.parse(await readBoundedJson(request, IMPORT_BODY_MAX_BYTES));
    if (body.mode === "preview") {
      return Response.json({ preview: await previewDelegateImport(eventId, body.csv) }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ result: await confirmDelegateImport(eventId, actor.id, { csv: body.csv, digest: body.digest }) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Importing the delegates");
  }
}

export const POST = withRequestContext(postHandler);
