import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubImportApiError } from "@/modules/club-imports/api-errors";
import { MAX_YMMS_FILE_BYTES, MAX_YMMS_ROWS, YMMS_FIELDS } from "@/modules/club-imports/ymms-domain";
import { YmmsImportError } from "@/modules/club-imports/ymms-files";
import { applyYmmsImport, previewYmmsImport, readYmmsColumns, requireYmmsClub } from "@/modules/club-imports/ymms-repository";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

const column = z.number().int().min(0).max(200).nullable();
const mappingSchema = z.object({
  ...(Object.fromEntries(YMMS_FIELDS.map((field) => [field, column])) as Record<(typeof YMMS_FIELDS)[number], typeof column>),
  everyoneIsAdventurer: z.boolean(),
}).strict();
const excludedSchema = z.array(z.number().int().min(2).max(MAX_YMMS_ROWS + 1)).max(MAX_YMMS_ROWS);

const json = (body: unknown) => Response.json(body, { headers: { "Cache-Control": "no-store" } });

function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * The YMMS move for one Adventurer club (#842): read the columns, preview, or apply. The same people who can run the
 * club import. The file is read in memory, never stored or logged.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { organizationId } = await context.params;
    await requireYmmsClub(organizationId);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_YMMS_FILE_BYTES + 100_000) throw new YmmsImportError("That file is larger than 2 MB. Export one club at a time.", 413);
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new YmmsImportError("Send the export as a file upload.");
    }
    const file = form.get("file");
    if (!file || typeof file === "string") throw new YmmsImportError("Choose the YMMS export file first.");
    if (file.size > MAX_YMMS_FILE_BYTES) throw new YmmsImportError("That file is larger than 2 MB. Export one club at a time.", 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const step = field(form, "step");
    if (step === "columns") return json(readYmmsColumns(bytes));
    const input = { organizationId, bytes, clubYear: field(form, "clubYear"), mapping: mappingSchema.parse(JSON.parse(field(form, "mapping") || "null")) };
    if (step === "preview") return json(await previewYmmsImport(input));
    if (step !== "apply") throw new YmmsImportError("Choose what to do with the file.");
    const excluded = excludedSchema.parse(JSON.parse(field(form, "excluded") || "[]"));
    return json(await applyYmmsImport({ ...input, excluded, fingerprint: field(form, "fingerprint") }, actor.id));
  } catch (error) {
    return clubImportApiError(error, "Importing the YMMS export");
  }
}

export const POST = withRequestContext(postHandler);
