import { withRequestContext } from "@/lib/request-context";
import { authorizeGeneralInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<Record<string, unknown>>(() => authorizeGeneralInformationForms());

export const GET = withRequestContext(async (request: Request, context: { params: Promise<{ rosterId: string }> }) => handlers.get(request, await context.params));
export const DELETE = withRequestContext(async (request: Request, context: { params: Promise<{ rosterId: string }> }) => handlers.remove(request, await context.params));
