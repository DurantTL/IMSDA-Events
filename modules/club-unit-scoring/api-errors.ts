import { Prisma } from "@prisma/client";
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
  // A race the lock did not cover: a name used twice (unique index) or a unit, meeting or item deleted while scores were saved.
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return Response.json({ error: "NAME_TAKEN", message: "That was just added by someone else. Reload and try again." }, { status: 409 });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
    return Response.json({ error: "NOT_FOUND", message: "A unit, meeting or item was removed while you were working. Reload the page." }, { status: 404 });
  }
  return rosterApiError(error, action);
}
