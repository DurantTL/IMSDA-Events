import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A link that is derived, never stored: `<record id>.<signature>`, where the signature is an HMAC of the id and the
 * record's link version under the private-link secret (`MANAGE_LINK_DERIVATION_SECRET`, with its rotation partner). So
 * the office can copy the same link again later, raising the link version makes every earlier copy fail, and the database
 * holds no usable link. Each kind of link has its own namespace, so one kind's signature never passes for another's.
 */

const LOCAL_SECRET = "imsda-events-local-registration-link-secret-2026";
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function derivedLink(namespace: string, description: string) {
  function secrets() {
    const current = process.env.MANAGE_LINK_DERIVATION_SECRET?.trim();
    const previous = process.env.MANAGE_LINK_DERIVATION_SECRET_PREVIOUS?.trim();
    if (previous && previous.length < 32) {
      throw new Error("MANAGE_LINK_DERIVATION_SECRET_PREVIOUS must contain at least 32 characters when configured.");
    }
    if (current && current.length >= 32) return [...new Set([current, ...(previous ? [previous] : [])])];
    if (process.env.NODE_ENV === "production") {
      throw new Error(`MANAGE_LINK_DERIVATION_SECRET must contain at least 32 characters before ${description} can be made.`);
    }
    return [LOCAL_SECRET];
  }

  const sign = (id: string, linkVersion: number, secret: string) =>
    createHmac("sha256", secret).update(`${namespace}${id}:${linkVersion}`).digest("base64url");

  /** The id a token names, or null when it is not shaped like one. Says nothing about whether the token is genuine. */
  function idFromToken(token: string) {
    const [id, signature, ...rest] = token.split(".");
    if (rest.length > 0 || !id || !signature || !ID_PATTERN.test(id) || !SIGNATURE_PATTERN.test(signature)) return null;
    return id;
  }

  return {
    idFromToken,
    /** The link's token for a record at its current link version. */
    token(record: { id: string; linkVersion: number }) {
      return `${record.id}.${sign(record.id, record.linkVersion, secrets()[0])}`;
    },
    /** Whether `token` is the genuine link for this record at its current link version. */
    matches(token: string, record: { id: string; linkVersion: number }) {
      if (idFromToken(token) !== record.id) return false;
      const candidate = Buffer.from(token.slice(record.id.length + 1), "base64url");
      return secrets().some((secret) => {
        const expected = Buffer.from(sign(record.id, record.linkVersion, secret), "base64url");
        return candidate.length === expected.length && timingSafeEqual(candidate, expected);
      });
    },
  };
}
