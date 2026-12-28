/**
 * Community points against PostgreSQL: once per account, event and kind; history kept after posts are pruned; a post
 * staff hide stops counting; anonymizing removes the rows. Synthetic records only, removed at the end.
 */
import "dotenv/config";
import { getPrisma } from "@/lib/prisma";
import { removeCommunityVotesAndMentionsForPerson } from "@/modules/community/erasure";
import { getCommunityPoints, setBadgeSharing, sharedBadges } from "@/modules/community/points";
import {
  acceptCommunityConduct,
  createCommunityPost,
  moderateCommunityPost,
  pruneExpiredCommunityContent,
  setCommunityPollVote,
} from "@/modules/community/repository";

const P = `points-check-${Date.now()}`;
const email = `${P}@example.test`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function main() {
  const prisma = getPrisma();
  const day = 24 * 60 * 60 * 1_000;
  const event = await prisma.event.create({
    data: {
      id: `${P}-event`, slug: P, name: "Synthetic points event",
      startsAt: new Date(Date.now() - day), endsAt: new Date(Date.now() + day), isPublished: true,
    },
  });
  const staff = await prisma.user.create({ data: { email: `staff-${email}`, displayName: "Sample Staff" } });
  const person = await prisma.person.create({ data: { firstName: "Sample", lastName: "Points", normalizedEmail: email } });
  const account = await prisma.attendeeAccount.create({
    data: { email, firstName: "Sample", lastName: "Points", displayName: "Sample Points", status: "ACTIVE", emailVerifiedAt: new Date() },
    select: { id: true, displayName: true },
  });
  let otherId = "";
  try {
    const registration = await prisma.registration.create({
      data: {
        eventId: event.id, accountHolderPersonId: person.id, confirmationCode: P,
        status: "CONFIRMED", totalAmount: 0, contactSnapshot: { email },
      },
    });
    const attendee = await prisma.registrationAttendee.create({
      data: { eventId: event.id, registrationId: registration.id, personId: person.id, attendeeType: "Adult", profileSnapshot: {} },
    });
    await prisma.eventCommunitySettings.create({
      data: { eventId: event.id, isEnabled: true, conductText: "Be kind to everyone at this synthetic event, please." },
    });
    const identity = { id: account.id, verifiedEmail: email, displayName: account.displayName };
    await acceptCommunityConduct(identity, event.id);
    const first = await createCommunityPost(identity, event.id, { body: "A first synthetic post", poll: { options: ["Yes", "No"] } });
    const second = await createCommunityPost(identity, event.id, { body: "A second synthetic post" });
    await createCommunityPost(identity, event.id, { body: "A synthetic reply", parentId: second.id });
    const option = await prisma.communityPollOption.findFirstOrThrow({ where: { postId: first.id } });
    await setCommunityPollVote(identity, event.id, { postId: first.id, optionId: option.id });
    await setCommunityPollVote(identity, event.id, { postId: first.id, optionId: option.id });
    const checkIn = await prisma.checkIn.create({ data: { eventId: event.id, registrationAttendeeId: attendee.id, idempotencyKey: P } });

    const total = async () => (await getCommunityPoints(account.id)).total;
    assert((await total()) === 10 + 5 + 3 + 1, "each kind counts once");
    assert((await total()) === 19, "viewing again adds nothing");

    await moderateCommunityPost(event.id, staff.id, { postId: first.id, status: "HIDDEN" });
    assert((await total()) === 19, "another post still counts");
    await moderateCommunityPost(event.id, staff.id, { postId: second.id, status: "REMOVED" });
    assert((await total()) === 14, "no counting post, no first post points");
    await moderateCommunityPost(event.id, staff.id, { postId: second.id, status: "PUBLISHED" });
    assert((await total()) === 19, "restoring gives them back");

    await prisma.checkIn.update({ where: { id: checkIn.id }, data: { undoneAt: new Date() } });
    assert((await total()) === 9, "an undone check-in is taken back");
    const again = await prisma.checkIn.create({ data: { eventId: event.id, registrationAttendeeId: attendee.id, idempotencyKey: `${P}-2` } });
    assert((await total()) === 19, "checking in again restores it");
    await prisma.checkIn.delete({ where: { id: again.id } });
    await prisma.checkIn.delete({ where: { id: checkIn.id } });
    assert((await total()) === 19, "attendance stays when the records are only gone");

    // A removal that never reached the points is repaired by the next view.
    await prisma.communityPost.updateMany({ where: { eventId: event.id, parentId: { not: null } }, data: { status: "REMOVED", moderatedAt: new Date() } });
    assert((await total()) === 16, "a missed removal is repaired");

    const badges = async () => (await sharedBadges([account.id])).get(account.id);
    assert((await badges()) === undefined, "badges are private until turned on");
    assert(await setBadgeSharing(account.id, true), "an adult may show badges");
    assert(((await badges()) ?? []).includes("first-post"), "badges show once turned on");
    await setBadgeSharing(account.id, false);
    assert((await badges()) === undefined, "turning it off takes effect at once");
    await setBadgeSharing(account.id, true);

    // Erase while the posts are still held: nothing may come back, from the page or from pruning.
    const other = await prisma.attendeeAccount.create({
      data: { email: `other-${email}`, displayName: "Sample Other", status: "ACTIVE", emailVerifiedAt: new Date() },
      select: { id: true },
    });
    otherId = other.id;
    await prisma.communityPost.create({ data: { eventId: event.id, authorAccountId: otherId, body: "Another synthetic post" } });
    await prisma.attendeeProfileChange.create({
      data: { accountId: account.id, field: "lastName", oldValue: "Points", newValue: "Walker", source: "SELF_EDIT", actorAttendeeAccountId: account.id },
    });
    await prisma.attendeeAccount.update({ where: { id: account.id }, data: { lastName: "Walker", displayName: "Sample Walker" }, select: { id: true } });
    await prisma.$transaction((tx) => removeCommunityVotesAndMentionsForPerson(tx, person.id));
    const mine = () => prisma.communityPointAward.count({ where: { accountId: account.id } });
    assert((await mine()) === 0, "removing personal data removes the points");
    const erased = await prisma.attendeeAccount.findUniqueOrThrow({ where: { id: account.id }, select: { showBadgesToMembers: true } });
    assert(!erased.showBadgesToMembers && (await badges()) === undefined, "removing personal data turns badges off");
    assert((await total()) === 0 && (await mine()) === 0, "the page does not fill them in again from held posts");
    await createCommunityPost(identity, event.id, { body: "A synthetic post after removal" });
    assert((await mine()) === 0, "a later action writes nothing");

    await prisma.event.update({ where: { id: event.id }, data: { startsAt: new Date(Date.now() - 401 * day), endsAt: new Date(Date.now() - 400 * day) } });
    await pruneExpiredCommunityContent();
    assert((await prisma.communityPost.count({ where: { eventId: event.id } })) === 0, "posts pruned");
    assert((await mine()) === 0, "pruning does not fill them in either");
    assert((await prisma.communityPointAward.count({ where: { accountId: otherId, kind: "FIRST_POST" } })) === 1, "pruning records what was never viewed");
    assert((await getCommunityPoints(otherId)).total === 5, "history outlives the posts");
  } finally {
    await prisma.auditLog.deleteMany({ where: { eventId: event.id } });
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.attendeeAccount.deleteMany({ where: { id: { in: [account.id, otherId] } } });
    await prisma.person.delete({ where: { id: person.id } });
    await prisma.user.delete({ where: { id: staff.id } });
  }
  console.log("Community points checks passed.");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await getPrisma().$disconnect(); });
