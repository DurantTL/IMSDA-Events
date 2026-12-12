import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { FORM_UPLOAD_ACCESS_SECONDS, FormUploadError } from "@/modules/form-uploads/policy";

/**
 * A short-lived access token for one stored form file and one signed-in person (#151). The token names the file and the
 * person, expires after `FORM_UPLOAD_ACCESS_SECONDS`, and is signed under its own namespace, so it cannot be used as any
 * other token. It carries no storage key. Opening a file also checks the person's role again.
 */
const namespace = "imsda:form-upload-access:v1:";
const localSigningSecret = "imsda-events-local-form-upload-secret-2026";

function secret(source: Record<string, string | undefined> = process.env) {
  const configured = source.ATTENDEE_PASS_SIGNING_SECRET?.trim() ?? "";
  if (source.NODE_ENV === "production" && configured.length < 32) throw new Error("ATTENDEE_PASS_SIGNING_SECRET must contain at least 32 characters in production.");
  return configured || localSigningSecret;
}

function sign(payload: string, key: string) {
  return createHmac("sha256", key).update(`${namespace}${payload}`).digest();
}

export function createFormUploadAccessToken(input: { uploadId: string; userId: string; now: Date }) {
  const expiresAt = new Date(input.now.getTime() + FORM_UPLOAD_ACCESS_SECONDS * 1000);
  const payload = Buffer.from(JSON.stringify({ u: input.uploadId, p: input.userId, x: Math.floor(expiresAt.getTime() / 1000) })).toString("base64url");
  return { token: `${payload}.${sign(payload, secret()).toString("base64url")}`, expiresAt };
}

/** Throws `ACCESS_INVALID` for anything that is not a token for this file and person, and `ACCESS_EXPIRED` once it has lapsed. */
export function verifyFormUploadAccessToken(token: string, expected: { uploadId: string; userId: string; now: Date }) {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0 || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(signature)) throw new FormUploadError("ACCESS_INVALID");
  const given = Buffer.from(signature, "base64url");
  const wanted = sign(payload, secret());
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new FormUploadError("ACCESS_INVALID");
  let claims: { u?: unknown; p?: unknown; x?: unknown };
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new FormUploadError("ACCESS_INVALID");
  }
  if (claims.u !== expected.uploadId || claims.p !== expected.userId || typeof claims.x !== "number") throw new FormUploadError("ACCESS_INVALID");
  if (claims.x * 1000 <= expected.now.getTime()) throw new FormUploadError("ACCESS_EXPIRED");
}
