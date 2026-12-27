/**
 * Proves attendee event photos (#314, docs/decisions/0023) against a real PostgreSQL database and a temporary storage
 * directory (no network, fictitious rows):
 *
 * - with the module off nothing can be uploaded, seen or asked;
 * - a stored photo carries no location or other metadata, and a refused upload stores nothing;
 * - only registered attendees see a photo, and only after staff approve it; a takedown request hides it at once;
 * - a known under-18 account cannot upload, and one person can share at most 20 photos for an event;
 * - permission is asked only on a family registration, is append-only, and withdrawing it hides photos for re-check;
 * - nobody under 18 gives a yes for themself, a stale page cannot turn a No into a yes, and cancelling or
 *   substituting a child with a yes withdraws it;
 * - failed file clean-up is retried and files no row points to are swept;
 * - photos and files go when the uploader is anonymized, 90 days after the event, and with the event;
 * - community polls and @mentions (same community) keep their visibility, one-vote and removal rules.
 *
 *   npm run test:event-photos
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { recentEventPhotos } from "../modules/event-photos/domain";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-event-photos-synthetic-key-not-a-secret");
fillBlankSyntheticEnv("APP_BASE_URL", "http://localhost:3000");

const prisma = new PrismaClient();
const P = `ep314_${randomUUID().slice(0, 8)}`;
const DAY = 24 * 60 * 60 * 1000;
const ids = { staff: `${P}_staff`, event: `${P}_event`, admin: `${P}_admin` };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function refused(work: () => Promise<unknown>, code: string, label: string) {
  try {
    await work();
  } catch (error) {
    const actual = (error as { code?: string }).code ?? (error as Error).message;
    assert(actual === code, `${label}: expected ${code}, got ${actual}`);
    return;
  }
  throw new Error(`FAILED: ${label}: expected ${code}, but it succeeded`);
}

async function main() {
  const storage = await mkdtemp(path.join(tmpdir(), "event-photos-"));
  process.env.ASSET_STORAGE_DIR = storage;
  const repo = await import("@/modules/event-photos/repository");
  const consent = await import("@/modules/event-photos/consent");
  const { anonymizePerson } = await import("@/modules/people/anonymization");
  const { deleteEvent } = await import("@/modules/events/deletion-repository");
  const files = async () => (await readdir(path.join(storage, "event-photos")).catch(() => [] as string[])).length;

  const startsAt = new Date(Date.now() + 30 * DAY);
  await prisma.user.create({ data: { id: ids.staff, email: `${P}-staff@example.test`, displayName: "Sample Staff" } });
  await prisma.user.create({ data: { id: ids.admin, email: `${P}-admin@example.test`, displayName: "Sample Admin", globalRole: "SYSTEM_ADMIN" } });
  await prisma.event.create({
    data: { id: ids.event, slug: P, name: `Sample Photo Weekend ${P}`, startsAt, endsAt: new Date(startsAt.getTime() + 2 * DAY), isPublished: true },
  });

  async function family(key: string, children: Array<{ first: string; age: number }>) {
    const email = `${P}-${key}@example.test`;
    const account = await prisma.attendeeAccount.create({
      data: { id: `${P}_${key}`, email, displayName: `Sample ${key}`, status: "ACTIVE", emailVerifiedAt: new Date() },
      select: { id: true, displayName: true },
    });
    const holder = await prisma.person.create({ data: { id: `${P}_person_${key}`, firstName: "Sample", lastName: key, normalizedEmail: email } });
    const registration = await prisma.registration.create({
      data: {
        id: `${P}_reg_${key}`, eventId: ids.event, accountHolderPersonId: holder.id, confirmationCode: `${P}-${key}`,
        status: "CONFIRMED", totalAmount: 0, contactSnapshot: { email },
      },
    });
    await prisma.registrationAttendee.create({
      data: { id: `${P}_att_${key}`, eventId: ids.event, registrationId: registration.id, personId: holder.id, attendeeType: "Adult", profileSnapshot: {}, formResponses: { age: "40" } },
    });
    const childIds: string[] = [];
    for (const child of children) {
      const person = await prisma.person.create({ data: { firstName: child.first, lastName: key } });
      const attendee = await prisma.registrationAttendee.create({
        data: { eventId: ids.event, registrationId: registration.id, personId: person.id, attendeeType: "Child", profileSnapshot: {}, formResponses: { age: String(child.age) } },
      });
      childIds.push(attendee.id);
    }
    return { account: { id: account.id, verifiedEmail: email, displayName: account.displayName }, registrationId: registration.id, personId: holder.id, childIds };
  }

  const parent = await family("parent", [{ first: "Avery", age: 9 }]);
  const other = await family("other", []);
  const teen = await family("teen", []);
  await prisma.registrationAttendee.update({ where: { id: `${P}_att_teen` }, data: { formResponses: { age: "15" } } });
  const stranger = { id: `${P}_stranger`, verifiedEmail: `${P}-stranger@example.test`, displayName: "Sample Stranger" };
  await prisma.attendeeAccount.create({ data: { id: stranger.id, email: stranger.verifiedEmail, displayName: stranger.displayName, status: "ACTIVE", emailVerifiedAt: new Date() }, select: { id: true } });

  const withGps = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#336699" } })
    .jpeg()
    .withExif({ IFD0: { Copyright: "synthetic-owner-marker" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "41/1 0/1 0/1" } })
    .toBuffer();
  assert((await sharp(withGps).metadata()).exif, "the synthetic upload starts with metadata");
  const fields = { childrenShown: "NONE" as const, caption: "Sample caption", adultConfirmed: "yes" as const };

  // Module off.
  await refused(() => repo.uploadEventPhoto(parent.account, ids.event, fields, withGps), "NOT_FOUND", "upload with the module off");
  assert((await repo.getAttendeePhotoPage(parent.account, P)) === null, "no photo page with the module off");
  assert((await repo.getStaffEventPhotos(ids.event)) === null, "no staff queue with the module off");
  assert((await consent.getPhotoPermissionView(ids.event, [parent.registrationId])).children.length === 0, "no question with the module off");
  await prisma.eventModule.create({ data: { eventId: ids.event, moduleKey: "event-photos" } });

  // Upload rules and metadata.
  await refused(() => repo.uploadEventPhoto(stranger, ids.event, fields, withGps), "NOT_FOUND", "upload without a registration");
  await refused(() => repo.uploadEventPhoto(teen.account, ids.event, fields, withGps), "UNDER_18", "upload by a known minor");
  await refused(() => repo.uploadEventPhoto(parent.account, ids.event, fields, Buffer.from("%PDF-1.7 not a photo")), "UNREADABLE", "upload of a non-photo");
  await refused(() => repo.uploadEventPhoto(parent.account, ids.event, fields, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40)])), "UNREADABLE", "upload of a broken photo");
  assert((await files()) === 0, "a refused upload stores no file");
  const first = await repo.uploadEventPhoto(parent.account, ids.event, fields, withGps);
  const stored = await prisma.eventPhoto.findUniqueOrThrow({ where: { id: first.id } });
  for (const key of [stored.storageKey!, stored.thumbStorageKey!]) {
    const bytes = await readFile(path.join(storage, key));
    const metadata = await sharp(bytes).metadata();
    assert(metadata.format === "webp" && !metadata.exif && !metadata.xmp, "a stored photo is a fresh WebP with no metadata");
    assert(!bytes.includes("synthetic-owner-marker"), "no owner text survives");
  }

  // Community posts that carry a photo follow the same visibility.
  async function verifyCommunityPosts() {
    const community = await import("@/modules/community/repository");
    const author = await family("author", []);
    const reader = await family("reader", []);
    await prisma.eventCommunitySettings.create({
      data: { eventId: ids.event, isEnabled: true, conductText: "Be kind to everyone at this synthetic event, please." },
    });
    for (const person of [author, reader]) await community.acceptCommunityConduct(person.account, ids.event);
    await community.updateCommunityNotifications(reader.account, ids.event, "ALL");
    await community.updateCommunityNotifications(author.account, ids.event, "ALL");
    const shared = { ...fields, caption: "Sunset marker words", shareToCommunity: "yes" as const };
    const feed = async (who: typeof author) => (await community.getAttendeeCommunityPostPage(who.account, ids.event)).posts;
    const inbox = async (who: typeof author) => (await community.getAttendeeCommunity(who.account, P))!.notifications.length;
    const unread = async (who: typeof author) => (await community.getAttendeeCommunitySummary(who.account, P))!.unreadCount;
    const found = async (who: typeof author) => (await community.searchAttendeeCommunityPosts(who.account, ids.event, "marker")).length;

    await prisma.eventCommunitySettings.update({ where: { eventId: ids.event }, data: { allowNewPosts: false } });
    const before = await files();
    await refused(() => repo.uploadEventPhoto(author.account, ids.event, shared, withGps), "COMMUNITY_POSTS_DISABLED", "sharing while posts are paused");
    assert((await files()) === before, "a refused share stores no file");
    await prisma.eventCommunitySettings.update({ where: { eventId: ids.event }, data: { allowNewPosts: true } });
    await prisma.communityParticipation.updateMany({ where: { accountId: author.account.id }, data: { acceptedConductVersion: null } });
    await refused(() => repo.uploadEventPhoto(author.account, ids.event, shared, withGps), "COMMUNITY_CONDUCT_REQUIRED", "sharing before the agreement");
    await community.acceptCommunityConduct(author.account, ids.event);

    const plain = await repo.uploadEventPhoto(author.account, ids.event, fields, withGps);
    assert((await prisma.communityPost.count({ where: { photoId: plain.id } })) === 0, "the photos page makes no post");
    await repo.deleteOwnEventPhoto(author.account, ids.event, plain.id);

    const photo = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    const post = await prisma.communityPost.findUniqueOrThrow({ where: { photoId: photo.id } });
    const hiddenFromReader = async (when: string) => {
      assert((await feed(reader)).length === 0, `${when}: no post in another feed`);
      assert((await found(reader)) === 0 && (await found(author)) === 0, `${when}: not in search`);
      assert((await inbox(reader)) === 0 && (await unread(reader)) === 0, `${when}: no notification or unread count`);
      assert((await community.getStaffCommunityPreview(ids.event))!.posts.length === 0, `${when}: not in the staff preview`);
      await refused(() => community.setCommunityAmen(reader.account, ids.event, { postId: post.id, amen: true }), "COMMUNITY_POST_NOT_FOUND", `${when}: no Amen`);
      await refused(() => community.createCommunityPost(reader.account, ids.event, { body: "A reply", parentId: post.id }), "COMMUNITY_POST_NOT_FOUND", `${when}: no reply`);
      await refused(() => community.reportCommunityPost(reader.account, ids.event, { postId: post.id, reason: "OTHER" }), "COMMUNITY_POST_NOT_FOUND", `${when}: no report`);
    };
    const own = async () => (await feed(author))[0];
    await hiddenFromReader("waiting");
    assert((await own())?.photo?.state === "WAITING", "the author sees the waiting post");
    await refused(() => community.editCommunityPost(author.account, ids.event, { postId: post.id, body: "Changed words" }), "COMMUNITY_POST_NOT_EDITABLE", "a photo post is not edited");
    await refused(() => community.deleteCommunityPost(author.account, ids.event, { postId: post.id }), "COMMUNITY_POST_NOT_EDITABLE", "a photo post is not deleted alone");
    assert((await community.getStaffCommunity(ids.event))!.posts.find((item) => item.id === post.id)?.photo?.state === "WAITING", "staff moderation says it waits");

    await community.createCommunityPost(reader.account, ids.event, { body: "An earlier text post" });
    await prisma.communityNotification.deleteMany({ where: { recipientAccountId: author.account.id } });
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: photo.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    assert((await feed(reader))[0]!.id === post.id, "the post takes its place at approval, above what was posted while it waited");
    assert((await inbox(reader)) === 1 && (await unread(reader)) === 1, "approval tells people who asked for all activity");
    await community.setCommunityAmen(reader.account, ids.event, { postId: post.id, amen: true });
    await community.createCommunityPost(reader.account, ids.event, { body: "A marker reply", parentId: post.id });
    assert((await own())!.amenCount === 1 && (await own())!.replies.length === 1, "Amen and reply show once approved");
    assert((await found(reader)) === 2 && (await unread(author)) === 1, "found in search and the author is told of the reply");

    const goneForReader = async (when: string, authorState: string) => {
      assert((await feed(reader)).every((item) => item.id !== post.id), `${when}: the post leaves other feeds`);
      assert((await found(reader)) === 0 && (await found(author)) === 0, `${when}: post and replies leave search`);
      assert((await inbox(reader)) === 0 && (await unread(author)) === 0 && (await inbox(author)) === 0, `${when}: notifications leave`);
      assert((await community.getStaffCommunityPreview(ids.event))!.posts.every((item) => item.id !== post.id), `${when}: not in the preview`);
      await refused(() => community.setCommunityAmen(reader.account, ids.event, { postId: post.id, amen: false }), "COMMUNITY_POST_NOT_FOUND", `${when}: no Amen change`);
      const mine = (await feed(author)).find((item) => item.id === post.id);
      assert(mine?.photo?.state === authorState && mine.replies.length === 0 && mine.amenCount === 0, `${when}: the author sees only their marked post`);
    };
    await repo.requestEventPhotoTakedown(reader.account, ids.event, photo.id, { reason: "OTHER" });
    await goneForReader("taken down", "HIDDEN");
    const request = (await repo.getStaffEventPhotos(ids.event))!.takedowns[0]!.takedowns[0]!.id;
    await repo.dismissEventPhotoTakedown(ids.event, ids.staff, request);
    assert((await own())!.replies.length === 1, "everything returns when the request is dismissed");
    await prisma.eventPhoto.update({ where: { id: photo.id }, data: { recheckRequiredAt: new Date() } });
    await goneForReader("waiting for a re-check", "HIDDEN");
    await prisma.eventPhoto.update({ where: { id: photo.id }, data: { recheckRequiredAt: null } });

    await prisma.eventModule.deleteMany({ where: { eventId: ids.event, moduleKey: "event-photos" } });
    assert((await feed(author)).every((item) => item.id !== post.id) && (await feed(reader)).every((item) => item.id !== post.id), "module off hides photo posts from everyone");
    assert((await found(reader)) === 0 && (await unread(author)) === 0, "module off hides search and counts");
    await prisma.eventModule.create({ data: { eventId: ids.event, moduleKey: "event-photos" } });

    // Moderation hiding the post takes the photo out of the community's recent photos, not the photos page.
    const inStrip = async () => recentEventPhotos((await repo.getAttendeePhotoPage(reader.account, P))!, await community.moderatedPhotoIds(ids.event)).some((item) => item.id === photo.id);
    assert(await inStrip(), "an approved photo is in the strip");
    for (const status of ["HIDDEN", "REMOVED"] as const) {
      await community.moderateCommunityPost(ids.event, ids.staff, { postId: post.id, status });
      assert(!(await inStrip()), `${status}: the photo leaves the strip`);
      assert((await repo.getAttendeePhotoPage(reader.account, P))!.shared.some((item) => item.id === photo.id), `${status}: still on the photos page`);
    }
    await community.moderateCommunityPost(ids.event, ids.staff, { postId: post.id, status: "PUBLISHED" });
    await community.reportCommunityPost(reader.account, ids.event, { postId: post.id, reason: "OTHER" });

    const retired = async (id: string, label: string) => {
      const row = await prisma.communityPost.findUniqueOrThrow({ where: { id }, include: { replies: true, reports: true } });
      assert(row.body === "" && row.photoId === null, `${label}: the post keeps no photo or text`);
      return row;
    };
    await repo.deleteOwnEventPhoto(author.account, ids.event, photo.id);
    const gone = await retired(post.id, "uploader delete");
    assert(gone.authorDeletedAt && gone.replies.length === 1 && gone.reports.length === 1, "it reads as deleted by its author and keeps replies and reports");
    assert((await feed(reader)).find((item) => item.id === post.id)?.replies.length === 1, "others still see the reply");
    await refused(() => community.moderateCommunityPost(ids.event, ids.staff, { postId: post.id, status: "PUBLISHED" }), "COMMUNITY_POST_NOT_EDITABLE", "nothing to show again");

    const lone = await repo.uploadEventPhoto(author.account, ids.event, { ...shared, caption: "" }, withGps);
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: lone.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    const lonePost = (await prisma.communityPost.findUniqueOrThrow({ where: { photoId: lone.id } })).id;
    assert((await community.getAttendeeCommunity(reader.account, P))!.notifications.some((item) => item.postId === lonePost && item.excerpt === "Shared a photo"), "a photo with no description still says something");
    await repo.deleteOwnEventPhoto(author.account, ids.event, lone.id);
    assert((await prisma.communityPost.count({ where: { id: lonePost } })) === 0, "a post with no reply or report goes altogether");

    // A reply still being written when the photo is deleted is waited for and kept, not cascaded away with the post.
    const raced = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: raced.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    const racedPost = (await prisma.communityPost.findUniqueOrThrow({ where: { photoId: raced.id } })).id;
    let written = () => {};
    const replyWritten = new Promise<void>((resolve) => { written = resolve; });
    const replying = prisma.$transaction(async (tx) => {
      await tx.communityPost.create({ data: { eventId: ids.event, authorAccountId: reader.account.id, parentId: racedPost, body: "A raced reply" } });
      written();
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }, { timeout: 10_000 });
    await replyWritten;
    await Promise.all([replying, repo.deleteOwnEventPhoto(author.account, ids.event, raced.id)]);
    assert((await retired(racedPost, "raced reply")).replies.length === 1, "the reply written during the delete is kept");

    const waiting = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    await repo.deleteOwnEventPhoto(author.account, ids.event, waiting.id);
    assert((await prisma.communityPost.count({ where: { eventId: ids.event, body: shared.caption } })) === 0, "a never-approved post goes altogether");

    const second = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    await repo.rejectEventPhoto(ids.event, ids.staff, second.id);
    assert((await prisma.communityPost.count({ where: { photoId: second.id } })) === 0, "a photo not approved takes its post");
    const third = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: third.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    const thirdPost = (await prisma.communityPost.findUniqueOrThrow({ where: { photoId: third.id } })).id;
    await community.createCommunityPost(reader.account, ids.event, { body: "Kept reply", parentId: thirdPost });
    await repo.removeEventPhoto(ids.event, ids.staff, third.id);
    assert((await retired(thirdPost, "staff removal")).status === "REMOVED", "a removed photo leaves a removed post");
    const aged = await repo.uploadEventPhoto(reader.account, ids.event, shared, withGps);
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: aged.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    const agedPost = (await prisma.communityPost.findUniqueOrThrow({ where: { photoId: aged.id } })).id;
    await community.createCommunityPost(author.account, ids.event, { body: "Kept reply", parentId: agedPost });
    const ends = await prisma.event.findUniqueOrThrow({ where: { id: ids.event }, select: { startsAt: true, endsAt: true } });
    await prisma.event.update({ where: { id: ids.event }, data: { startsAt: new Date(Date.now() - 102 * DAY), endsAt: new Date(Date.now() - 100 * DAY) } });
    await repo.deleteExpiredEventPhotos();
    await prisma.event.update({ where: { id: ids.event }, data: ends });
    assert((await retired(agedPost, "photo clean-up")).photoExpiredAt, "the clean-up marks the photo as no longer available");
    assert((await feed(reader)).find((item) => item.id === agedPost)?.body === "This photo is no longer available.", "the post says so");
    const fourth = await repo.uploadEventPhoto(author.account, ids.event, shared, withGps);
    await repo.approveEventPhoto(ids.event, ids.staff, { photoId: fourth.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
    const fourthPost = (await prisma.communityPost.findUniqueOrThrow({ where: { photoId: fourth.id } })).id;
    await community.createCommunityPost(reader.account, ids.event, { body: "A reply that stays", parentId: fourthPost });
    await anonymizePerson({ personId: author.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 9" });
    assert((await retired(fourthPost, "anonymization")).replies.length === 1, "anonymizing the uploader keeps others' replies");
    await prisma.communityPost.deleteMany({ where: { eventId: ids.event } });
  }

  // Community polls and @mentions, against the real tables (the community is on from the photo posts above).
  async function verifyPollsAndMentions() {
    const community = await import("@/modules/community/repository");
    const asker = await family("asker", []);
    const voter = await family("voter", []);
    const lurker = await family("lurker", []);
    for (const person of [asker, voter, lurker]) await community.acceptCommunityConduct(person.account, ids.event);
    const feed = async (who: typeof asker) => (await community.getAttendeeCommunityPostPage(who.account, ids.event)).posts;
    const suggestions = async (who: typeof asker, query = "") => (await community.getCommunityMentionSuggestions(who.account, ids.event, query)).map((person) => person.name);
    const notices = async (postId: string) => (await prisma.communityPost.findUniqueOrThrow({ where: { id: postId } })).mentionNoticeCount;
    const mentionsOf = async (who: typeof asker) => prisma.communityNotification.count({ where: { recipientAccountId: who.account.id, kind: "MENTION" } });

    assert(!(await suggestions(asker)).includes("Sample voter"), "someone who has not posted is never suggested");
    const hello = await community.createCommunityPost(voter.account, ids.event, { body: "Hello from the voter" });
    assert((await suggestions(asker, "vot")).includes("Sample voter") && !(await suggestions(voter)).includes("Sample voter"), "a visible author is suggested, never the writer");

    const poll = await community.createCommunityPost(asker.account, ids.event, {
      body: "Which time, @Sample voter and @Sample lurker?",
      poll: { options: ["Morning", "Evening"] },
      mentionRefs: [hello.id],
    });
    assert((await prisma.communityMention.count({ where: { postId: poll.id } })) === 1, "only a visible author is stored as mentioned");
    assert((await mentionsOf(voter)) === 1 && (await mentionsOf(lurker)) === 0, "only the mentioned author is told");
    const seenBy = async (who: typeof asker) => (await feed(who)).find((item) => item.id === poll.id)!;
    assert((await seenBy(voter)).mentions.join() === "Sample voter", "the mention is highlighted");
    assert((await seenBy(voter)).poll!.totalVotes === null && (await seenBy(asker)).poll!.totalVotes === 0, "results are hidden until a vote, except from the author");
    const [morning, evening] = (await seenBy(voter)).poll!.options.map((option) => option.id);
    await community.setCommunityPollVote(voter.account, ids.event, { postId: poll.id, optionId: morning! });
    const changed = await community.setCommunityPollVote(voter.account, ids.event, { postId: poll.id, optionId: evening! });
    assert(changed!.totalVotes === 1 && changed!.options[1]!.votes === 1 && changed!.myOptionId === evening, "one vote, which can change");
    await refused(() => community.editCommunityPost(asker.account, ids.event, { postId: poll.id, body: "A different question" }), "COMMUNITY_POLL_LOCKED", "a poll is never edited");
    const taken = await community.setCommunityPollVote(voter.account, ids.event, { postId: poll.id, optionId: null });
    assert(taken!.totalVotes === null && taken!.myOptionId === null, "a vote can be taken back");
    const note = await community.createCommunityPost(asker.account, ids.event, { body: "See you, @Sample voter", mentionRefs: [hello.id] });
    assert((await notices(note.id)) === 1 && (await mentionsOf(voter)) === 2, "the post counts its notice");
    await community.editCommunityPost(asker.account, ids.event, { postId: note.id, body: "See you all" });
    assert((await mentionsOf(voter)) === 1, "dropping a name removes its unread notice");
    assert((await prisma.communityNotification.count({ where: { postId: note.id, recipientAccountId: voter.account.id, kind: "NEW_POST" } })) === 0, "no new post notice for someone who did not ask for all activity");
    await community.editCommunityPost(asker.account, ids.event, { postId: note.id, body: "See you, @Sample voter", mentionRefs: [hello.id] });
    assert((await notices(note.id)) === 2 && (await mentionsOf(voter)) === 2, "and each notice sent counts towards five");

    // An option of another poll is refused, in the service and by the foreign key.
    const second = await community.createCommunityPost(asker.account, ids.event, { body: "Second poll", poll: { options: ["One", "Two"] } });
    await refused(() => community.setCommunityPollVote(voter.account, ids.event, { postId: second.id, optionId: morning! }), "COMMUNITY_POST_NOT_FOUND", "another poll's option");
    await refused(() => prisma.communityPollVote.create({ data: { postId: second.id, optionId: morning!, accountId: voter.account.id } }), "P2003", "the database keeps a vote with its poll");

    await community.setCommunityPollVote(voter.account, ids.event, { postId: poll.id, optionId: morning! });
    await community.moderateCommunityPost(ids.event, ids.staff, { postId: poll.id, status: "HIDDEN" });
    assert((await seenBy(voter)).poll === null, "a hidden post hides its poll");
    await refused(() => community.setCommunityPollVote(voter.account, ids.event, { postId: poll.id, optionId: evening! }), "COMMUNITY_POST_NOT_FOUND", "no vote on a hidden post");
    const staff = (await community.getStaffCommunity(ids.event))!.posts.find((item) => item.id === poll.id)!;
    assert(JSON.stringify(staff.poll) === JSON.stringify([{ text: "Morning", votes: 1 }, { text: "Evening", votes: 0 }]), "staff see options and counts only");
    await community.moderateCommunityPost(ids.event, ids.staff, { postId: poll.id, status: "PUBLISHED" });

    await community.setCommunityPollVote(voter.account, ids.event, { postId: second.id, optionId: (await feed(voter)).find((item) => item.id === second.id)!.poll!.options[0]!.id });
    await anonymizePerson({ personId: voter.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 11" });
    assert((await prisma.communityPollVote.count({ where: { accountId: voter.account.id } })) === 0, "anonymizing deletes the person's votes");
    assert((await prisma.communityMention.count({ where: { accountId: voter.account.id } })) === 0, "and the mentions of them");
    assert((await prisma.communityPost.count({ where: { id: hello.id } })) === 1, "their posts follow the community's own rules");

    await community.setCommunityPollVote(lurker.account, ids.event, { postId: poll.id, optionId: morning! });
    await community.deleteCommunityPost(asker.account, ids.event, { postId: poll.id });
    assert((await prisma.communityPollOption.count({ where: { postId: poll.id } })) === 0 && (await prisma.communityPollVote.count({ where: { postId: poll.id } })) === 0, "deleting removes the poll and votes");
    await community.setCommunityPollVote(lurker.account, ids.event, { postId: second.id, optionId: (await feed(lurker)).find((item) => item.id === second.id)!.poll!.options[0]!.id });
    await community.reportCommunityPost(lurker.account, ids.event, { postId: second.id, reason: "OTHER" });
    await community.deleteCommunityPost(asker.account, ids.event, { postId: second.id });
    assert((await prisma.communityPollOption.count({ where: { postId: second.id } })) === 2 && (await prisma.communityPollVote.count({ where: { postId: second.id } })) === 0, "a reported poll keeps its options for staff, without votes");

    await community.pruneExpiredCommunityContent(new Date(Date.now() + 1000 * DAY));
    assert((await prisma.communityPollOption.count({ where: { post: { eventId: ids.event } } })) === 0 && (await prisma.communityPost.count({ where: { eventId: ids.event } })) === 0, "retention removes it all");
  }

  // Visibility. The community shows the same page's photos (recentEventPhotos).
  const inCommunity = async () => recentEventPhotos((await repo.getAttendeePhotoPage(other.account, P))!).some((photo) => photo.id === first.id);
  assert(!(await inCommunity()), "a pending photo is not in another attendee's community");
  await refused(() => repo.attendeePhotoFile(other.account, ids.event, first.id, "full"), "NOT_FOUND", "a pending photo is not shown to others");
  await repo.attendeePhotoFile(parent.account, ids.event, first.id, "thumb");
  const seen = async () => (await repo.getStaffEventPhotos(ids.event))!.withdrawalsSeen;
  await repo.approveEventPhoto(ids.event, ids.staff, { photoId: first.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
  await repo.attendeePhotoFile(other.account, ids.event, first.id, "full");
  assert(await inCommunity(), "an approved photo is in the community");
  await refused(() => repo.attendeePhotoFile(stranger, ids.event, first.id, "full"), "NOT_FOUND", "an unregistered account sees nothing");
  await refused(() => repo.deleteOwnEventPhoto(other.account, ids.event, first.id), "NOT_FOUND", "nobody else can delete it as the uploader");

  // Takedown.
  await repo.requestEventPhotoTakedown(other.account, ids.event, first.id, { reason: "COPYRIGHT", detail: "synthetic" });
  await refused(() => repo.attendeePhotoFile(other.account, ids.event, first.id, "full"), "NOT_FOUND", "a takedown request hides the photo at once");
  assert(!(await inCommunity()), "a taken-down photo leaves the community");
  const queue = await repo.getStaffEventPhotos(ids.event);
  assert(queue?.takedowns.length === 1, "staff see the request");
  await repo.dismissEventPhotoTakedown(ids.event, ids.staff, queue.takedowns[0]!.takedowns[0]!.id);
  await repo.attendeePhotoFile(other.account, ids.event, first.id, "full");
  await repo.requestEventPhotoTakedown(other.account, ids.event, first.id, { reason: "OTHER" });
  await refused(() => repo.requestEventPhotoTakedown(other.account, ids.event, first.id, { reason: "OTHER" }), "ALREADY_REQUESTED", "one open request per person per photo");
  const again = await repo.getStaffEventPhotos(ids.event);
  assert(again?.takedowns.length === 1, "a person can ask again after staff dismissed their request");
  await repo.dismissEventPhotoTakedown(ids.event, ids.staff, again.takedowns[0]!.takedowns[0]!.id);

  // Permission.
  const view = await consent.getPhotoPermissionView(ids.event, [parent.registrationId]);
  assert(view.children.length === 1 && view.children[0]!.answer === null, "only the child is asked about");
  const childId = parent.childIds[0]!;
  const latestAnswerId = async (attendeeId: string) =>
    (await prisma.eventPhotoConsent.findFirst({ where: { attendeeId }, orderBy: [{ answeredAt: "desc" }, { id: "desc" }] }))?.id ?? null;
  const say = async (family_: { registrationId: string; account: { id: string; verifiedEmail: string } }, attendeeId: string, granted: boolean, previousAnswerId?: string | null) =>
    consent.answerPhotoPermission({
      eventId: ids.event,
      registrationIds: [family_.registrationId],
      wordingVersion: 1,
      answers: { [attendeeId]: { granted, previousAnswerId: previousAnswerId === undefined ? await latestAnswerId(attendeeId) : previousAnswerId } },
      actor: { account: family_.account },
    });
  const answer = (granted: boolean) => say(parent, childId, granted);
  await refused(() => say(other, childId, true), "NOT_FOUND", "another family cannot answer for this child");
  await answer(true);
  assert((await consent.permittedChildren(ids.event)).length === 1, "staff see the child with a yes");

  const children = await repo.uploadEventPhoto(other.account, ids.event, { ...fields, childrenShown: "OTHERS" }, withGps);
  const approveChildren = async (withdrawalsSeen?: number) => repo.approveEventPhoto(ids.event, ids.staff, {
    photoId: children.id, childrenConfirmed: true, withdrawalsSeen: withdrawalsSeen ?? (await seen()),
  });
  await refused(async () => repo.approveEventPhoto(ids.event, ids.staff, { photoId: children.id, childrenConfirmed: false, withdrawalsSeen: await seen() }), "CHILDREN_NOT_CONFIRMED", "children need staff confirmation");
  const before = await seen();
  await approveChildren(before);
  const oldYes = await latestAnswerId(childId);
  await answer(false);
  await refused(() => repo.attendeePhotoFile(parent.account, ids.event, children.id, "full"), "NOT_FOUND", "a withdrawal hides photos with other children");
  await repo.attendeePhotoFile(other.account, ids.event, first.id, "full");
  await refused(() => approveChildren(before), "PERMISSIONS_CHANGED", "an old permission list cannot approve");
  await approveChildren();
  await repo.attendeePhotoFile(parent.account, ids.event, children.id, "full");
  for (const stale of [null, oldYes]) {
    await refused(() => say(parent, childId, true, stale), "PERMISSIONS_CHANGED", "a stale page cannot turn a No into a yes");
  }
  const history = await prisma.eventPhotoConsent.findMany({ where: { eventId: ids.event } });
  assert(history.length === 2, "each answer is its own row, and a refused one adds none");
  await prisma.eventPhotoConsent.update({ where: { id: history[0]!.id }, data: { granted: true } })
    .then(() => { throw new Error("FAILED: a permission row could be changed"); }, () => undefined);

  // Cancelling, or giving the seat to someone else, withdraws a yes.
  const hiddenFromOthers = () => refused(() => repo.attendeePhotoFile(parent.account, ids.event, children.id, "full"), "NOT_FOUND", "an ended registration hides the photo");
  await answer(true);
  await prisma.registration.update({ where: { id: parent.registrationId }, data: { status: "CANCELLED" } });
  const recheck = await repo.getStaffEventPhotos(ids.event);
  assert(recheck?.recheck.some((photo) => photo.id === children.id), "a cancellation sends the photo back to staff");
  await answer(false);
  assert((await prisma.eventPhotoConsent.count({ where: { eventId: ids.event, registrationEnded: true, granted: false } })) === 1, "the withdrawal is recorded once");
  await approveChildren();
  await repo.attendeePhotoFile(other.account, ids.event, children.id, "full");
  assert((await repo.getStaffEventPhotos(ids.event))!.recheck.length === 0, "a photo approved again stays approved");
  await prisma.registration.update({ where: { id: parent.registrationId }, data: { status: "CONFIRMED" } });
  await answer(true);
  const substitute = await prisma.person.create({ data: { firstName: "Blair", lastName: "parent" } });
  const seatHolder = (await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: childId } })).personId;
  await prisma.registrationAttendee.update({ where: { id: childId }, data: { personId: substitute.id } });
  await hiddenFromOthers();
  await approveChildren();
  await prisma.registrationAttendee.update({ where: { id: childId }, data: { personId: seatHolder } });

  // Nobody under 18 says yes for themself, from a private link or an account.
  const solo = await family("solo", []);
  await prisma.registrationAttendee.update({ where: { id: `${P}_att_solo` }, data: { formResponses: { age: "15" } } });
  const lead = await family("lead", [{ first: "Casey", age: 8 }]);
  await prisma.registrationAttendee.update({ where: { id: `${P}_att_lead` }, data: { formResponses: { age: "16" } } });
  const unknownAge = await family("unknown", []);
  await prisma.registrationAttendee.update({ where: { id: `${P}_att_unknown` }, data: { formResponses: {} } });
  for (const [who, attendeeId] of [[solo, `${P}_att_solo`], [lead, lead.childIds[0]!], [unknownAge, `${P}_att_unknown`]] as const) {
    assert((await consent.getPhotoPermissionView(ids.event, [who.registrationId])).children.length === 0, "the question is not offered");
    for (const actor of [{ privateLink: true as const }, { account: who.account }]) {
      await refused(() => consent.answerPhotoPermission({
        eventId: ids.event, registrationIds: [who.registrationId], wordingVersion: 1,
        answers: { [attendeeId]: { granted: true, previousAnswerId: null } }, actor,
      }), "NOT_FOUND", "no yes for yourself or from a contact under 18");
    }
  }
  assert((await prisma.eventPhotoConsent.count({ where: { registrationId: { in: [solo.registrationId, lead.registrationId, unknownAge.registrationId] } } })) === 0, "no answer was stored");

  // Rejection deletes files.
  const toReject = await repo.uploadEventPhoto(other.account, ids.event, fields, withGps);
  const beforeReject = await files();
  await repo.rejectEventPhoto(ids.event, ids.staff, toReject.id);
  assert((await files()) === beforeReject - 2, "a photo that is not approved loses its files");

  // Per-person limit (rejected photos do not count).
  const have = await prisma.eventPhoto.count({ where: { uploaderAccountId: other.account.id, status: { not: "REJECTED" } } });
  for (let index = have; index < 20; index += 1) await repo.uploadEventPhoto(other.account, ids.event, fields, withGps);
  await refused(() => repo.uploadEventPhoto(other.account, ids.event, fields, withGps), "LIMIT_REACHED", "the 21st photo");

  // Own delete.
  await repo.deleteOwnEventPhoto(other.account, ids.event, toReject.id);

  // Anonymization removes that person's photos and files.
  await anonymizePerson({ personId: other.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 1" });
  assert((await prisma.eventPhoto.count({ where: { uploaderAccountId: other.account.id } })) === 0, "anonymized uploader's rows are gone");
  assert((await files()) === 2, "only the parent's two files remain");

  // Retention: nothing before 90 days after the event, everything after.
  const endsAt = startsAt.getTime() + 2 * DAY;
  // The sweep covers every event, so the checks count this event's rows only.
  const mine = () => prisma.eventPhoto.count({ where: { eventId: ids.event } });
  await repo.deleteExpiredEventPhotos(new Date(endsAt + 89 * DAY));
  assert((await mine()) === 1, "kept for 90 days");
  await repo.deleteExpiredEventPhotos(new Date(endsAt + 91 * DAY));
  assert((await mine()) === 0, "deleted after 90 days");
  assert((await files()) === 0, "retention deletes the files");

  // Anonymizing a contact whose account address is not on their person record, with a clean-up that fails once.
  const altEmail = `${P}-alt@example.test`;
  const alt = await family("alt", []);
  await prisma.registration.update({ where: { id: alt.registrationId }, data: { contactSnapshot: { email: altEmail } } });
  await prisma.attendeeAccount.update({ where: { id: alt.account.id }, data: { email: altEmail } });
  const altAccount = { ...alt.account, verifiedEmail: altEmail };
  const theirs = await repo.uploadEventPhoto(altAccount, ids.event, fields, withGps);
  const theirRow = await prisma.eventPhoto.findUniqueOrThrow({ where: { id: theirs.id } });
  const blocked = path.join(storage, theirRow.storageKey!);
  await rm(blocked);
  await mkdir(blocked);
  await anonymizePerson({ personId: alt.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 2" });
  assert((await prisma.eventPhoto.count({ where: { id: theirs.id, removalRequiredAt: { not: null } } })) === 1, "a failed clean-up keeps the photo marked");
  await refused(() => repo.attendeePhotoFile(altAccount, ids.event, theirs.id, "full"), "NOT_FOUND", "a marked photo is hidden");
  await rm(blocked, { recursive: true });
  await repo.deleteExpiredEventPhotos();
  assert((await mine()) === 0 && (await files()) === 0, "the sweep finishes the clean-up");

  // Files no row points to are swept once they are a day old.
  const orphan = path.join(storage, "event-photos", "orphan.webp");
  await writeFile(orphan, "synthetic");
  await repo.deleteExpiredEventPhotos();
  assert((await files()) === 1, "a new unreferenced file is left alone");
  const old = new Date(Date.now() - 2 * DAY);
  await utimes(orphan, old, old);
  await repo.deleteExpiredEventPhotos();
  assert((await files()) === 0, "an old unreferenced file is deleted");

  // Anonymizing a registration holder leaves alone the accounts that are someone else's.
  const holder = await family("holder", []);
  const spouse = await family("spouse", []);
  const linkedOne = await family("linked", []);
  const staffLinked = await family("stafflinked", []);
  const helper = await family("helper", []);
  const elsewhere = await repo.uploadEventPhoto(helper.account, ids.event, fields, withGps);
  const forHolder = await repo.uploadEventPhoto(helper.account, ids.event, fields, withGps);
  await prisma.eventPhoto.update({ where: { id: forHolder.id }, data: { uploaderRegistrationIds: [holder.registrationId] } });
  // The helper's account is not at the address of any person record.
  await prisma.person.update({ where: { id: helper.personId }, data: { normalizedEmail: null } });
  const spared = [];
  for (const who of [spouse, linkedOne, staffLinked]) {
    const photo = await repo.uploadEventPhoto(who.account, ids.event, fields, withGps);
    await prisma.eventPhoto.update({ where: { id: photo.id }, data: { uploaderRegistrationIds: [holder.registrationId] } });
    spared.push(photo.id);
  }
  await prisma.registration.update({ where: { id: holder.registrationId }, data: { contactSnapshot: { email: spouse.account.verifiedEmail } } });
  await prisma.person.update({ where: { id: linkedOne.personId }, data: { normalizedEmail: null } });
  await prisma.attendeeAccountPersonLink.create({
    data: { accountId: linkedOne.account.id, personId: linkedOne.personId, provenance: "STAFF_ACTION", actorUserId: ids.admin, evidenceReference: "synthetic" },
  });
  await prisma.person.update({ where: { id: staffLinked.personId }, data: { normalizedEmail: null } });
  const linkedStaff = await prisma.user.create({
    data: { email: `${P}-linkedstaff@example.test`, displayName: "Sample Linked", attendeeAccountId: staffLinked.account.id },
  });
  await prisma.userPersonLink.create({
    data: { userId: linkedStaff.id, personId: staffLinked.personId, provenance: "STAFF_ACTION", actorUserId: ids.admin, evidenceReference: "synthetic" },
  });
  await anonymizePerson({ personId: holder.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 3" });
  const left = new Set((await prisma.eventPhoto.findMany({ where: { eventId: ids.event }, select: { id: true } })).map((photo) => photo.id));
  assert(spared.every((id) => left.has(id)), "another person's account keeps its photos");
  assert(left.has(elsewhere.id) && !left.has(forHolder.id), "an account reached through a registration loses only those uploads");
  for (const [who, id] of [[helper, elsewhere.id], [spouse, spared[0]!], [linkedOne, spared[1]!], [staffLinked, spared[2]!]] as const) {
    await repo.deleteOwnEventPhoto(who.account, ids.event, id);
  }

  // A child's person record can carry a parent's address; anonymizing the child leaves that parent's photos.
  const carried = await family("carried", []);
  const kept = await repo.uploadEventPhoto(carried.account, ids.event, fields, withGps);
  await prisma.person.update({ where: { id: carried.personId }, data: { firstName: "Gale", lastName: "Child" } });
  await prisma.registration.update({
    where: { id: carried.registrationId },
    data: { contactSnapshot: { email: carried.account.verifiedEmail, firstName: "Sample", lastName: "Parent" } },
  });
  await anonymizePerson({ personId: carried.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 5" });
  assert((await prisma.eventPhoto.count({ where: { id: kept.id, removalRequiredAt: null } })) === 1, "a parent's photo is kept when the address is named for them");
  await repo.deleteOwnEventPhoto(carried.account, ids.event, kept.id);

  // A child who is anonymized no longer has a yes; several endings are recorded at once.
  const pair = await family("pair", [{ first: "Emery", age: 7 }, { first: "Finley", age: 10 }]);
  for (const attendeeId of pair.childIds) await say(pair, attendeeId, true);
  const withPair = await repo.uploadEventPhoto(parent.account, ids.event, { ...fields, childrenShown: "OTHERS" }, withGps);
  const approvePair = async () => repo.approveEventPhoto(ids.event, ids.staff, { photoId: withPair.id, childrenConfirmed: true, withdrawalsSeen: await seen() });
  const needsRecheck = async () => (await repo.getStaffEventPhotos(ids.event))!.recheck.some((photo) => photo.id === withPair.id);
  await approvePair();
  // A save that also names a child who is no longer listed is refused, but the No in it is kept.
  await refused(() => consent.answerPhotoPermission({
    eventId: ids.event, registrationIds: [pair.registrationId], wordingVersion: 1, actor: { account: pair.account },
    answers: { "no-longer-listed": { granted: true, previousAnswerId: null }, [pair.childIds[1]!]: { granted: false, previousAnswerId: null } },
  }), "NOT_FOUND", "an unlisted child is refused");
  const lastAnswer = await prisma.eventPhotoConsent.findFirstOrThrow({ where: { attendeeId: pair.childIds[1]! }, orderBy: { answeredAt: "desc" } });
  assert(lastAnswer.granted === false, "the No in a refused save is kept");
  await say(pair, pair.childIds[1]!, true);
  await approvePair();
  const emery = await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: pair.childIds[0]! } });
  await anonymizePerson({ personId: emery.personId, approvedByUserId: ids.admin, approvalReference: "synthetic request 4" });
  assert(await needsRecheck(), "anonymizing a child with a yes hides the photo");
  assert((await prisma.eventPhotoConsent.count({ where: { attendeeId: emery.id, granted: false, registrationEnded: true } })) === 1, "the No is recorded");
  await approvePair();

  // A refused or stale yes does not lose the No sent with it.
  const finley = pair.childIds[1]!;
  await refused(async () => consent.answerPhotoPermission({
    eventId: ids.event, registrationIds: [pair.registrationId], wordingVersion: 1, actor: { privateLink: true },
    answers: { [emery.id]: { granted: true, previousAnswerId: null }, [finley]: { granted: false, previousAnswerId: await latestAnswerId(finley) } },
  }), "UNDER_18", "a yes for an anonymized child");
  assert((await prisma.eventPhotoConsent.findFirstOrThrow({ where: { attendeeId: finley }, orderBy: { answeredAt: "desc" } })).granted === false, "the No is kept");
  assert(await needsRecheck(), "the kept No hides the photo");
  const gale = await family("gale", [{ first: "Gray", age: 6 }, { first: "Harper", age: 8 }]);
  await say(gale, gale.childIds[1]!, true);
  await refused(async () => consent.answerPhotoPermission({
    eventId: ids.event, registrationIds: [gale.registrationId], wordingVersion: 1, actor: { account: gale.account },
    answers: { [gale.childIds[0]!]: { granted: true, previousAnswerId: "out-of-date" }, [gale.childIds[1]!]: { granted: false, previousAnswerId: await latestAnswerId(gale.childIds[1]!) } },
  }), "PERMISSIONS_CHANGED", "a stale yes");
  assert((await prisma.eventPhotoConsent.findFirstOrThrow({ where: { attendeeId: gale.childIds[1]! }, orderBy: { answeredAt: "desc" } })).granted === false, "the No sent with a stale yes is kept");
  assert((await prisma.eventPhotoConsent.count({ where: { attendeeId: gale.childIds[0]! } })) === 0, "the stale yes is not stored");
  await repo.deleteOwnEventPhoto(parent.account, ids.event, withPair.id);

  // An under-18 attendee whose own address is the account's blocks uploading; a child a parent typed it for does not.
  const typed = await family("typed", [{ first: "Indy", age: 12 }]);
  await prisma.person.update({ where: { id: typed.personId }, data: { normalizedEmail: null } });
  await prisma.registration.update({ where: { id: typed.registrationId }, data: { contactSnapshot: { email: typed.account.verifiedEmail } } });
  await prisma.registrationAttendee.delete({ where: { id: `${P}_att_typed` } });
  await prisma.registrationAttendee.update({ where: { id: typed.childIds[0]! }, data: { formResponses: { age: "12", email: typed.account.verifiedEmail } } });
  assert((await consent.getPhotoPermissionView(ids.event, [typed.registrationId])).children.length === 1, "a child with a parent's typed address is still asked about");
  const typedPhoto = await repo.uploadEventPhoto(typed.account, ids.event, fields, withGps);
  await repo.deleteOwnEventPhoto(typed.account, ids.event, typedPhoto.id);

  const young = await family("young", [{ first: "Sam", age: 14 }]);
  await prisma.person.update({ where: { id: young.personId }, data: { normalizedEmail: null } });
  await prisma.registration.update({ where: { id: young.registrationId }, data: { contactSnapshot: { email: young.account.verifiedEmail } } });
  await prisma.registrationAttendee.delete({ where: { id: `${P}_att_young` } });
  await prisma.registrationAttendee.update({ where: { id: young.childIds[0]! }, data: { formResponses: { age: "14", email: young.account.verifiedEmail } } });
  assert((await consent.getPhotoPermissionView(ids.event, [young.registrationId])).children.length === 0, "nobody is asked about themself");
  await refused(() => repo.uploadEventPhoto(young.account, ids.event, fields, withGps), "UNDER_18", "upload where the address is an under-18 attendee's own");

  await verifyCommunityPosts();
  await verifyPollsAndMentions();

  // Event deletion removes files too.
  await repo.uploadEventPhoto(parent.account, ids.event, fields, withGps);
  assert((await files()) === 2, "a new photo is stored");
  // Only an event with nothing attached can be deleted, so the synthetic registrations go first.
  await prisma.registrationAttendee.deleteMany({ where: { eventId: ids.event } });
  await prisma.registration.deleteMany({ where: { eventId: ids.event } });
  await deleteEvent({ eventId: ids.event, actor: { userId: ids.admin, globalRole: "SYSTEM_ADMIN" }, confirmName: `Sample Photo Weekend ${P}` });
  assert((await files()) === 0, "deleting the event deletes its photo files");

  const audits = await prisma.auditLog.findMany({ where: { action: { startsWith: "EVENT_PHOTO" }, OR: [{ eventId: ids.event }, { eventId: null }] } });
  assert(audits.length > 0, "changes are audited");
  assert(audits.every((row) => !JSON.stringify(row).match(/\.webp|Sample caption|event-photos\//)), "audit rows hold no captions or file paths");

  await rm(storage, { recursive: true, force: true });
  console.log("Event photo verification passed.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
