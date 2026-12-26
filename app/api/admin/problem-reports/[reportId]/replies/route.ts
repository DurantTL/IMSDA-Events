import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { supportReplyInputSchema } from "@/modules/support/problem-report-domain";
import { addTeamReply, refusedSupportCopy } from "@/modules/support/problem-reports";
import { supportScopeFor } from "@/modules/support/support-access";
import { sendSupportReplyEmail } from "@/modules/support/support-reply-email";

/** Reply to a support request and email the sender. A system administrator, or the team it is for; authorized before anything is read. */
type RouteContext = { params: Promise<{ reportId: string }> };

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { user } = await getCurrentSession();
    if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
    const scope = await supportScopeFor(user);
    if (!scope) throw new AccessDeniedError("You do not have access to support requests.", 403, "PERMISSION_DENIED");
    const { reportId } = await context.params;
    const input = supportReplyInputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES).catch(() => ({})));
    const refused = await refusedSupportCopy({ reportId, scope, copyTo: input.copyTo });
    if (refused) return Response.json({ error: "INVALID_REPLY", message: refused, field: "copyTo" }, { status: 400 });
    const saved = await addTeamReply({ reportId, actorUserId: user.id, scope, message: input.message, complete: input.complete ?? false, copyTo: input.copyTo });
    if (!saved) return Response.json({ error: "NOT_FOUND", message: "That request was not found." }, { status: 404 });
    const email = await sendSupportReplyEmail({
      reportId,
      replyId: saved.replyId,
      reference: saved.reference,
      reply: input.message,
      completed: saved.completed,
      recipient: saved.recipient,
      canReadOnline: saved.canReadOnline,
      youthCheck: saved.youthCheck,
      copyTo: saved.copyTo,
    });
    return Response.json({ id: saved.replyId, ...email, completed: saved.completed }, { status: 201 });
  } catch (error) {
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_REPLY", message: error.issues[0]?.message ?? "Check your reply.", field: error.issues[0]?.path[0] }, { status: 400 });
    logError("A support reply failed", error);
    return Response.json({ error: "SUPPORT_REPLY_FAILED", message: "The reply could not be sent. Try again." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
