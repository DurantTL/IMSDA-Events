import { AccessDeniedError } from "@/modules/access/authorization";
import { requirePersonAnonymizationPermission } from "@/modules/people/anonymization-access";
import { searchPeopleForAnonymization } from "@/modules/people/anonymization-staff";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" };

function json(body: unknown, init?: ResponseInit) {
  return Response.json(body, { ...init, headers: { ...privateHeaders, ...init?.headers } });
}

/**
 * Finds people for the anonymize screen (#1519). System administrators only. `?q=` is any name or email words; an empty
 * `q` lists the first people. Results are id, name, email and whether the person is already anonymized, and the search is
 * written to the identity read audit (ids and query length only) before they are returned.
 */
async function getHandler(request: Request) {
  try {
    const actor = await requirePersonAnonymizationPermission();
    const query = new URL(request.url).searchParams.get("q") ?? "";
    return json(await searchPeopleForAnonymization(actor.id, query));
  } catch (error) {
    if (error instanceof AccessDeniedError) return json({ error: error.code, message: error.message }, { status: error.status });
    logError("Searching people for anonymization failed", error);
    return json({ error: "REQUEST_FAILED", message: "The search could not be completed." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
