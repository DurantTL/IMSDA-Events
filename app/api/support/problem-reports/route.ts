import { z } from "zod";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { getReleaseIdentity } from "@/lib/release";
import { withRequestContext } from "@/lib/request-context";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkProblemReportRateLimit } from "@/modules/rate-limit/service";
import { turnstileSiteKeyForPage, requireTurnstile, TURNSTILE_ACTIONS } from "@/modules/security/turnstile";
import {
  PROBLEM_REPORT_FAILED_TEXT,
  problemReportInputSchema,
} from "@/modules/support/problem-report-domain";
import { getFormsHelpContact } from "@/modules/system-admin/platform-settings";
import { sendProblemReportCopy } from "@/modules/support/problem-report-copy";
import { createProblemReport, storedProblemReportDetails } from "@/modules/support/problem-reports";
import { loadSupportViewer } from "@/modules/support/support-viewer";

/**
 * Report a problem from the Forms help popup (#1483). Public: anyone who hits a problem can send one, signed in or not.
 *
 * GET gives the popup what it cannot know on its own: the public Security check site key (null while the check is off),
 * the signed-in person's email to prefill and the office contact for a blocked check. Never a secret.
 *
 * POST order: same-origin, the body (its hidden `website` field is the honeypot, checked before the Security check
 * fallback can apply), the rate limit, the Security check with the #1480 fallback for a blocked check, then the write and the emailed copy (#1715).
 * Only the known technical-detail fields are kept (see problem-report-domain.ts).
 */

async function getHandler() {
  const viewer = await loadSupportViewer();
  // The office contact the Security check shows when it is blocked (#2026): the same one the Forms help popup lists.
  return Response.json({ siteKey: turnstileSiteKeyForPage(), email: viewer.email, signedIn: Boolean(viewer.userId || viewer.accountId), contact: await getFormsHelpContact() });
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const input = problemReportInputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES).catch(() => ({})));

    const rateLimit = await checkProblemReportRateLimit(request, input.email);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(
        Response.json({ error: "RATE_LIMITED", message: "Too many reports from here. Try again in an hour, or email the help address." }, { status: 429 }),
        rateLimit,
      );
    }

    let securityCheckVerified = false;
    const securityCheckFailure = await requireTurnstile(request, {
      action: TURNSTILE_ACTIONS.problemReport,
      fallback: { kind: "public-form", email: input.email ?? null },
      onVerified: () => { securityCheckVerified = true; },
    });
    if (securityCheckFailure) return applyRateLimitHeaders(securityCheckFailure, rateLimit);

    const viewer = await loadSupportViewer();
    const release = getReleaseIdentity();
    const details = input.details ? storedProblemReportDetails(input.details, release.sha?.slice(0, 12) ?? release.buildId) : null;
    const created = await createProblemReport({ message: input.message, email: input.email ?? null, userId: viewer.userId, attendeeAccountId: viewer.accountId, kind: input.kind, team: input.team, details });
    // #1715: a copy goes to whoever gave an email, signed in or not, but only for a request whose Security check token was
    // verified (not the #1480 fallback, not a deployment with the check off). Never throws; the report is already saved.
    const copy = !securityCheckVerified ? "skipped" : await sendProblemReportCopy(request, {
      reportId: created.id,
      reference: created.reference,
      message: input.message,
      email: input.email,
      kind: input.kind,
    });
    return applyRateLimitHeaders(Response.json({ reference: created.reference, copy }, { status: 201 }), rateLimit);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      // `field` lets the popup show the message next to the right input (rule B7).
      const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
      return Response.json({ error: "INVALID_PROBLEM_REPORT", message: issue?.message ?? "Check the report and try again.", field }, { status: 400 });
    }
    logError("Problem report failed", error);
    return Response.json({ error: "PROBLEM_REPORT_FAILED", message: PROBLEM_REPORT_FAILED_TEXT }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
