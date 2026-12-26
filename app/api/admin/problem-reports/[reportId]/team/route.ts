import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { supportTeamInputSchema } from "@/modules/support/problem-report-domain";
import { passSupportRequest } from "@/modules/support/problem-reports";

/** Pass a support request to another team. System administrators only; authorized before anything is read. */
type RouteContext = { params: Promise<{ reportId: string }> };

async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { user } = await getCurrentSession();
    if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
    if (user.globalRole !== "SYSTEM_ADMIN") {
      throw new AccessDeniedError("Only a system administrator can pass a support request on.", 403, "PERMISSION_DENIED");
    }
    const { reportId } = await context.params;
    const { team } = supportTeamInputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES).catch(() => ({})));
    if (!await passSupportRequest({ reportId, actorUserId: user.id, team })) {
      return Response.json({ error: "NOT_FOUND", message: "That request was not found." }, { status: 404 });
    }
    return Response.json({ id: reportId, team });
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_TEAM", message: "Choose who it is for." }, { status: 400 });
    logError("A support request could not be passed on", error);
    return Response.json({ error: "SUPPORT_PASS_FAILED", message: "It could not be passed on. Try again." }, { status: 500 });
  }
}

export const PATCH = withRequestContext(patchHandler);
