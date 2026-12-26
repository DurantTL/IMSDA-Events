import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { courseApiError } from "@/modules/training-courses/api-errors";
import { createCourse } from "@/modules/training-courses/conference";
import { courseSaveSchema } from "@/modules/training-courses/schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** A system administrator or Clubs Administrator writes a training course draft (#493). Audited. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const course = await createCourse(courseSaveSchema.parse(await readRosterJson(request)), user.id);
    return Response.json({ course }, { status: 201 });
  } catch (error) {
    return courseApiError(error, "Writing a training course");
  }
}

export const POST = withRequestContext(postHandler);
