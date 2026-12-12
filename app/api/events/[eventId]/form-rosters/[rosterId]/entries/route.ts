import { withRequestContext } from "@/lib/request-context";
import { authorizeEventInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<{ eventId: string }>(authorizeEventInformationForms);

export const POST = withRequestContext(async (request: Request, context: { params: Promise<{ eventId: string, rosterId: string }> }) => handlers.addEntries(request, await context.params));
