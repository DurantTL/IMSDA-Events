import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { chatApiError, chatJson, requireClubGroupsStaff } from "@/modules/club-chat/api";
import { staffChatActionSchema } from "@/modules/club-chat/domain";
import { getStaffChatGroup, performStaffChatAction } from "@/modules/club-chat/staff-repository";

type Context = { params: Promise<{ groupId: string }> };

async function getHandler(_request: Request, context: Context) {
  try {
    await requireClubGroupsStaff();
    return chatJson(await getStaffChatGroup((await context.params).groupId));
  } catch (error) {
    return chatApiError(error);
  }
}

async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubGroupsStaff();
    const input = staffChatActionSchema.parse(await request.json());
    const found = await performStaffChatAction((await context.params).groupId, input, user.id);
    return chatJson({ ok: true, ...found });
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
