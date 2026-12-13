import { withRequestContext } from "@/lib/request-context";
import { authorizeGeneralInformationForms } from "@/modules/information-forms/access";
import { formRosterHandlers } from "@/modules/form-rosters/api";

const handlers = formRosterHandlers<Record<string, unknown>>(() => authorizeGeneralInformationForms());

export const GET = withRequestContext(async (request: Request) => handlers.list(request, {}));
export const POST = withRequestContext(async (request: Request) => handlers.create(request, {}));
