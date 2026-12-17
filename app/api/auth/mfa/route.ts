import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { SIGN_IN_SETUP_INCOMPLETE_MESSAGE, isSecretKeyMissingError } from "@/lib/secret-box";
import {
  AccessDeniedError,
  requireAuthenticatedUser,
} from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import {
  MfaError,
  beginMfaEnrollment,
  confirmMfaEnrollment,
  disableMfa,
  getMfaStatus,
  regenerateRecoveryCodes,
} from "@/modules/access/mfa-service";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { PasskeySessionError, changeProofSchema, requireOwnStaffSession } from "@/modules/access/passkey-api";
import { PasskeyError, requireRecentVerification } from "@/modules/access/passkeys";
import { withRequestContext } from "@/lib/request-context";

/**
 * Managing the second factor from inside a signed-in session: the enrolment a
 * person does before their role requires it, and the recovery codes they
 * regenerate after using one.
 *
 * Enrolling *because* a role requires it happens during sign-in instead — see
 * `mfa/challenge` — because that account has no session yet.
 */

/**
 * Whitespace anywhere, not only at the ends: password managers and phone
 * autofill hand over the grouped form a user sees. Neither a six-digit code
 * nor a NNNNN-NNNNN recovery code legitimately contains a space.
 */
const mfaCodeSchema = z.string()
  .transform((value) => value.replace(/\s+/g, ""))
  .pipe(z.string().min(1).max(32));

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("begin"), proof: changeProofSchema.optional() }),
  z.object({ action: z.literal("confirm"), code: mfaCodeSchema }),
  z.object({ action: z.literal("regenerate-recovery-codes"), proof: changeProofSchema.optional() }),
  z.object({ action: z.literal("disable"), code: mfaCodeSchema }),
]);

function apiError(error: unknown) {
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof PasskeySessionError) {
    return Response.json(
      { error: "AUTHENTICATION_REQUIRED", message: "Sign in to manage two-step sign-in." },
      { status: 401 },
    );
  }
  if (error instanceof PasskeyError) {
    return Response.json({ error: error.code, message: error.message }, { status: 403 });
  }
  if (error instanceof MfaError) {
    return Response.json({ error: error.code, message: error.message }, { status: 400 });
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      { error: "INVALID_REQUEST", message: "That request could not be completed." },
      { status: 400 },
    );
  }
  if (isSecretKeyMissingError(error)) {
    logError("Two-step sign-in cannot continue: SECRET_ENCRYPTION_KEY is not set on this server. See README, Local setup", error);
    return Response.json(
      { error: "SIGN_IN_SETUP_INCOMPLETE", message: SIGN_IN_SETUP_INCOMPLETE_MESSAGE },
      { status: 503 },
    );
  }
  logError("MFA request failed", error);
  return Response.json(
    { error: "MFA_REQUEST_FAILED", message: "Two-step sign-in settings are temporarily unavailable." },
    { status: 500 },
  );
}

async function getHandler() {
  try {
    const user = requireAuthenticatedUser(await getCurrentSession());
    return Response.json(await getMfaStatus(user.id));
  } catch (error) {
    return apiError(error);
  }
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;

  try {
    const user = requireAuthenticatedUser(await getCurrentSession());
    const input = actionSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES));

    if (input.action === "begin") {
      // Adding a sign-in factor needs a fresh proof from the factors the account already has,
      // the same as changing a passkey. A pending enrolment never counts as one.
      const { account, sessionId } = await requireOwnStaffSession();
      await requireRecentVerification(
        account,
        sessionId,
        request.headers.get("origin"),
        input.proof && {
          code: input.proof.code,
          password: input.proof.password,
          passkey: input.proof.passkey as unknown as AuthenticationResponseJSON | undefined,
        },
      );
      return Response.json(await beginMfaEnrollment(user.id));
    }
    if (input.action === "confirm") {
      const confirmed = await confirmMfaEnrollment(user.id, input.code);
      return Response.json({
        ...confirmed,
        status: await getMfaStatus(user.id),
      });
    }
    if (input.action === "regenerate-recovery-codes") {
      // New codes retire the old set, so they need a fresh proof, the same as changing a passkey.
      const { account, sessionId } = await requireOwnStaffSession();
      await requireRecentVerification(
        account,
        sessionId,
        request.headers.get("origin"),
        input.proof && {
          code: input.proof.code,
          password: input.proof.password,
          passkey: input.proof.passkey as unknown as AuthenticationResponseJSON | undefined,
        },
      );
      return Response.json(await regenerateRecoveryCodes(user.id));
    }

    await disableMfa(user.id, input.code);
    return Response.json({ ok: true, status: await getMfaStatus(user.id) });
  } catch (error) {
    return apiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
