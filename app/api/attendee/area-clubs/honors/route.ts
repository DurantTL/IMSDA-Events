import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { honorApiError } from "@/modules/honors/api-errors";
import { createCustomHonor } from "@/modules/honors/repository";
import { customHonorInputSchema } from "@/modules/honors/schemas";
import { currentAreaCoordinator } from "@/modules/organizations/area-coordinators";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * An Area Coordinator adds a custom honor (Caleb, 2026-12-14), with their own account only: staff acting as a coordinator
 * change nothing here (#1788) and add honors on the Honor catalog page instead. The honor is always CUSTOM: it can be
 * recorded for any club and printed on certificates, and it never goes on a patch order.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const account = await currentAreaCoordinator();
    if (!account) return Response.json({ message: "Not found." }, { status: 404, headers: privateHeaders });
    const input = customHonorInputSchema.parse(await request.json());
    const honor = await createCustomHonor(input, { accountId: account.id });
    return Response.json({ honor }, { status: 201, headers: privateHeaders });
  } catch (error) {
    return honorApiError(error, "Adding a custom honor");
  }
}

export const POST = withRequestContext(postHandler);
