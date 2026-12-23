import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireSystemAdministrator } from "@/modules/organizations/access";
import { organizationApiError } from "@/modules/organizations/api-errors";
import { EADVENTIST_MAX_ROWS } from "@/modules/organizations/eadventist-import";
import { discardEadventistList, fetchEadventistList, reviewEadventistList, saveEadventistList } from "@/modules/organizations/eadventist-sync-repository";
import { readJsonBody } from "@/modules/organizations/request-body";

const id = z.string().min(1).max(40);
const choices = z.record(z.string().max(40), z.string().max(40)).default({}).refine((value) => Object.keys(value).length <= EADVENTIST_MAX_ROWS, "Too many choices.");
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("fetch"), list: z.enum(["ORGANIZATIONS", "OFFICERS"]) }).strict(),
  z.object({ action: z.literal("review"), id, choices }).strict(),
  z.object({ action: z.literal("save"), id, version: z.string().length(64), choices }).strict(),
  z.object({ action: z.literal("discard"), id }).strict(),
]);

/** Direct eAdventist sync (#246): fetch, review, save or discard. System administrators only. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireSystemAdministrator();
    const read = await readJsonBody(request, 200_000);
    if ("response" in read) return read.response;
    const body = bodySchema.parse(read.body);
    const result = body.action === "fetch"
      ? await fetchEadventistList(body.list, actor.id)
      : body.action === "review"
        ? await reviewEadventistList(body.id, body.choices)
        : body.action === "save"
          ? await saveEadventistList(body.id, actor.id, body.version, body.choices)
          : (await discardEadventistList(body.id, actor.id), { discarded: true });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return organizationApiError(error, "Syncing with eAdventist");
  }
}

export const POST = withRequestContext(postHandler);
