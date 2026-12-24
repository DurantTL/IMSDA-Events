import { after } from "next/server";
import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { checkYouthParentEmailRateLimit } from "@/modules/rate-limit/service";
import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";
import {
  createYouthCode,
  getRestartParentEmail,
  removeUnapprovedYouthAccount,
  restartYouthApproval,
  revokeYouthCode,
  switchOffYouthAccountAsDirector,
} from "@/modules/youth-accounts/director";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { YouthAccountError } from "@/modules/youth-accounts/errors";

const id = z.string().min(1).max(60);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("make-code"), rosterMemberId: id }).strict(),
  z.object({ action: z.literal("cancel-code"), rosterMemberId: id }).strict(),
  z.object({ action: z.literal("switch-off"), youthAccountId: id }).strict(),
  z.object({ action: z.literal("restart"), youthAccountId: id }).strict(),
  z.object({ action: z.literal("remove"), youthAccountId: id }).strict(),
]);

/** A director or deputy, for their own club's teens only. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "manageTeam");
    const actor = actorAttribution(access.actor);
    const input = schema.parse(await readJsonWithLimit(request, 1024));
    if (input.action === "make-code") return youthJson(await createYouthCode(organizationId, actor, input.rosterMemberId), { status: 201 });
    if (input.action === "cancel-code") await revokeYouthCode(organizationId, actor, input.rosterMemberId);
    else if (input.action === "switch-off") await switchOffYouthAccountAsDirector(organizationId, actor, input.youthAccountId);
    else if (input.action === "remove") await removeUnapprovedYouthAccount(organizationId, actor, input.youthAccountId);
    else {
      const recipient = await getRestartParentEmail(organizationId, input.youthAccountId);
      if (recipient && !(await checkYouthParentEmailRateLimit(canonicalEmail(recipient))).allowed) {
        return youthJson({ error: "RATE_LIMITED", message: "That address has had several emails today. Try again tomorrow." }, { status: 429 });
      }
      const messageId = await restartYouthApproval(organizationId, actor, input.youthAccountId);
      if (messageId) after(() => deliverClubFormSubmittedEmails([messageId]));
    }
    return youthJson({ ok: true });
  } catch (error) {
    if (error instanceof YouthAccountError || error instanceof z.ZodError) return youthApiError(error, "Managing a youth account");
    return rosterApiError(error, "Managing a youth account");
  }
}

export const POST = withRequestContext(postHandler);
