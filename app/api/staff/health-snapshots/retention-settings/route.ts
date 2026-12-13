import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { healthApiError, healthJson, readHealthJson } from "@/modules/health-records/api";
import { requireSnapshotAdminViewer, updateRetentionSettings, viewRetentionSettings } from "@/modules/health-records/snapshot-access-repository";

// Values are checked by the repository (whole numbers within bounds), so a wrong type gets the same readable answer.
const bodySchema = z.object({ periods: z.record(z.string(), z.unknown()), loaded: z.record(z.string(), z.unknown()), reason: z.string().max(2000).optional() }).strict();

/** The health record retention periods (#2139). System administrators only; works with the health records switch off. */
async function getHandler() {
  try {
    const viewer = await requireSnapshotAdminViewer("VIEW_RETENTION_SETTINGS", null, { flagOptional: true });
    return healthJson({ periods: await viewRetentionSettings(viewer) });
  } catch (error) {
    return healthApiError(error, "Reading the health record retention periods");
  }
}

/** Saves the periods. Lowering one needs a typed reason. Audited with old and new values. */
async function putHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const viewer = await requireSnapshotAdminViewer("UPDATE_RETENTION_SETTINGS", null, { flagOptional: true });
    const body = bodySchema.parse(await readHealthJson(request));
    return healthJson({ ok: true, ...(await updateRetentionSettings(viewer, body)) });
  } catch (error) {
    return healthApiError(error, "Saving the health record retention periods");
  }
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);
