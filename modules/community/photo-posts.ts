import "server-only";

import type { Prisma } from "@prisma/client";

/**
 * Called just before a photo row is deleted, for any reason. Its post is deleted the way community posts are: it stays
 * as a marker with its replies and reports, but its text (the photo's description) goes with the photo. The uploader
 * deleting it reads as deleted by its author, anything else as removed; a post already hidden or deleted keeps that.
 * A post whose photo was never approved was never seen by anyone else, so it goes altogether.
 */
export async function retirePhotoPost(
  tx: Prisma.TransactionClient,
  photoId: string,
  by: { author: true } | { author: false; actorUserId?: string },
) {
  const post = await tx.communityPost.findUnique({
    where: { photoId },
    select: { id: true, status: true, authorDeletedAt: true, photo: { select: { status: true } } },
  });
  if (!post) return;
  if (post.photo?.status !== "APPROVED") {
    await tx.communityPost.delete({ where: { id: post.id } });
    return;
  }
  const now = new Date();
  const marker = post.status !== "PUBLISHED" || post.authorDeletedAt
    ? {}
    : by.author
      ? { authorDeletedAt: now }
      : { status: "REMOVED" as const, moderatedAt: now, moderatedByUserId: by.actorUserId ?? null };
  await tx.communityPost.update({ where: { id: post.id }, data: { body: "", pinnedAt: null, ...marker } });
}
