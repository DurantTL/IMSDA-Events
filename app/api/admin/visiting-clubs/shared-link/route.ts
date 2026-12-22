import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { withRequestContext } from "@/lib/request-context";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { visitingSharedLinkInputSchema } from "@/modules/visiting-clubs/domain";
import { visitingClubApiError } from "@/modules/visiting-clubs/api-errors";
import { listVisitingSharedLinks, setVisitingSharedLink } from "@/modules/visiting-clubs/repository";

/**
 * A system administrator or Clubs Administrator turns a club event's shared visiting club sign-up link on, replaces it,
 * or turns it off (#2292). The answer carries the current links for staff to copy.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const input = visitingSharedLinkInputSchema.parse(await request.json());
    await setVisitingSharedLink(actor, input);
    return Response.json({ ok: true, links: await listVisitingSharedLinks(actor) }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return visitingClubApiError(error, "Changing a visiting club sign-up link");
  }
}

export const POST = withRequestContext(postHandler);
