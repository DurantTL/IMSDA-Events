import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { handleClubFormFileRequest } from "@/modules/club-forms/file-route";
import { requireSystemAdministrator } from "@/modules/organizations/access";

type RouteContext = { params: Promise<{ fileId: string }> };

/** A system administrator opens a file on a submitted club form (#2361). Other conference staff can't. */
async function handler(request: Request, context: RouteContext, issue: boolean) {
  const { fileId } = await context.params;
  return handleClubFormFileRequest(request, {
    fileId,
    issue,
    viewer: async () => {
      const admin = await requireSystemAdministrator();
      return { kind: "STAFF", userId: admin.id, systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
    },
  });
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
