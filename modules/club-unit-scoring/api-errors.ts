import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubUnitScoringError } from "@/modules/club-unit-scoring/repository";

/** Route errors for unit scoring (#494): a name already used, a full list or points below what was given as 409; a score over an item's points as 400; anything missing as 404; the rest through the roster's mapping. */
export function clubUnitScoringApiError(error: unknown, action: string) {
  if (error instanceof ClubUnitScoringError) {
    const status = error.code === "SCORE_TOO_HIGH" || error.code === "DUPLICATE_ENTRY" ? 400
      : error.code === "NAME_TAKEN" || error.code === "LIMIT_REACHED" || error.code === "POINTS_BELOW_AWARDED" ? 409
        : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}
