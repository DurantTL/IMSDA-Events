import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { conferenceQuizApiError } from "@/modules/club-quizzes/api-errors";
import { deleteConferenceQuiz, replaceConferenceQuiz, setConferenceQuizPublished } from "@/modules/club-quizzes/conference";
import { clubQuizPublishSchema, clubQuizReplaceSchema } from "@/modules/club-quizzes/schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ quizId: string }> };

/** Change, publish or delete a conference quiz (#1702). System administrators and Clubs Administrators. Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { quizId } = await context.params;
    return Response.json(await replaceConferenceQuiz(quizId, clubQuizReplaceSchema.parse(await readRosterJson(request)), user.id));
  } catch (error) {
    return conferenceQuizApiError(error, "Changing a conference quiz");
  }
}

async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { quizId } = await context.params;
    const { published } = clubQuizPublishSchema.parse(await readRosterJson(request));
    await setConferenceQuizPublished(quizId, published, user.id);
    return Response.json({ published });
  } catch (error) {
    return conferenceQuizApiError(error, "Publishing a conference quiz");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const { quizId } = await context.params;
    await deleteConferenceQuiz(quizId, user.id);
    return Response.json({ ok: true });
  } catch (error) {
    return conferenceQuizApiError(error, "Deleting a conference quiz");
  }
}

export const PUT = withRequestContext(putHandler);
export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
