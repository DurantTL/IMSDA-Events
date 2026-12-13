import { withRequestContext } from "@/lib/request-context";
import { authorizeEventInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<{ eventId: string }>(authorizeEventInformationForms);

export const DELETE = withRequestContext(async (request: Request, context: { params: Promise<{ eventId: string, rosterId: string, entryId: string }> }) => handlers.removeEntry(request, await context.params));
