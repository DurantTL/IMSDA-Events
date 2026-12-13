import { ZodError } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { clubMessageApiError } from "@/modules/club-messages/api-errors";
import { DraftBodyError, draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

/**
 * Route answers for a club's block drafts (#2190): the draft errors keep their own wording and status, the club role
 * gate answers for access (another club reads as not found), and everything else is a plain failure. Never echoes the
 * request body or stored text.
 */
export function clubDraftApiError(error: unknown, action: string) {
  if (error instanceof MessageDraftError || error instanceof DraftBodyError || error instanceof ZodError || error instanceof AccessDeniedError) {
    return draftApiError(error, action);
  }
  return clubMessageApiError(error, action);
}
