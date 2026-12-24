import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { handleClubFormFileRequest } from "@/modules/club-forms/file-route";

type RouteContext = { params: Promise<{ organizationId: string; fileId: string }> };

/** The club's director or deputy opens a file on one of the club's forms (#2361). */
async function handler(request: Request, context: RouteContext, issue: boolean) {
  const { organizationId, fileId } = await context.params;
  return handleClubFormFileRequest(request, { fileId, issue, viewer: () => requireClubLeaderViewer(organizationId) });
}

async function getHandler(request: Request, context: RouteContext) {
  return handler(request, context, false);
}

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  return handler(request, context, true);
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
