import { getPrisma } from "@/lib/prisma";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireRosterAccess } from "@/modules/club-rosters/access";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { removeRosterMemberPhotoByDirector, saveRosterMemberPhoto, type MemberPhotoActor } from "@/modules/profile-photos/member-photos";
import { CLUB_MEMBER_PHOTO_CONSENT_VERSION } from "@/modules/profile-photos/member-photo-domain";
import { photoErrorResponse, readPhotoForm } from "@/modules/profile-photos/upload-request";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string }> };

async function actorOf(access: Awaited<ReturnType<typeof requireRosterAccess>>): Promise<{ actor: MemberPhotoActor; name: string }> {
  if (access.actor.kind === "ATTENDEE") {
    const account = await getPrisma().attendeeAccount.findUnique({ where: { id: access.actor.accountId }, select: { displayName: true } });
    return { actor: { kind: "account", accountId: access.actor.accountId }, name: account?.displayName ?? "" };
  }
  const user = await getPrisma().user.findUnique({ where: { id: access.actor.userId }, select: { displayName: true } });
  return { actor: { kind: "user", userId: access.actor.userId }, name: user?.displayName ?? "" };
}

/**
 * A club director or deputy adds or replaces the photo of an adult member who has no account (#1640). Off unless a system
 * administrator switched it on; adults and staff rows only (a youth or underage row is refused on the server); the form
 * must say the director read the consent wording version shown.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "manageTeam");
    const upload = await readPhotoForm(request);
    if ("response" in upload) return upload.response;
    if (upload.form.get("consent") !== CLUB_MEMBER_PHOTO_CONSENT_VERSION) {
      return Response.json({ error: "CONSENT_REQUIRED", message: "Confirm the consent statement before adding a photo." }, { status: 400 });
    }
    const { actor, name } = await actorOf(access);
    const saved = await saveRosterMemberPhoto(organizationId, memberId, upload.bytes, actor, name);
    return Response.json({ version: saved.version }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.name === "RosterAccessError") return rosterApiError(error, "Adding a member photo");
    return photoErrorResponse(error, "Adding a member photo");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "manageTeam");
    const { actor } = await actorOf(access);
    await removeRosterMemberPhotoByDirector(organizationId, memberId, actor);
    return Response.json({ removed: true });
  } catch (error) {
    if (error instanceof Error && error.name === "RosterAccessError") return rosterApiError(error, "Removing a member photo");
    return photoErrorResponse(error, "Removing a member photo");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
