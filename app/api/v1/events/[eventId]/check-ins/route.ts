import { z } from "zod";
import { recordApiCheckInRefused } from "@/modules/external-api/audit";
import { apiErrorResponse } from "@/modules/external-api/authenticate";
import { checkInFromApi } from "@/modules/external-api/check-in";
import { externalApiListRoute } from "@/modules/external-api/list-route";
import { apiIdPattern, listApiCheckIns } from "@/modules/external-api/resources";
import { externalApiRoute } from "@/modules/external-api/route";
import { sealHealthSnapshotAfterCheckIn } from "@/modules/health-records/snapshot-hooks";

export const GET = externalApiListRoute("checkins:read", "check-ins", listApiCheckIns);

const bodySchema = z.strictObject({ attendeeId: z.string().regex(apiIdPattern) });
const maximumBodyBytes = 1_024;

const refusals = {
  NOT_FOUND: [404, "NOT_FOUND", "Not found."],
  EVENT_ARCHIVED: [409, "EVENT_ARCHIVED", "This event is closed to changes."],
  NEEDS_DESK: [409, "CHECK_IN_NEEDS_DESK", "This person needs to be checked in at the event's check-in desk."],
  RETRY: [409, "CHECK_IN_CONFLICT", "Something else changed this check-in at the same time. Send it again."],
} as const;

export const POST = externalApiRoute("checkins:write", async (request, credential) => {
  const invalid = () => apiErrorResponse(400, "INVALID_REQUEST", "Send JSON with an attendeeId and nothing else.");
  if (Number(request.headers.get("content-length") ?? 0) > maximumBodyBytes) return invalid();
  const raw = await request.text();
  if (Buffer.byteLength(raw) > maximumBodyBytes) return invalid();
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return invalid();
  }
  const input = bodySchema.safeParse(body);
  if (!input.success) return invalid();

  const result = await checkInFromApi(credential, input.data.attendeeId);
  if (!result.ok) {
    const [status, code, message] = refusals[result.reason];
    await recordApiCheckInRefused(credential, code);
    return apiErrorResponse(status, code, message);
  }
  // As at the desk (#924). It answers nothing, so none of it reaches the caller.
  await sealHealthSnapshotAfterCheckIn(credential.eventId, result.attendeeId);
  return Response.json(
    { data: { attendeeId: result.attendeeId, state: "CHECKED_IN", checkedInAt: result.checkedInAt, alreadyCheckedIn: result.alreadyCheckedIn } },
    { status: result.alreadyCheckedIn ? 200 : 201 },
  );
});
