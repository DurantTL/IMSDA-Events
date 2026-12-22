import "server-only";

import { derivedLink } from "@/modules/access/derived-link-token";

/**
 * The one shared sign-up link for a club event (#2292). It is derived from the link row's id and version, so staff can
 * copy it again later and nothing usable is stored. A one-person link is a random opaque token and never has this shape.
 */
export const sharedVisitingLink = derivedLink("imsda:visiting-club-shared:v1:", "visiting club sign-up links");

export function isSharedVisitingToken(token: string) {
  return sharedVisitingLink.idFromToken(token) !== null;
}
