import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubUnitError } from "@/modules/club-units/repository";

/** Route errors for club units (#1690): a taken name or full list as 409, a missing unit, person or switched-off feature as 404, the rest through the roster's mapping. */
export function clubUnitApiError(error: unknown, action: string) {
  if (error instanceof ClubUnitError) {
    const status = error.code === "NAME_TAKEN" || error.code === "LIMIT_REACHED" ? 409 : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}
