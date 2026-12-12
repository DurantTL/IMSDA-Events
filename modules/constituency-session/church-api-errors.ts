import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { ChurchSubmissionError } from "@/modules/constituency-session/church-repository";

const noStore = { "Cache-Control": "no-store" };

/** The JSON the church submission routes answer a failure with. Falls back to the constituency routes' own answers. */
export function churchApiError(error: unknown, action: string) {
  if (error instanceof ChurchSubmissionError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  return constituencyApiError(error, action);
}
