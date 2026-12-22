import { recordApiRead } from "@/modules/external-api/audit";
import { apiErrorResponse } from "@/modules/external-api/authenticate";
import { readApiEvent } from "@/modules/external-api/resources";
import { externalApiRoute } from "@/modules/external-api/route";

export const GET = externalApiRoute("events:read", async (_request, credential) => {
  const event = await readApiEvent(credential.eventId);
  if (!event) return apiErrorResponse(404, "NOT_FOUND", "Not found.");
  await recordApiRead(credential, "event");
  return Response.json({ data: event });
});
