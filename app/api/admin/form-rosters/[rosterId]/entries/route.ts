import { withRequestContext } from "@/lib/request-context";
import { authorizeGeneralInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<Record<string, unknown>>(() => authorizeGeneralInformationForms());

export const POST = withRequestContext(async (request: Request, context: { params: Promise<{ rosterId: string }> }) => handlers.addEntries(request, await context.params));
