import { withRequestContext } from "@/lib/request-context";
import { logError } from "@/lib/logger";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { findMemberPhotoFile, removeMemberPhotoByStaff } from "@/modules/profile-photos/member-photos";
import type { MemberPhotoSubject } from "@/modules/profile-photos/member-photo-domain";
import { canViewMemberPhoto } from "@/modules/profile-photos/member-photo-viewing";

type RouteContext = { params: Promise<{ kind: string; id: string }> };

function notFound() {
  return Response.json({ error: "PHOTO_NOT_FOUND", message: "There is no photo here." }, { status: 404 });
}

async function subjectOf(context: RouteContext): Promise<MemberPhotoSubject | null> {
  const { kind, id } = await context.params;
  return kind === "account" || kind === "roster" ? { kind, id } : null;
}

/**
 * An adult's photo (#1640), for a signed-in viewer who already sees that person. No public URL. A viewer who may not see
 * the person gets the same answer as a person with no photo, so the route does not reveal who has one.
 */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const [{ user }, { account, via }] = await Promise.all([getCurrentSession(), getCurrentAttendee()]);
    const attendeeAccountId = account && via === "attendee" ? account.id : null;
    if (!user && !attendeeAccountId) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in to see photos." }, { status: 401 });
    const subject = await subjectOf(context);
    if (!subject) return notFound();
    if (!(await canViewMemberPhoto({ staff: user, attendeeAccountId }, subject))) return notFound();
    const size = new URL(request.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
    const storageKey = await findMemberPhotoFile(subject, size);
    if (!storageKey) return notFound();
    return await eventAssetResponse({ displayName: "profile-photo.webp", contentType: "image/webp", storageKey }, "inline");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return notFound();
    logError("Opening a member photo failed.", error);
    return Response.json({ error: "PHOTO_READ_FAILED", message: "The photo could not be opened." }, { status: 500 });
  }
}

/** A system administrator removes an inappropriate photo. Logged; the person is told on their profile. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { user } = await getCurrentSession();
    if (!user) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in first." }, { status: 401 });
    if (user.globalRole !== "SYSTEM_ADMIN") {
      return Response.json({ error: "FORBIDDEN", message: "Only a system administrator can remove someone else's photo." }, { status: 403 });
    }
    const subject = await subjectOf(context);
    if (!subject) return notFound();
    const removed = await removeMemberPhotoByStaff(subject, user.id);
    return removed ? Response.json({ removed: true }) : notFound();
  } catch (error) {
    logError("Removing a member photo failed.", error);
    return Response.json({ error: "PHOTO_REMOVE_FAILED", message: "The photo could not be removed. Please try again." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
export const DELETE = withRequestContext(deleteHandler);
