import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { honorApiError } from "@/modules/honors/api-errors";
import { combineClassListEntries } from "@/modules/honors/combine-repository";
import { withRequestContext } from "@/lib/request-context";

const id = z.string().min(1).max(60);
const combineSchema = z.object({
  pairs: z.array(z.object({ fromId: id, intoId: id }).strict()).min(1).max(200),
}).strict();

/** Combines the ticked class-list entries into the honors they repeat. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { pairs } = combineSchema.parse(await request.json());
    return Response.json(await combineClassListEntries(pairs, actor.id));
  } catch (error) {
    return honorApiError(error, "Combining honors");
  }
}

export const POST = withRequestContext(postHandler);
