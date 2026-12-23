import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { AccessDeniedError } from "@/modules/access/authorization";
import { readAsset } from "@/modules/events/asset-storage";
import { EventPhotoRequestError } from "@/modules/event-photos/errors";
import { EventPhotoError } from "@/modules/event-photos/processing";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

export const privatePhotoHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
};

export function photoJson(body: unknown, init?: ResponseInit) {
  return Response.json(body, { ...init, headers: { ...privatePhotoHeaders, ...init?.headers } });
}

/** A signed-in attendee on their own session, past any second sign-in step; the same bar as the attendee community. */
export async function photoAttendee() {
  const current = await getCurrentAttendee();
  if (current.via !== "attendee" || !current.account) {
    return { response: photoJson({ error: "UNAUTHENTICATED", message: "Sign in as an attendee to use event photos." }, { status: 401 }) };
  }
  const youthRefusal = youthSocialRefusal(current.account);
  if (youthRefusal) return { response: youthRefusal };
  if (await attendeeSignInStepPending()) {
    return { response: photoJson({ error: "SECOND_STEP_REQUIRED", message: "Finish signing in first." }, { status: 403 }) };
  }
  return { account: current.account };
}

export function eventPhotoApiError(error: unknown) {
  if (error instanceof z.ZodError) {
    return photoJson({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review the form and try again." }, { status: 400 });
  }
  if (error instanceof SyntaxError) {
    return photoJson({ error: "INVALID_REQUEST", message: "The request is not valid JSON." }, { status: 400 });
  }
  if (error instanceof AccessDeniedError) {
    return photoJson({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof EventPhotoRequestError) {
    return photoJson({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof EventPhotoError) {
    return photoJson({ error: error.code, message: error.message }, { status: error.code === "TOO_LARGE" ? 413 : 422 });
  }
  logError("Event photo request failed", error);
  return photoJson({ error: "EVENT_PHOTO_FAILED", message: "That did not work. Please try again." }, { status: 500 });
}

export function photoSize(request: Request) {
  return new URL(request.url).searchParams.get("size") === "thumb" ? "thumb" as const : "full" as const;
}

/** A stored photo, only ever served from an authorized route and never cached by anyone else. */
export async function photoFileResponse(storageKey: string) {
  const bytes = await readAsset(storageKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...privatePhotoHeaders,
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    },
  });
}
