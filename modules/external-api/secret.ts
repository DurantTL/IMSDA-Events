import { randomBytes, timingSafeEqual } from "node:crypto";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";

/**
 * The key a partner sends: `evk_<12 hex>_<43 characters>`. The first part is the prefix, which is not secret and may
 * be shown and logged to say which key is meant. The rest is 256 random bits. Only a SHA-256 hash of the whole key is
 * stored, the same way sessions and other random tokens are (`modules/access/tokens.ts`); a slow password hash adds
 * nothing to a secret that random.
 */
const KEY_PATTERN = /^(evk_[0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;

export function createApiKeySecret() {
  const prefix = `evk_${randomBytes(6).toString("hex")}`;
  const key = `${prefix}_${createOpaqueToken()}`;
  return { prefix, key, secretHash: hashOpaqueToken(key) };
}

/** The prefix of a well-formed key, or null for anything else. */
export function apiKeyPrefix(key: string) {
  return KEY_PATTERN.exec(key)?.[1] ?? null;
}

/** Compared against when no key has the prefix, so an unknown prefix does the same work as a known one. */
const NO_HASH = "0".repeat(64);

/** Timing-safe: both sides are fixed-length hex digests. */
export function apiKeyMatches(key: string, storedHash: string | null) {
  const offered = Buffer.from(hashOpaqueToken(key), "hex");
  const stored = Buffer.from(storedHash ?? NO_HASH, "hex");
  return offered.length === stored.length && timingSafeEqual(offered, stored) && storedHash !== null;
}
