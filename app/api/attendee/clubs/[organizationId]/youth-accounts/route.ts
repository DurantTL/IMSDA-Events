import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { youthApiError, youthJson } from "@/modules/youth-accounts/api-errors";
import { createYouthCode, revokeYouthCode, switchOffYouthAccountAsDirector } from "@/modules/youth-accounts/director";
import { YouthAccountError } from "@/modules/youth-accounts/errors";

const id = z.string().min(1).max(60);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("make-code"), rosterMemberId: id }).strict(),
  z.object({ action: z.literal("cancel-code"), rosterMemberId: id }).strict(),
  z.object({ action: z.literal("switch-off"), youthAccountId: id }).strict(),
]);

/** A director or deputy, for their own club's TLTs only. */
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
    else await switchOffYouthAccountAsDirector(organizationId, actor, input.youthAccountId);
    return youthJson({ ok: true });
  } catch (error) {
    if (error instanceof YouthAccountError || error instanceof z.ZodError) return youthApiError(error, "Managing a youth account");
    return rosterApiError(error, "Managing a youth account");
  }
}

export const POST = withRequestContext(postHandler);
