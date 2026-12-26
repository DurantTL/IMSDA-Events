import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireHonorPermission } from "@/modules/honors/access";
import { instructorApiError, instructorEmailSchema } from "@/modules/honors/instructor-api";
import { addHonorInstructorEmail } from "@/modules/honors/instructor-repository";

/** Staff add the email of an instructor listed without one, which invites them. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string; instructorId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, instructorId } = await context.params;
    const access = await requireHonorPermission(eventId);
    const { email } = instructorEmailSchema.parse(await request.json());
    return Response.json(await addHonorInstructorEmail(eventId, instructorId, email, access.user.id));
  } catch (error) {
    return instructorApiError(error, "Adding an instructor's email");
  }
}

export const POST = withRequestContext(postHandler);
