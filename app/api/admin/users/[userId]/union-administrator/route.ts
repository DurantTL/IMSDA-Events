import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { UnionAdministratorError, setUnionAdministrator } from "@/modules/access/union-administrator";
import { requireSystemAdministrator } from "@/modules/organizations/access";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { withRequestContext } from "@/lib/request-context";

/**
 * A system administrator gives (PUT) or takes away (DELETE) the Union Admin
 * role (#2365). Audited. Nobody else can, a Union Admin included. A removal
 * applies on the person's next request.
 */
type RouteContext = { params: Promise<{ userId: string }> };

async function change(request: Request, context: RouteContext, on: boolean) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireSystemAdministrator("Only a system administrator can change who is a Union Admin.");
    const { userId } = await context.params;
    await setUnionAdministrator(userId, on, actor.id);
    return Response.json({ userId, unionAdministrator: on }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status });
    }
    if (error instanceof UnionAdministratorError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.code === "NOT_A_UNION_COPY" ? 409 : 404 });
    }
    logError("Changing the Union Admin role failed", error);
    return Response.json({ error: "UNION_ADMINISTRATOR_UPDATE_FAILED", message: "That role could not be changed." }, { status: 500 });
  }
}

export const PUT = withRequestContext((request: Request, context: RouteContext) => change(request, context, true));
export const DELETE = withRequestContext((request: Request, context: RouteContext) => change(request, context, false));
