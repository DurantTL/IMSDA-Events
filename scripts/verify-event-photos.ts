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
 * - photos and files go when the uploader is anonymized, 90 days after the event, and with the event.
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

  // Visibility.
  await refused(() => repo.attendeePhotoFile(other.account, ids.event, first.id, "full"), "NOT_FOUND", "a pending photo is not shown to others");
  await repo.attendeePhotoFile(parent.account, ids.event, first.id, "thumb");
  const seen = async () => (await repo.getStaffEventPhotos(ids.event))!.withdrawalsSeen;
  await repo.approveEventPhoto(ids.event, ids.staff, { photoId: first.id, childrenConfirmed: false, withdrawalsSeen: await seen() });
  await repo.attendeePhotoFile(other.account, ids.event, first.id, "full");
  await refused(() => repo.attendeePhotoFile(stranger, ids.event, first.id, "full"), "NOT_FOUND", "an unregistered account sees nothing");
  await refused(() => repo.deleteOwnEventPhoto(other.account, ids.event, first.id), "NOT_FOUND", "nobody else can delete it as the uploader");

  // Takedown.
  await repo.requestEventPhotoTakedown(other.account, ids.event, first.id, { reason: "COPYRIGHT", detail: "synthetic" });
  await refused(() => repo.attendeePhotoFile(other.account, ids.event, first.id, "full"), "NOT_FOUND", "a takedown request hides the photo at once");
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

  // An under-18 attendee who recorded the account's address blocks uploading, unless an adult shares it.
  const young = await family("young", [{ first: "Drew", age: 14 }]);
  await prisma.person.update({ where: { id: young.personId }, data: { normalizedEmail: null } });
  await prisma.registration.update({ where: { id: young.registrationId }, data: { contactSnapshot: { email: young.account.verifiedEmail } } });
  await prisma.registrationAttendee.delete({ where: { id: `${P}_att_young` } });
  await prisma.registrationAttendee.update({ where: { id: young.childIds[0]! }, data: { formResponses: { age: "14", email: young.account.verifiedEmail } } });
  await refused(() => repo.uploadEventPhoto(young.account, ids.event, fields, withGps), "UNDER_18", "upload where the address is an under-18 attendee's");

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
