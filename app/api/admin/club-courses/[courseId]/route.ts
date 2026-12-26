import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { courseApiError } from "@/modules/training-courses/api-errors";
import { deleteCourse, replaceCourse, setCoursePublished } from "@/modules/training-courses/conference";
import { coursePublishSchema, courseReplaceSchema } from "@/modules/training-courses/schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ courseId: string }> };

/** Change, publish or delete a training course (#493). System administrators and Clubs Administrators. Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { courseId } = await context.params;
    return Response.json(await replaceCourse(courseId, courseReplaceSchema.parse(await readRosterJson(request)), user.id));
  } catch (error) {
    return courseApiError(error, "Changing a training course");
  }
}

async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { courseId } = await context.params;
    const { published } = coursePublishSchema.parse(await readRosterJson(request));
    await setCoursePublished(courseId, published, user.id);
    return Response.json({ published });
  } catch (error) {
    return courseApiError(error, "Publishing a training course");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { courseId } = await context.params;
    await deleteCourse(courseId, user.id);
    return Response.json({ ok: true });
  } catch (error) {
    return courseApiError(error, "Deleting a training course");
  }
}

export const PUT = withRequestContext(putHandler);
export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
