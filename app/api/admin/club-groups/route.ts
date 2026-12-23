import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { currentAgreement } from "@/modules/club-chat/agreement";
import { chatApiError, chatJson, requireClubGroupsStaff } from "@/modules/club-chat/api";
import { createGroupSchema } from "@/modules/club-chat/domain";
import { createChatGroup, listOpenChatReports, listPendingChatRequests, listStaffChatGroups } from "@/modules/club-chat/staff-repository";

async function getHandler() {
  try {
    await requireClubGroupsStaff();
    const [groups, reports, requests, agreement] = await Promise.all([listStaffChatGroups(), listOpenChatReports(), listPendingChatRequests(), currentAgreement()]);
    return chatJson({ groups, reports, requests, agreement });
  } catch (error) {
    return chatApiError(error);
  }
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubGroupsStaff();
    const input = createGroupSchema.parse(await request.json());
    return chatJson(await createChatGroup(input, user.id), 201);
  } catch (error) {
    return chatApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
