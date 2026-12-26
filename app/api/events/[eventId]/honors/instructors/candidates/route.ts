import { withRequestContext } from "@/lib/request-context";
import { requireHonorPermission } from "@/modules/honors/access";
import { instructorApiError } from "@/modules/honors/instructor-api";
import { searchInstructorCandidates } from "@/modules/honors/instructor-candidates";

/** Staff search club staff to link as an instructor: name, club and role only. CONFIGURE_EVENT on this event. */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  try {
    const { eventId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const query = new URL(request.url).searchParams.get("q") ?? "";
    return Response.json(await searchInstructorCandidates(eventId, access.user, query), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return instructorApiError(error, "Searching club staff");
  }
}

export const GET = withRequestContext(getHandler);
