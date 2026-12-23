import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { DOCUMENT_LINK_EXPIRY_DAYS, MAX_MESSAGE_FILE_BYTES } from "@/modules/communications/message-file-rules";
import { createMessageFile, listInlineImages, MessageFileError } from "@/modules/communications/message-files";
import { findActiveMembership } from "@/modules/events/repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string }> };

/** A 10 MB file plus the multipart framing around it. */
const MAX_MESSAGE_UPLOAD_REQUEST_BYTES = MAX_MESSAGE_FILE_BYTES + 512 * 1024;

const purposeSchema =z.enum(["attachment", "inline-image"]);
/** Blank: attach the file. Otherwise the days a private link to it lasts (#178). */
const linkExpirySchema = z.enum(["", ...DOCUMENT_LINK_EXPIRY_DAYS.map(String)]);

function apiError(error: unknown, operation: string) {
  if (error instanceof MessageFileError) {
    return Response.json(
      { error: error.code, message: error.message },
      { status: error.code === "FILE_TOO_LARGE" ? 413 : error.code === "FILE_NOT_FOUND" ? 404 : error.code === "FILE_LIMIT_REACHED" || error.code === "FILE_QUOTA_REACHED" || error.code === "UPLOAD_EXPIRED" ? 409 : 400 },
    );
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  logError(`${operation} failed`, error);
  return Response.json(
    { error: "MESSAGE_FILE_FAILED", message: `${operation} could not be completed.` },
    { status: 500 },
  );
}

async function authorize(eventId: string) {
  return requirePermission(
    await getCurrentSession(),
    eventId,
    "MANAGE_COMMUNICATIONS",
    findActiveMembership,
  );
}

/** The images already uploaded for message bodies, for the editor's picker. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    await authorize(eventId);
    return Response.json({ images: await listInlineImages(eventId) });
  } catch (error) {
    return apiError(error, "Listing the message images");
  }
}

/** One file per request: a message attachment, or an image to place in a message body. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await authorize(eventId);
    // Refused on the declared size before the body is read: `formData()` would buffer the whole upload first.
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_MESSAGE_UPLOAD_REQUEST_BYTES) {
      return Response.json(
        { error: "FILE_TOO_LARGE", message: "That file is too large. Each attachment must be 10 MB or smaller." },
        { status: 413 },
      );
    }
    const formData = await readFormDataWithLimit(request, MAX_MESSAGE_UPLOAD_REQUEST_BYTES);
    if (!formData) {
      return Response.json(
        { error: "FILE_TOO_LARGE", message: "That file is too large. Each attachment must be 10 MB or smaller." },
        { status: 413 },
      );
    }
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return Response.json(
        { error: "FILE_REQUIRED", message: "Choose a file to upload." },
        { status: 400 },
      );
    }
    const purpose = purposeSchema.safeParse(formData.get("purpose") ?? "attachment");
    if (!purpose.success) {
      return Response.json(
        { error: "INVALID_PURPOSE", message: "Upload a file as an attachment or as a message image." },
        { status: 400 },
      );
    }
    const linkExpiry = linkExpirySchema.safeParse(formData.get("linkExpiryDays") ?? "");
    if (!linkExpiry.success) {
      return Response.json(
        { error: "INVALID_LINK_EXPIRY", message: "Choose how long the private link lasts." },
        { status: 400 },
      );
    }
    const record = await createMessageFile(eventId, file, access.user.id, purpose.data, undefined, {
      linkExpiryDays: linkExpiry.data ? Number(linkExpiry.data) : null,
    });
    return Response.json({ file: record }, { status: 201 });
  } catch (error) {
    return apiError(error, "Uploading the message file");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
