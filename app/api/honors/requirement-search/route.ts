import { withRequestContext } from "@/lib/request-context";
import { honorApiError } from "@/modules/honors/api-errors";
import { requireHonorRequirementSearchAccess } from "@/modules/honors/requirement-search-access";
import { searchHonorRequirements } from "@/modules/requirements/repository";
import { requirementSearchWords } from "@/modules/requirements/search";

/**
 * Honors whose current requirement text mentions every word typed (#2112): up to 24 (a picker shows 8 of the ones it offers), each with a short snippet. For
 * the honor pickers, so only club leaders and honor catalog staff may ask; the check runs before anything is read.
 */
async function getHandler(request: Request) {
  try {
    await requireHonorRequirementSearchAccess();
    const words = requirementSearchWords(new URL(request.url).searchParams.get("q"));
    return Response.json({ matches: words ? await searchHonorRequirements(words) : [] });
  } catch (error) {
    return honorApiError(error, "Searching honor requirements");
  }
}

export const GET = withRequestContext(getHandler);
