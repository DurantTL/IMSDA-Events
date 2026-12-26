import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { conferenceQuizApiError } from "@/modules/club-quizzes/api-errors";
import { createConferenceQuiz } from "@/modules/club-quizzes/conference";
import { clubQuizSaveSchema } from "@/modules/club-quizzes/schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** A system administrator or Clubs Administrator writes a conference quiz (#1702). Audited. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const quiz = await createConferenceQuiz(clubQuizSaveSchema.parse(await readRosterJson(request)), user.id);
    return Response.json({ quiz }, { status: 201 });
  } catch (error) {
    return conferenceQuizApiError(error, "Writing a conference quiz");
  }
}

export const POST = withRequestContext(postHandler);
