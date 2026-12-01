/**
 * Proves Honors Weekend class seats hold under concurrent saves (#359):
 * two clubs racing for the last seat, exactly one wins. Also checks that the
 * printed class rosters (#360) count the same seats, and that a cancelled club
 * registration gives its seats back. Runs against a real
 * PostgreSQL database with fictitious rows it creates and removes itself.
 *
 *   npm run test:honor-capacity
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { ClassSelectionError, getClassSelectionWorkspace, setClassSelections } from "../modules/honors/enrollment-repository";
import { buildClassRosters } from "../modules/honors/roster-domain";
import { getHonorRosterData } from "../modules/honors/roster-repository";
import { placeYouthInClass } from "../modules/honors/admin-placement";

loadEnvConfig(process.cwd());

const prisma = new PrismaClient();
const P = "honorcap";
const eventId = `${P}_event`;
// Clubs a and b race for one seat; the "rush" clubs save at once for the read-committed checks (#2071).
const rushClubs = Array.from({ length: 6 }, (_, index) => `${P}_club_rush${index}`);
const clubs = [`${P}_club_a`, `${P}_club_b`, ...rushClubs];
const adminId = `${P}_admin`;
const offeringId = `${P}_offering`;
const now = new Date("2026-10-15T15:00:00Z");

async function cleanup() {
  await prisma.honorEnrollment.deleteMany({ where: { eventId } });
  await prisma.auditLog.deleteMany({ where: { eventId } });
  await prisma.clubEventRegistration.deleteMany({ where: { eventId } });
  await prisma.registration.deleteMany({ where: { eventId } });
  await prisma.honorOffering.deleteMany({ where: { eventId } });
  await prisma.honorSession.deleteMany({ where: { eventId } });
  await prisma.honor.deleteMany({ where: { id: { startsWith: `${P}_honor` } } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { in: clubs } } });
  await prisma.event.deleteMany({ where: { id: eventId } });
  await prisma.organization.deleteMany({ where: { id: { in: clubs } } });
  await prisma.person.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.user.deleteMany({ where: { id: adminId } });
}

async function registerClub(clubId: string, people: Array<{ key: string; type: "YOUTH" | "STAFF" | "UNDERAGE" }>) {
  const holder = await prisma.person.create({ data: { id: `${P}_${clubId}_holder`, firstName: "Test", lastName: "Director" } });
  const registration = await prisma.registration.create({
    data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `REG-${clubId}`, status: "SUBMITTED", totalAmount: 0, submittedAt: now },
  });
  await prisma.clubEventRegistration.create({ data: { eventId, organizationId: clubId, registrationId: registration.id } });
  const attendeeIds: string[] = [];
  for (const [position, person] of people.entries()) {
    const personRow = await prisma.person.create({ data: { id: `${P}_${clubId}_${person.key}`, firstName: "Test", lastName: person.key } });
    const member = await prisma.clubRosterMember.create({
      data: { organizationId: clubId, clubYear: "2026-27", personId: personRow.id, attendeeType: person.type, source: "DIRECTOR" },
    });
    const attendee = await prisma.registrationAttendee.create({
      data: {
        eventId, registrationId: registration.id, personId: personRow.id, attendeeType: person.type, position,
        profileSnapshot: { firstName: "Test", lastName: person.key, ageOnEventDate: 12, clubRosterMemberId: member.id },
      },
    });
    attendeeIds.push(attendee.id);
  }
  return attendeeIds;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function main() {
  await cleanup();
  await prisma.organization.createMany({
    data: clubs.map((id) => ({ id, type: "CLUB" as const, name: `Capacity ${id}`, normalizedName: `capacity ${id}` })),
  });
  await prisma.event.create({
    data: {
      id: eventId, slug: `${P}-event`, name: "Honor capacity verification", startsAt: new Date("2026-12-05T15:00:00Z"),
      endsAt: new Date("2026-12-06T20:00:00Z"), isPublished: true, registrationOpensOn: "2026-10-01",
      registrationClosesOn: "2026-11-30", billingMode: "DEFERRED_ORGANIZATION_INVOICE", audience: "CLUB",
    },
  });
  const session = await prisma.honorSession.create({ data: { eventId, name: "Sabbath", normalizedName: "sabbath" } });
  await prisma.honor.create({ data: { id: `${P}_honor`, code: "CAP-001", name: "Capacity Honor", normalizedName: "capacity honor" } });
  await prisma.honorOffering.create({
    data: { id: offeringId, eventId, honorId: `${P}_honor`, sessionId: session.id, span: "SINGLE_SESSION", capacity: 1, perClubLimit: 1 },
  });
  const [a] = await registerClub(clubs[0], [{ key: "youth", type: "YOUTH" }]);
  const [b, bSecondYouth, bStaff, bUnderage] = await registerClub(clubs[1], [
    { key: "youth", type: "YOUTH" }, { key: "youth2", type: "YOUTH" }, { key: "staff", type: "STAFF" },
    { key: "underage", type: "UNDERAGE" },
  ]);

  // 1. Two clubs race for the last seat: exactly one wins.
  const results = await Promise.allSettled([
    setClassSelections(clubs[0], eventId, { accountId: "director-a" }, { [a]: [offeringId] }, now),
    setClassSelections(clubs[1], eventId, { accountId: "director-b" }, { [b]: [offeringId] }, now),
  ]);
  const won = results.filter((result) => result.status === "fulfilled").length;
  const lost = results.filter((result) => result.status === "rejected");
  assert(won === 1 && lost.length === 1, `expected one winner, got ${won}`);
  const reason = (lost[0] as PromiseRejectedResult).reason;
  assert(reason instanceof ClassSelectionError && reason.code === "CLASS_FULL", `loser should see CLASS_FULL, got ${String(reason)}`);
  const seats = await prisma.honorEnrollment.count({ where: { offeringId, consumesSeat: true } });
  assert(seats === 1, `expected 1 seat taken, found ${seats}`);
  console.log("ok  last seat: one club won, the other was told the class is full");

  // 2. Staff and underage children (#462) join a full class without using a seat.
  await setClassSelections(clubs[1], eventId, { accountId: "director-b" }, { [bStaff]: [offeringId], [bUnderage]: [offeringId] }, now);
  const staff = await prisma.honorEnrollment.findFirst({ where: { registrationAttendeeId: bStaff } });
  assert(staff && !staff.consumesSeat, "staff should join without a seat");
  const underage = await prisma.honorEnrollment.findFirst({ where: { registrationAttendeeId: bUnderage } });
  assert(underage && !underage.consumesSeat, "an underage child should join without a seat");
  console.log("ok  staff and an underage child joined a full class without taking a seat");

  // 3. Freeing the seat lets the other club in; the per-club limit still holds.
  const winner = results[0].status === "fulfilled" ? { club: clubs[0], attendee: a } : { club: clubs[1], attendee: b };
  await setClassSelections(winner.club, eventId, { accountId: "director" }, { [winner.attendee]: [] }, now);
  await prisma.honorOffering.update({ where: { id: offeringId }, data: { capacity: 5 } });
  await setClassSelections(clubs[1], eventId, { accountId: "director-b" }, { [b]: [offeringId] }, now);
  const limited = await setClassSelections(clubs[1], eventId, { accountId: "director-b" }, { [bSecondYouth]: [offeringId] }, now)
    .then(() => null, (error: unknown) => error);
  assert(limited instanceof ClassSelectionError && limited.code === "CLUB_LIMIT_REACHED", "second youth from one club should hit the per-club limit");
  // Club B's enrolled underage child didn't count toward its limit of 1, or the first youth would have been refused.
  console.log("ok  freed seat reused; underage didn't count toward the per-club limit, which refused a second youth");

  // 4. The printed class roster counts exactly the seats H5 counts.
  const rosterSeats = async () => {
    const data = await getHonorRosterData(eventId, { includeDietary: false });
    assert(data, "roster data should load");
    return buildClassRosters(data.sessions, data.offerings, data.enrollments, data.attendees)
      .find((roster) => roster.offering.id === offeringId)!;
  };
  const liveSeats = async () => (await getClassSelectionWorkspace(clubs[0], eventId, now))
    .offerings.find((offering) => offering.id === offeringId)!.seatsTaken;
  const before = await rosterSeats();
  assert(before.youthSeats === (await liveSeats()) && before.youthSeats === 1, `roster ${before.youthSeats} vs live seats`);
  assert(before.people.length === 3, `class roster should list the youth, the staff member, and the underage child, found ${before.people.length}`);
  console.log("ok  class roster seats match live seat counts");

  // 5. Cancelling a club's registration gives its seats back, in both places.
  await prisma.registration.updateMany({ where: { eventId, confirmationCode: `REG-${clubs[1]}` }, data: { status: "CANCELLED" } });
  const after = await rosterSeats();
  assert(after.youthSeats === 0 && after.people.length === 0, "a cancelled club should leave the class roster");
  assert((await liveSeats()) === 0, "a cancelled club's seats should be free again");
  console.log("ok  cancelled registration freed its seats and left the roster");

  await rushChecks(session.id);
}

/**
 * The opening rush (#2071): saves run at read committed and wait on class and registration locks, so saves for
 * different classes never ask a director to save again, and every limit still holds.
 */
async function rushChecks(firstSessionId: string) {
  const second = await prisma.honorSession.create({ data: { eventId, name: "Sunday", normalizedName: "sunday" } });
  const offering = async (key: string, capacity: number) => {
    await prisma.honor.create({ data: { id: `${P}_honor_${key}`, code: `CAP-${key.toUpperCase()}`, name: `Rush Honor ${key}`, normalizedName: `rush honor ${key}` } });
    return (await prisma.honorOffering.create({
      data: { eventId, honorId: `${P}_honor_${key}`, sessionId: second.id, span: "SINGLE_SESSION", capacity },
      select: { id: true },
    })).id;
  };
  const [x, y, z] = [await offering("x", 3), await offering("y", 100), await offering("z", 100)];
  const youth: string[][] = [];
  for (const club of rushClubs) {
    youth.push(await registerClub(club, [0, 1, 2, 3].map((n) => ({ key: `youth${n}`, type: "YOUTH" as const }))));
  }
  const seatsIn = (offeringId: string) => prisma.honorEnrollment.count({
    where: { offeringId, consumesSeat: true, adminPlacementOverCapacity: false, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
  });

  // 6. Six clubs save at the same moment, each for different people and classes: every save goes through.
  const spread = await Promise.allSettled(rushClubs.map((club, index) => setClassSelections(club, eventId, { accountId: `director-${index}` }, {
    [youth[index]![1]!]: [y], [youth[index]![2]!]: [z], [youth[index]![3]!]: [index % 2 === 0 ? y : z],
  }, now)));
  const refused = spread.filter((result) => result.status === "rejected");
  assert(refused.length === 0, `every save for open classes should succeed, ${refused.length} were refused: ${refused.map((result) => String((result as PromiseRejectedResult).reason)).join("; ")}`);
  console.log("ok  six clubs saving at once for open classes all succeeded, none asked to save again");

  // 7. Six clubs race for three seats: exactly three win, the rest hear the class is full.
  const race = await Promise.allSettled(rushClubs.map((club, index) => setClassSelections(club, eventId, { accountId: `director-${index}` }, { [youth[index]![0]!]: [x] }, now)));
  const winners = race.filter((result) => result.status === "fulfilled").length;
  const losers = race.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  assert(winners === 3, `three clubs should get the three seats, ${winners} did`);
  assert(losers.every((result) => result.reason instanceof ClassSelectionError && result.reason.code === "CLASS_FULL"), `the others should hear CLASS_FULL, got ${losers.map((result) => String(result.reason)).join("; ")}`);
  assert((await seatsIn(x)) === 3, "the class holds exactly its three seats");
  console.log("ok  six clubs raced for three seats: three won, three were told it is full");

  // 8. One club saves twice at once for the same youth, two classes in one session: they hold one class, not both.
  const sameClub = rushClubs[0]!;
  const sameYouth = youth[0]![1]!;
  await Promise.allSettled([
    setClassSelections(sameClub, eventId, { accountId: "director-0" }, { [sameYouth]: [y] }, now),
    setClassSelections(sameClub, eventId, { accountId: "director-0" }, { [sameYouth]: [z] }, now),
  ]);
  const held = await prisma.honorEnrollment.count({ where: { registrationAttendeeId: sameYouth, offering: { sessionId: second.id } } });
  assert(held === 1, `two saves at once left the youth in ${held} classes in one session`);
  assert(firstSessionId !== second.id, "two sessions");
  console.log("ok  two saves at once for the same youth left one class in the session");

  // 9. A staff placement (serializable) and a director save race for the last seat: the class never holds more real seats than its limit.
  await prisma.user.create({ data: { id: adminId, email: `${P}-admin@example.test`, displayName: "Seat Admin", globalRole: "SYSTEM_ADMIN" } });
  await prisma.honorOffering.update({ where: { id: x }, data: { capacity: 4 } });
  const losingClubs = race.map((result, index) => (result.status === "rejected" ? index : -1)).filter((index) => index >= 0);
  const [staffPick, directorPick] = [losingClubs[0]!, losingClubs[1]!];
  const lastSeat = await Promise.allSettled([
    placeYouthInClass(eventId, adminId, { registrationAttendeeId: youth[staffPick]![0]!, offeringId: x, reason: "Synthetic: staff placement during a rush" }, now),
    setClassSelections(rushClubs[directorPick]!, eventId, { accountId: `director-${directorPick}` }, { [youth[directorPick]![0]!]: [x] }, now),
  ]);
  const realSeats = await seatsIn(x);
  assert(realSeats <= 4, `the class holds ${realSeats} real seats over its limit of 4`);
  // Staff place only into a full class, so either the director took the seat and staff placed over it, or staff found a
  // seat still free and were told to pick it normally. Never both into one seat.
  const outcomes = lastSeat.map((result) => (result.status === "fulfilled" ? "ok" : String(result.reason)));
  assert(lastSeat[1]!.status === "fulfilled", `the director's save for the free seat should succeed (${outcomes.join("; ")})`);
  assert(lastSeat[0]!.status === "fulfilled" || /still has a seat/.test(outcomes[0]!), `staff placement: ${outcomes[0]}`);
  console.log("ok  a staff placement and a director save raced for the last seat without overfilling it");
}

main()
  .then(() => console.log("Honor class capacity verification passed."))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
