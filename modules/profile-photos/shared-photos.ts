import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { registrationMinorPersonIds } from "@/modules/background-checks/repository";
import { matchPeopleByEmailAndName } from "@/modules/event-adults/repository";
import { loadPersonTrees } from "@/modules/people/person-tree";
import { canRosterMemberHavePhoto } from "@/modules/profile-photos/member-photo-domain";
import { MemberPhotoError } from "@/modules/profile-photos/member-photos";
import { isMinorYouth } from "@/modules/youth-accounts/gate";
import { allAccountNames, rosterMatchedMinorAccountIds } from "@/modules/youth-accounts/roster-match";

/**
 * Showing an account's own photo to other members (event communities and club groups). Opt-in and off by default.
 * Callers decide, under their own rules, that the viewer already sees the person's name; this module decides only
 * whether that person's photo may go with it. Every read asks again, so turning it off or removing the photo counts at
 * once. Photos a club director added and staff photos are never shared this way.
 */

export type Owner = { id: string; email: string; displayName: string; firstName: string | null; lastName: string | null };

export const ownerSelect = { id: true, email: true, displayName: true, firstName: true, lastName: true } as const;

/**
 * The adult rule for anything an account may show about itself to other members (its photo here, community badges in
 * modules/community/points.ts). Of these accounts, the ones that are adults by everything held: no youth account, no under-18 roster row or
 * registration for the person, and no roster match as a minor. The number of
 * queries does not grow with the number of accounts, because this runs on every chat refresh.
 */
export async function adultSharers(owners: Owner[], now: Date): Promise<Set<string>> {
  if (owners.length === 0) return new Set();
  const prisma = getPrisma();
  const ids = owners.map((owner) => owner.id);
  const [youth, links] = await Promise.all([
    prisma.youthAccount.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, sealedBirthDate: true } }),
    prisma.attendeeAccountPersonLink.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, personId: true } }),
  ]);
  const refused = new Set(youth.filter((row) => isMinorYouth(row, now)).map((row) => row.accountId));

  // Whose records stand for each account: the linked people, or else the same email and name together.
  const seeds = new Map<string, string[]>();
  for (const link of links) seeds.set(link.accountId, [...(seeds.get(link.accountId) ?? []), link.personId]);
  const linked = new Set(seeds.keys());
  const unlinked = owners.filter((owner) => !linked.has(owner.id));
  const names = await allAccountNames(prisma, unlinked);
  const matches = await matchPeopleByEmailAndName(prisma, unlinked.map((owner) => ({ ...owner, pastNames: names.get(owner.id) })));
  for (const [accountId, personIds] of matches) seeds.set(accountId, personIds);
  const trees = await loadPersonTrees(prisma, [...new Set([...seeds.values()].flat())]);
  const peopleOf = new Map(ids.map((id) => [id, [...new Set((seeds.get(id) ?? []).flatMap((personId) => [...trees.get(personId)!]))]]));
  const everyone = [...new Set([...peopleOf.values()].flat())];

  const [rosterRows, registrationMinors, matched] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: { personId: { in: everyone }, status: "ACTIVE", removedAt: null },
      select: { personId: true, attendeeType: true, reportedAge: true },
    }),
    registrationMinorPersonIds(everyone, now),
    // Also while youth accounts are switched off. A staff "not this child" and the other exemptions still apply.
    rosterMatchedMinorAccountIds(prisma, owners, now),
  ]);
  const youthPeople = new Set(rosterRows.filter((row) => !canRosterMemberHavePhoto(row)).map((row) => row.personId));
  return new Set(ids.filter((id) => !refused.has(id)
    && !matched.has(id)
    && !(peopleOf.get(id) ?? []).some((personId) => registrationMinors.has(personId) || youthPeople.has(personId))));
}

async function mayShare(account: Owner, now: Date) {
  return (await adultSharers([account], now)).has(account.id);
}

/** Of these accounts, those whose photo other members may see now, each with its photo's upload time. */
export async function sharedPhotoVersions(accountIds: readonly string[], now = new Date()): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return result;
  const owners = await getPrisma().attendeeAccount.findMany({
    where: {
      id: { in: ids },
      showPhotoToMembers: true,
      status: "ACTIVE",
      disabledAt: null,
      memberProfilePhoto: { is: { thumbStorageKey: { not: null }, uploadedAt: { not: null } } },
    },
    select: { ...ownerSelect, memberProfilePhoto: { select: { uploadedAt: true } } },
  });
  const withPhoto = owners.filter((owner) => owner.memberProfilePhoto?.uploadedAt);
  const adults = await adultSharers(withPhoto, now);
  for (const owner of withPhoto) {
    const uploadedAt = owner.memberProfilePhoto?.uploadedAt;
    if (uploadedAt && adults.has(owner.id)) result.set(owner.id, uploadedAt.getTime());
  }
  return result;
}

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/** The one answer for "nothing to show here", whatever the reason, so no one can tell whether a photo exists. */
export function noSharedPhoto() {
  return Response.json({ error: "PHOTO_NOT_FOUND", message: "There is no photo here." }, { status: 404, headers: privateHeaders });
}

/** The small square of an account a route has already found to be visible to its viewer. */
export async function sharedPhotoResponse(accountId: string | null) {
  if (!accountId || !(await sharedPhotoVersions([accountId])).has(accountId)) return noSharedPhoto();
  const row = await getPrisma().memberProfilePhoto.findUnique({ where: { attendeeAccountId: accountId }, select: { thumbStorageKey: true } });
  if (!row?.thumbStorageKey) return noSharedPhoto();
  try {
    const response = await eventAssetResponse({ displayName: "profile-photo.webp", contentType: "image/webp", storageKey: row.thumbStorageKey }, "inline");
    response.headers.set("Cache-Control", privateHeaders["Cache-Control"]);
    return response;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return noSharedPhoto();
    throw error;
  }
}

/** The profile page's choice: null when this account is not offered it. */
export async function getPhotoSharing(accountId: string): Promise<boolean | null> {
  const account = await getPrisma().attendeeAccount.findUnique({ where: { id: accountId }, select: { ...ownerSelect, showPhotoToMembers: true } });
  if (!account || !(await mayShare(account, new Date()))) return null;
  return account.showPhotoToMembers;
}

/** Turns the choice on or off. Turning off always works; turning on needs an adult account with its own photo. */
export async function setPhotoSharing(accountId: string, on: boolean) {
  const prisma = getPrisma();
  if (on) {
    const account = await prisma.attendeeAccount.findUnique({ where: { id: accountId }, select: ownerSelect });
    if (!account || !(await mayShare(account, new Date()))) throw new MemberPhotoError("NOT_ADULT", "Photos can only be shown for adults.");
  }
  await prisma.$transaction(async (tx) => {
    if (on) {
      // A removal locks this row too, so whichever comes second sees the other: the choice never outlives the photo.
      const [photo] = await tx.$queryRaw<{ thumbStorageKey: string | null }[]>`SELECT "thumbStorageKey" FROM "MemberProfilePhoto" WHERE "attendeeAccountId" = ${accountId} FOR UPDATE`;
      if (!photo?.thumbStorageKey) throw new MemberPhotoError("NOT_FOUND", "Add a profile photo first.");
    }
    await tx.attendeeAccount.updateMany({ where: { id: accountId }, data: { showPhotoToMembers: on } });
    await writeAuditLog({
      action: "MEMBER_PHOTO_SHARING_CHANGED",
      entityType: "AttendeeAccount",
      entityId: accountId,
      summary: on ? "An account chose to show its photo to other members." : "An account stopped showing its photo to other members.",
      metadata: { on, actorAttendeeAccountId: accountId },
    }, tx);
  });
}
