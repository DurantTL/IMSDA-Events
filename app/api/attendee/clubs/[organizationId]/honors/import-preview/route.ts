import { withRequestContext } from "@/lib/request-context";
import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { buildHonorsGridPreview, HonorsGridError } from "@/modules/honors/grid-import-domain";
import { HONORS_GRID_MAX_BYTES, readHonorsGridFile } from "@/modules/honors/grid-import-file";
import { requireHonorsEditAccess } from "@/modules/honors/member-honor-access";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";
import { listActiveHonorOptions, listClubHonorsPage } from "@/modules/honors/member-honor-repository";

type RouteContext = { params: Promise<{ organizationId: string }> };

/** Room for the multipart wrapping around the file itself. */
const MAX_BODY_BYTES = HONORS_GRID_MAX_BYTES + 100_000;

const refuse = (message: string, status: number) => Response.json({ error: "INVALID_HONORS_GRID", message }, { status });

/**
 * Previews a club's honors spreadsheet against its own roster and the honor
 * catalog. Writes nothing; the file is read in memory and dropped.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    await requireHonorsEditAccess(organizationId);
    let form: FormData | null;
    try {
      form = await readFormDataWithLimit(request, MAX_BODY_BYTES);
    } catch {
      return refuse("Choose a spreadsheet file.", 400);
    }
    if (!form) return refuse("That file is larger than 2 MB.", 413);
    const file = form.get("file");
    if (!(file instanceof File)) return refuse("Choose a spreadsheet file.", 400);
    const sheets = readHonorsGridFile(new Uint8Array(await file.arrayBuffer()));
    const [rows, honors] = await Promise.all([
      listClubHonorsPage(organizationId, clubYearFor(new Date())),
      listActiveHonorOptions(),
    ]);
    const members = rows.map((row) => ({
      memberId: row.memberId,
      firstName: row.firstName,
      lastName: row.lastName,
      classLevel: row.classLevel,
      honors: row.honors.map((honor) => ({ honorId: honor.honorId, status: honor.status })),
    }));
    return Response.json(
      { preview: buildHonorsGridPreview(sheets, honors, members), members },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof HonorsGridError) return refuse(error.message, 400);
    return memberHonorApiError(error, "Checking the spreadsheet");
  }
}

export const POST = withRequestContext(postHandler);
