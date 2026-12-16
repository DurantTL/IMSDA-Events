import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { createMadeFormSample } from "@/modules/club-made-forms/samples";
import { requireClubsAdministration } from "@/modules/organizations/access";

/** A system administrator or Clubs Administrator adds a sample club-made form (#2099). The same form rules as a club's own form apply. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const admin = await requireClubsAdministration();
    const { sampleId } = await createMadeFormSample(admin, await readClubFormJson(request));
    return Response.json({ form: { id: sampleId } }, { status: 201, headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Adding a sample club-made form");
  }
}

export const POST = withRequestContext(postHandler);
