import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubEquipmentError } from "@/modules/club-equipment/repository";

/** Route errors for club equipment (#1699): not enough on the shelf, a loan already back, a full list or an item still out as 409; a missing item, loan or person as 404; the rest through the roster's mapping. */
export function clubEquipmentApiError(error: unknown, action: string) {
  if (error instanceof ClubEquipmentError) {
    const status = error.code === "DUE_IN_PAST" ? 400 : error.code === "NOT_ENOUGH_AVAILABLE" || error.code === "ALREADY_RETURNED" || error.code === "LIMIT_REACHED" || error.code === "ITEM_OUT" || error.code === "QUANTITY_BELOW_OUT" ? 409 : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}
