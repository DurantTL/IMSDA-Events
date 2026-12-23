import { z } from "zod";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clearRosterMatch } from "@/modules/youth-accounts/roster-match-clear";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/** "Not this child": system administrators only, like the youth accounts switch. */
const bodySchema = z.object({ accountId: z.string().min(1).max(64) }).strict();

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const { user } = await getCurrentSession();
  if (!user || user.globalRole !== "SYSTEM_ADMIN") {
    return Response.json({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can clear a match." }, { status: 403 });
  }
  try {
    const input = bodySchema.parse(await request.json());
    if (!(await clearRosterMatch(input.accountId, user.id))) {
      return Response.json({ error: "NOT_FOUND", message: "That account was not found, or was already cleared." }, { status: 404 });
    }
    return Response.json({ cleared: true });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_REQUEST", message: "Choose an account." }, { status: 400 });
    }
    logError("Clearing a youth roster match failed", error);
    return Response.json({ error: "CLEAR_FAILED", message: "The match could not be cleared." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
