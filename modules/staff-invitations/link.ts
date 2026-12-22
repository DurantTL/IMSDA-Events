import "server-only";

import { derivedLink } from "@/modules/access/derived-link-token";

/**
 * A personal invitation link is derived, never stored (#804): `<invitation id>.<signature>`, where the signature is an HMAC of
 * the id and the invitation's `linkVersion` under the private-link secret (the one that already derives registration manage
 * links, `MANAGE_LINK_DERIVATION_SECRET`, with its rotation partner). So the office can copy the same link again later, a
 * reissue (which bumps `linkVersion`) makes every earlier copy fail, and a database dump holds no usable link.
 *
 * The namespace below keeps these signatures from ever being confused with a manage link's, which share the secret.
 */

const link = derivedLink("imsda:staff-invite:v1:", "personal invitation links");

/** The link's token for an invitation at its current link version. */
export const invitationToken = link.token;

/** The id a token names, or null when it is not shaped like one. Says nothing about whether the token is genuine. */
export const invitationIdFromToken = link.idFromToken;

/** Whether `token` is the genuine link for this invitation at its current link version. */
export const invitationTokenMatches = link.matches;
