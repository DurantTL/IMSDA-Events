import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { saveAgreement } from "@/modules/club-chat/agreement";
import { chatApiError, chatJson, requireClubGroupsStaff } from "@/modules/club-chat/api";
import { saveAgreementSchema } from "@/modules/club-chat/domain";

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubGroupsStaff();
    const input = saveAgreementSchema.parse(await request.json());
    return chatJson(await saveAgreement(input, user.id));
  } catch (error) {
    return chatApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
