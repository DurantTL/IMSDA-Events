import { withRequestContext } from "@/lib/request-context";
import { authorizeGeneralInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<Record<string, unknown>>(() => authorizeGeneralInformationForms());

export const DELETE = withRequestContext(async (request: Request, context: { params: Promise<{ rosterId: string, entryId: string }> }) => handlers.removeEntry(request, await context.params));
