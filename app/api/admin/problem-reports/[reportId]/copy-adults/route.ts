import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { listSupportCopyAdults } from "@/modules/support/problem-reports";
import { supportScopeFor } from "@/modules/support/support-access";

/** The adults a replier may copy on a youth director request. The same people who may answer it; authorized first. */
type RouteContext = { params: Promise<{ reportId: string }> };

async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { user } = await getCurrentSession();
    if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
    const scope = await supportScopeFor(user);
    if (!scope) throw new AccessDeniedError("You do not have access to support requests.", 403, "PERMISSION_DENIED");
    const { reportId } = await context.params;
    const list = await listSupportCopyAdults({ reportId, scope });
    if (!list) return Response.json({ error: "NOT_FOUND", message: "That request was not found." }, { status: 404 });
    return Response.json(list, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    logError("The adults for a support reply could not be listed", error);
    return Response.json({ error: "SUPPORT_COPY_ADULTS_FAILED", message: "The adults on file could not be loaded." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
