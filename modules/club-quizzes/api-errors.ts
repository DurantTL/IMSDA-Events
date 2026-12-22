import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubQuizError } from "@/modules/club-quizzes/repository";

/** Route errors for club quizzes (#1702): a full list or a changed quiz as 409, answers that don't fit the quiz as 400, a missing quiz or a feature that is off as 404; the rest through the roster's mapping. */
export function clubQuizApiError(error: unknown, action: string) {
  if (error instanceof ClubQuizError) {
    const status = error.code === "LIMIT_REACHED" || error.code === "CONFLICT" ? 409 : error.code === "ANSWERS_MISMATCH" ? 400 : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}
