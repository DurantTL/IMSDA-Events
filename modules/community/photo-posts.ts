import "server-only";

import type { Prisma } from "@prisma/client";

/**
 * Called just before a photo row is deleted, for any reason. Its post goes with its text (the photo's description).
 * With no reply and no report there is nothing to keep, so the post is deleted outright; so is a post whose photo was
 * never approved, which nobody else ever saw. Otherwise it stays as a marker with them: deleted by its author when the
 * uploader deleted the photo, "no longer available" at the end of the photo's keeping period, and removed for anything
 * else. A post already hidden or deleted keeps that.
 */
export async function retirePhotoPost(
  tx: Prisma.TransactionClient,
  photoId: string,
  by: "AUTHOR" | "EXPIRY" | "REMOVAL",
  actorUserId?: string,
) {
  // The row is held until the photo is gone: a reply or report being written finishes first and is then counted, and
  // moderation waits and sees the emptied post.
  await tx.$queryRaw`SELECT "id" FROM "CommunityPost" WHERE "photoId" = ${photoId} FOR UPDATE`;
  const post = await tx.communityPost.findUnique({
    where: { photoId },
    select: { id: true, status: true, authorDeletedAt: true, photo: { select: { status: true } } },
  });
  if (!post) return;
  if (post.photo?.status !== "APPROVED") {
    await tx.communityPost.delete({ where: { id: post.id } });
    return;
  }
  const empty = await tx.communityPost.deleteMany({ where: { id: post.id, replies: { none: {} }, reports: { none: {} } } });
  if (empty.count > 0) return;
  const now = new Date();
  const marker = post.status !== "PUBLISHED" || post.authorDeletedAt
    ? {}
    : by === "AUTHOR"
      ? { authorDeletedAt: now }
      : by === "EXPIRY"
        ? { status: "REMOVED" as const, photoExpiredAt: now }
        : { status: "REMOVED" as const, moderatedAt: now, moderatedByUserId: actorUserId ?? null };
  await tx.communityPost.update({ where: { id: post.id }, data: { body: "", pinnedAt: null, ...marker } });
}
