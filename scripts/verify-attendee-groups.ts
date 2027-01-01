/**
 * Proves attendee groups (#89, first slice) against a real PostgreSQL database:
 *
 * - many simultaneous adds into one group stop exactly at its capacity;
 * - simultaneous adds of one person to two groups of a type leave one current membership, and the database itself refuses a second;
 * - a capacity lowered while people are being added never ends below the number in the group;
 * - moving and removing keep the history with who did it; a cancelled registration leaves the counts; an attendee removed
 *   from a registration keeps their history row;
 * - another event's attendee and group are refused;
 * - attendee type and age eligibility, advisory and hard capacity, keep-together and keep-apart rules (also when two
 *   people who must be kept apart are added at once), and the override reason kept in history;
 * - placing a whole registration (all or none), the fill and CSV import previews (which write nothing), applying them,
 *   and a stale preview changing nothing;
 * - deleting the event removes every row.
 *
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:attendee-groups
 */
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import {
  assignAttendee,
  createGroup,
  createGroupType,
  createRule,
  removeGroupType,
  removeRule,
  updateGroupType,
  loadCurrentGroups,
  loadGroupRegistrationIds,
  loadGroupsState,
  loadLabelScope,
  loadRoster,
  loadTypeRoster,
  removeMember,
  updateGroup,
  addToWaitlist,
  removeFromWaitlist,
  removeGroup,
} from "@/modules/attendee-groups/repository";
import { groupTypeInputSchema, type GroupTypeInput } from "@/modules/attendee-groups/domain";
import { applyMoves, placeClub, placeRegistration, previewFill, previewImport } from "@/modules/attendee-groups/bulk";
import { chooseGroup, getSelfChoiceView } from "@/modules/attendee-groups/self-choice";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { endMembershipsForRemovedAttendees } from "@/modules/attendee-groups/attendee-removal";
import { carryRulesToReplacedPerson, clearOverrideReasonsForPerson } from "@/modules/attendee-groups/person-records";

loadEnvConfig(process.cwd());
assertLocalDatabase();

const prisma = new PrismaClient();
const run = randomUUID().slice(0, 8);
const eventId = `ag_event_${run}`;
const otherEventId = `ag_other_${run}`;
const actor = `ag_staff_${run}`;
/** Only this run's rows are removed at the end. */
const personIds: string[] = [];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

async function makeAttendee(event: string, index: number) {
  const person = await prisma.person.create({ data: { id: `ag_person_${event}_${index}`, firstName: "Synthetic", lastName: `Member ${index}` } });
  personIds.push(person.id);
  const registration = await prisma.registration.create({
    data: { eventId: event, accountHolderPersonId: person.id, confirmationCode: `AG-${run}-${index}`, status: "CONFIRMED", totalAmount: 0 },
  });
  const attendee = await prisma.registrationAttendee.create({
    data: { eventId: event, registrationId: registration.id, personId: person.id, attendeeType: "ADULT", profileSnapshot: {} },
  });
  return { attendeeId: attendee.id, registrationId: registration.id, personId: person.id };
}

const typeInput = (name: string, settings: Partial<GroupTypeInput> = {}) => groupTypeInputSchema.parse({ name, ...settings });
const outcome = (promise: Promise<unknown>) => promise.then(() => "OK", (error: { code?: string }) => error.code ?? String(error));

/** Adds with a reason the way the page does: see what would be overridden, then send it with those keys. */
async function withReason(groupId: string, attendeeId: string, overrideReason: string, canOverrideKeepApart = false) {
  const shown = await assignAttendee(eventId, groupId, attendeeId, actor, { canOverrideKeepApart })
    .then(() => null, (error: { details?: { ruleKeys: string[] } }) => error.details ?? null);
  return assignAttendee(eventId, groupId, attendeeId, actor, { canOverrideKeepApart, overrideReason, overrideRuleKeys: shown?.ruleKeys });
}

/** Lists and label scope: current members only, the contact name, and nobody from a cancelled registration. */
async function lists() {
  const [first, second, third] = [await makeAttendee(eventId, 70), await makeAttendee(eventId, 71), await makeAttendee(eventId, 72)];
  const buses = await createGroupType(eventId, typeInput("Shuttle"), actor);
  const bus = await createGroup(eventId, buses.id, input("Shuttle one", 8), actor);
  await assignAttendee(eventId, bus.id, first.attendeeId, actor);
  await assignAttendee(eventId, bus.id, second.attendeeId, actor);
  await prisma.registration.update({ where: { id: second.registrationId }, data: { status: "CANCELLED" } });
  await prisma.registration.update({ where: { id: third.registrationId }, data: { contactSnapshot: { firstName: "Synthetic", lastName: "Contact", email: "contact@example.org" } } });

  const roster = await loadTypeRoster(eventId, buses.id);
  assert(roster.groups.length === 1 && roster.groups[0]!.members.map((row) => row.id).join() === first.attendeeId, "only live members are listed");
  assert(roster.unassigned.some((row) => row.id === third.attendeeId && row.contactName === "Synthetic Contact"), "who is in none, with the registration contact");
  assert(!roster.unassigned.some((row) => row.id === second.attendeeId || row.id === first.attendeeId), "a cancelled person and a member are not unassigned");
  assert(!JSON.stringify(roster).includes("contact@example.org"), "no contact address in the lists");
  assert((await loadGroupRegistrationIds(eventId, bus.id)).join() === first.registrationId, "a group email reaches current members' registrations only");
  assert((await outcome(loadGroupRegistrationIds(otherEventId, bus.id))) === "NOT_FOUND", "another event's group is not emailed");

  await prisma.registration.update({ where: { id: third.registrationId }, data: { contactSnapshot: { firstName: " ", lastName: "" } } });
  const label = await prisma.eventAttendeeType.create({ data: { eventId, code: "shuttle_rider", label: "Shuttle rider" } });
  await prisma.registrationAttendee.update({ where: { id: third.attendeeId }, data: { attendeeTypeDefinitionId: label.id } });
  const blank = (await loadTypeRoster(eventId, buses.id)).unassigned;
  assert(blank.find((row) => row.id === third.attendeeId)!.contactName === "Synthetic Member 72", "a blank contact falls back to the account holder");
  assert(blank.find((row) => row.id === third.attendeeId)!.attendeeType === "Shuttle rider", "the configured attendee type label");
  assert((await loadRoster(eventId, bus.id)).members[0]!.attendee.attendeeType === "Adult", "a code is shown as words");

  for (const scope of [{ groupId: bus.id }, { groupTypeId: buses.id }]) {
    const labels = await loadLabelScope(eventId, scope);
    assert([...labels.groupByAttendee].join() === `${first.attendeeId},Shuttle one`, "labels are for current members");
  }
  assert((await outcome(loadLabelScope(otherEventId, { groupId: bus.id }))) === "NOT_FOUND", "another event's group is refused");
  assert((await outcome(loadLabelScope(otherEventId, { groupTypeId: buses.id }))) === "NOT_FOUND", "another event's group type is refused");
  await removeGroupType(eventId, buses.id, actor);
  assert((await outcome(loadLabelScope(eventId, { groupId: bus.id }))) === "NOT_FOUND", "a deleted group is refused");
}

async function constraints() {
  const people = [];
  for (let index = 20; index < 26; index += 1) people.push(await makeAttendee(eventId, index));
  const [a, b, c, d, adult, untyped] = people;
  const youth = await prisma.eventAttendeeType.create({ data: { eventId, code: "youth", label: "Youth" } });
  const grown = await prisma.eventAttendeeType.create({ data: { eventId, code: "adult", label: "Adult" } });
  // The event starts 2027-06-01: born that day in 2015 is 12; a stored age stands in when there is no birth date.
  for (const person of [a!, b!, c!]) {
    await prisma.registrationAttendee.update({ where: { id: person.attendeeId }, data: { attendeeTypeDefinitionId: youth.id, formResponses: { date_of_birth: "2015-06-01" } } });
  }
  await prisma.registrationAttendee.update({ where: { id: d!.attendeeId }, data: { attendeeTypeDefinitionId: youth.id, profileSnapshot: { ageOnEventDate: 16 } } });
  await prisma.registrationAttendee.update({ where: { id: adult!.attendeeId }, data: { attendeeTypeDefinitionId: grown.id, profileSnapshot: { ageOnEventDate: 12 } } });

  assert((await outcome(createGroupType(eventId, typeInput("Bad", { eligibleAttendeeTypeIds: ["missing"] }), actor))) === "INVALID_TYPES", "another event's attendee type is refused");
  assert((await outcome(createGroupType(eventId, typeInput("Open", { isPrivate: false }), actor))) === "FORBIDDEN", "only an administrator makes a type not private");
  const settings = { eligibleAttendeeTypeIds: [youth.id], minimumAge: 10, maximumAge: 15 };
  const cabins = await createGroupType(eventId, typeInput("Cabin", settings), actor);
  assert((await prisma.attendeeGroupType.findUniqueOrThrow({ where: { id: cabins.id } })).isPrivate, "private by default");
  const one = await createGroup(eventId, cabins.id, input("Cabin one", 2), actor);
  const two = await createGroup(eventId, cabins.id, input("Cabin two", 8), actor);
  for (const person of [d!, adult!, untyped!]) {
    assert((await outcome(assignAttendee(eventId, one.id, person.attendeeId, actor))) === "NOT_ELIGIBLE", "too old, wrong type or no type is refused");
  }

  // Keep-apart holds when both are added to the same group at once.
  const apart = await createRule(eventId, { attendeeId: a!.attendeeId, otherAttendeeId: b!.attendeeId, kind: "KEEP_APART", groupTypeId: null }, actor);
  assert((await outcome(createRule(eventId, { attendeeId: b!.attendeeId, otherAttendeeId: a!.attendeeId, kind: "KEEP_TOGETHER", groupTypeId: null }, actor))) === "RULE_EXISTS", "one rule for a pair");
  const rush = await Promise.all([a!, b!].map((person) => outcome(assignAttendee(eventId, one.id, person.attendeeId, actor))));
  assert(rush.sort().join() === "KEEP_APART,OK", `only one of the pair gets in: ${rush.join()}`);
  const inside = (await loadRoster(eventId, one.id)).members[0]!.attendee.id;
  const other = inside === a!.attendeeId ? b! : a!;
  assert((await outcome(assignAttendee(eventId, one.id, other.attendeeId, actor, { overrideReason: "Synthetic reason" }))) === "KEEP_APART", "a reason alone is not enough");
  assert((await outcome(assignAttendee(eventId, one.id, other.attendeeId, actor, { canOverrideKeepApart: true }))) === "RULE_CONFLICT", "an administrator still needs a reason");
  const unseen = await outcome(assignAttendee(eventId, one.id, other.attendeeId, actor, { canOverrideKeepApart: true, overrideReason: "Synthetic reason", overrideRuleKeys: ["another-rule"] }));
  assert(unseen === "RULE_CONFLICT", "a reason does not cover a conflict that was not shown");
  await withReason(one.id, other.attendeeId, "Synthetic reason", true);
  const broken = await loadRoster(eventId, one.id);
  assert(broken.violations.length === 1 && broken.violations[0]!.overrideReason === "Synthetic reason", "the broken rule is shown with its reason");
  assert(broken.history.some((entry) => entry.overrode.includes("KEEP_APART") && entry.overrideReason === "Synthetic reason"), "history keeps the override");
  assert((await outcome(removeRule(eventId, apart.id, actor))) === "FORBIDDEN", "only an administrator removes keep-apart");
  await removeRule(eventId, apart.id, actor, true);

  // Hard capacity refuses; advisory capacity lets the group go over.
  assert((await outcome(assignAttendee(eventId, one.id, c!.attendeeId, actor))) === "GROUP_FULL", "hard limit");
  await updateGroupType(eventId, cabins.id, typeInput("Cabin", { ...settings, capacityHardLimit: false }), actor);
  await assignAttendee(eventId, one.id, c!.attendeeId, actor);
  assert((await members(one.id)) === 3, "advisory capacity");
  await updateGroup(eventId, one.id, input("Cabin one", 1), actor);

  // Keep-together needs a reason to split, from ordinary staff.
  await createRule(eventId, { attendeeId: a!.attendeeId, otherAttendeeId: c!.attendeeId, kind: "KEEP_TOGETHER", groupTypeId: cabins.id }, actor);
  assert((await outcome(assignAttendee(eventId, two.id, c!.attendeeId, actor))) === "RULE_CONFLICT", "splitting a pair needs a reason");
  await withReason(two.id, c!.attendeeId, "Synthetic split");
  assert((await loadGroupsState(eventId)).violations.some((row) => row.overrideReason === "Synthetic split"), "the split is listed");

  // One registration split across groups, when the type asks to keep registrations together.
  await prisma.registrationAttendee.update({ where: { id: b!.attendeeId }, data: { registrationId: a!.registrationId, position: 1 } });
  await updateGroupType(eventId, cabins.id, typeInput("Cabin", { capacityHardLimit: false, keepRegistrationsTogether: true }), actor);
  await withReason(one.id, a!.attendeeId, "Synthetic start");
  assert((await outcome(assignAttendee(eventId, two.id, b!.attendeeId, actor))) === "RULE_CONFLICT", "splitting a registration needs a reason");

  // A type with keep-apart rules takes an administrator to delete; its rules go with it.
  await createRule(eventId, { attendeeId: c!.attendeeId, otherAttendeeId: d!.attendeeId, kind: "KEEP_APART", groupTypeId: cabins.id }, actor);
  assert((await outcome(removeGroupType(eventId, cabins.id, actor))) === "FORBIDDEN", "deleting would drop keep-apart");
  await removeGroupType(eventId, cabins.id, actor, true);
  assert((await prisma.attendeeGroupRule.count({ where: { groupTypeId: cabins.id, removedAt: null } })) === 0, "rules removed with the type");

  // Cancel one of a kept-apart pair, add the other: the cancelled place still counts for keep-apart.
  const tables = await createGroupType(eventId, typeInput("Table"), actor);
  const table = await createGroup(eventId, tables.id, input("Table one", 8), actor);
  await assignAttendee(eventId, table.id, a!.attendeeId, actor);
  await assignAttendee(eventId, table.id, c!.attendeeId, actor);
  const made = await createRule(eventId, { attendeeId: a!.attendeeId, otherAttendeeId: c!.attendeeId, kind: "KEEP_APART", groupTypeId: null }, actor);
  assert(made.brokenIn.join() === "Table", "a rule that is already broken says where");
  const held = (await loadRoster(eventId, table.id)).members.find((member) => member.attendee.id === c!.attendeeId)!;
  await removeMember(eventId, table.id, held.membershipId, actor);
  await prisma.registration.update({ where: { id: a!.registrationId }, data: { status: "CANCELLED" } });
  assert((await outcome(assignAttendee(eventId, table.id, c!.attendeeId, actor))) === "KEEP_APART", "a cancelled partner's place still counts");
  assert((await loadGroupsState(eventId)).violations.some((row) => row.key.includes(`unmatched:${made.id}`)), "a rule protecting nobody is listed");
  await prisma.registration.update({ where: { id: a!.registrationId }, data: { status: "CONFIRMED" } });

  // A corrected name gives the same human a new record, and the rule follows it.
  const renamed = await prisma.person.create({ data: { id: `ag_person_${eventId}_renamed`, firstName: "Synthetic", lastName: "Renamed" } });
  personIds.push(renamed.id);
  await prisma.$transaction(async (tx) => {
    await carryRulesToReplacedPerson(tx, { eventId, attendeeId: a!.attendeeId, fromPersonId: a!.personId, toPersonId: renamed.id });
    await tx.registrationAttendee.update({ where: { id: a!.attendeeId }, data: { personId: renamed.id } });
  });
  const carried = await prisma.attendeeGroupRule.findUniqueOrThrow({ where: { id: made.id } });
  assert([carried.personAId, carried.personBId].sort().join() === [renamed.id, c!.personId].sort().join(), "the rule moved to the new record");
  await assignAttendee(eventId, table.id, a!.attendeeId, actor);
  assert((await outcome(assignAttendee(eventId, table.id, c!.attendeeId, actor))) === "KEEP_APART", "keep-apart still holds after the correction");

  // Anonymizing a person clears the reasons typed about them.
  await withReason(table.id, c!.attendeeId, "Synthetic reason to clear", true);
  await prisma.$transaction((tx) => clearOverrideReasonsForPerson(tx, renamed.id));
  assert((await prisma.attendeeGroupMembership.count({ where: { groupTypeId: tables.id, overrideReason: { not: null } } })) === 0, "reasons are cleared");

  // A reason for splitting a registration goes when anyone on it is anonymized, also after their row was removed.
  const family = [];
  for (let index = 30; index < 33; index += 1) family.push(await makeAttendee(eventId, index));
  const [parent, child, extra] = family;
  for (const member of [child!, extra!]) {
    await prisma.registrationAttendee.update({ where: { id: member.attendeeId }, data: { registrationId: parent!.registrationId } });
  }
  const buses = await createGroupType(eventId, typeInput("Bus", { keepRegistrationsTogether: true }), actor);
  const busOne = await createGroup(eventId, buses.id, input("Bus one", 8), actor);
  const busTwo = await createGroup(eventId, buses.id, input("Bus two", 8), actor);
  await assignAttendee(eventId, busOne.id, parent!.attendeeId, actor);
  await withReason(busTwo.id, child!.attendeeId, "Synthetic registration reason");
  const reasons = () => prisma.attendeeGroupMembership.count({ where: { groupTypeId: buses.id, overrideReason: { not: null } } });
  assert((await reasons()) === 1, "a split is recorded with its reason");
  await prisma.$transaction(async (tx) => {
    await endMembershipsForRemovedAttendees(tx, [extra!.attendeeId], null, new Date());
    await tx.registrationAttendee.delete({ where: { id: extra!.attendeeId } });
  });
  await prisma.$transaction((tx) => clearOverrideReasonsForPerson(tx, extra!.personId));
  assert((await reasons()) === 0, "cleared for someone removed from the registration, who was never in a group");

  // Rules on a merged record follow a correction of another record in the merge, copied while an old row remains.
  const pair = [];
  for (let index = 40; index < 43; index += 1) pair.push(await makeAttendee(eventId, index));
  const [kept, partner, oldRow] = pair;
  const vans = await createGroupType(eventId, typeInput("Van"), actor);
  const van = await createGroup(eventId, vans.id, input("Van one", 8), actor);
  const rule = await createRule(eventId, { attendeeId: kept!.attendeeId, otherAttendeeId: partner!.attendeeId, kind: "KEEP_APART", groupTypeId: vans.id }, actor);
  // The row now under the duplicate record; the rule names the one that was kept, which sits only on a cancelled registration.
  await prisma.registrationAttendee.update({ where: { id: oldRow!.attendeeId }, data: { registrationId: kept!.registrationId } });
  await prisma.personMerge.create({ data: { primaryPersonId: kept!.personId, secondaryPersonId: oldRow!.personId, actorUserId: actor, reason: "Synthetic duplicate records", evidence: {}, priorState: {} } });
  await prisma.registrationAttendee.delete({ where: { id: kept!.attendeeId } });
  const stays = await makeAttendee(eventId, 43);
  await prisma.registrationAttendee.update({ where: { id: stays.attendeeId }, data: { personId: kept!.personId } });
  await prisma.registration.update({ where: { id: stays.registrationId }, data: { status: "CANCELLED" } });
  const corrected = await prisma.person.create({ data: { id: `ag_person_${eventId}_corrected`, firstName: "Synthetic", lastName: "Corrected" } });
  personIds.push(corrected.id);
  await prisma.$transaction(async (tx) => {
    await carryRulesToReplacedPerson(tx, { eventId, attendeeId: oldRow!.attendeeId, fromPersonId: oldRow!.personId, toPersonId: corrected.id });
    await tx.registrationAttendee.update({ where: { id: oldRow!.attendeeId }, data: { personId: corrected.id } });
  });
  await assignAttendee(eventId, van.id, oldRow!.attendeeId, actor);
  assert((await outcome(assignAttendee(eventId, van.id, partner!.attendeeId, actor))) === "KEEP_APART", "the merged record's rule followed");
  assert(!(await loadGroupsState(eventId)).violations.some((row) => row.key.includes(`unmatched:${rule.id}`)), "a copied rule's original is not reported");
}

/** Whole registrations, filling groups and CSV import: previews write nothing and apply is all or nothing. */
async function bulk() {
  const [first, second, loner] = [await makeAttendee(eventId, 80), await makeAttendee(eventId, 81), await makeAttendee(eventId, 82)];
  await prisma.registrationAttendee.update({ where: { id: second.attendeeId }, data: { registrationId: first.registrationId, position: 1 } });
  const crews = await createGroupType(eventId, typeInput("Bulk", { keepRegistrationsTogether: true }), actor);
  const small = await createGroup(eventId, crews.id, input("Bulk small", 1), actor);
  const big = await createGroup(eventId, crews.id, input("Bulk big", 60), actor);
  const count = () => prisma.attendeeGroupMembership.count({ where: { groupTypeId: crews.id, endedAt: null } });

  assert((await outcome(placeRegistration(eventId, small.id, first.registrationId, actor))) === "GROUP_FULL", "a registration is not half placed");
  assert((await count()) === 0, "nobody was added");
  assert((await outcome(placeRegistration(otherEventId, big.id, first.registrationId, actor))) === "NOT_FOUND", "another event's group is refused");
  await placeRegistration(eventId, big.id, first.registrationId, actor);
  assert((await count()) === 2, "both placed");

  const proposal = await previewFill(eventId, crews.id);
  assert((await count()) === 2, "a preview writes nothing");
  assert(proposal.moves.some((move) => move.attendeeId === loner.attendeeId), "the unassigned person is proposed");
  const moves = proposal.moves.map(({ attendeeId, groupId, fromGroupId }) => ({ attendeeId, groupId, fromGroupId }));
  assert((await outcome(applyMoves(otherEventId, crews.id, moves, actor))) === "NOT_FOUND", "another event cannot apply it");
  await assignAttendee(eventId, big.id, loner.attendeeId, actor);
  assert((await outcome(applyMoves(eventId, crews.id, moves, actor))) === "CHANGED", "a stale preview is refused");
  assert((await count()) === 3, "and changes nothing");
  await removeMember(eventId, big.id, (await loadRoster(eventId, big.id)).members.find((member) => member.attendee.id === loner.attendeeId)!.membershipId, actor);
  const fresh = (await previewFill(eventId, crews.id)).moves.map(({ attendeeId, groupId, fromGroupId }) => ({ attendeeId, groupId, fromGroupId }));
  await updateGroup(eventId, small.id, input("Bulk small", 60), actor);
  const applied = await applyMoves(eventId, crews.id, fresh, actor);
  assert(applied.applied === fresh.length && (await count()) === 2 + fresh.length, "the preview was applied");

  // Keep-apart through a whole registration: refused, then an administrator's override. One reason is about everyone on
  // the registration (also someone not counted) and the other half of the rule, on every row that keeps it.
  const house = [];
  for (let index = 110; index < 115; index += 1) house.push(await makeAttendee(eventId, index));
  const [one, two, uncounted, rival, elsewhere] = house;
  for (const [position, member] of [two!, uncounted!].entries()) {
    await prisma.registrationAttendee.update({ where: { id: member.attendeeId }, data: { registrationId: one!.registrationId, position: position + 1 } });
  }
  await prisma.registrationAttendee.update({ where: { id: uncounted!.attendeeId }, data: { countsForEvent: false } });
  const rooms = await createGroupType(eventId, typeInput("Household", { keepRegistrationsTogether: true }), actor);
  const [north, south] = [await createGroup(eventId, rooms.id, input("North", 10), actor), await createGroup(eventId, rooms.id, input("South", 10), actor)];
  await assignAttendee(eventId, north.id, rival!.attendeeId, actor);
  await createRule(eventId, { attendeeId: one!.attendeeId, otherAttendeeId: rival!.attendeeId, kind: "KEEP_APART", groupTypeId: rooms.id }, actor);
  await createRule(eventId, { attendeeId: two!.attendeeId, otherAttendeeId: elsewhere!.attendeeId, kind: "KEEP_TOGETHER", groupTypeId: rooms.id }, actor);
  await assignAttendee(eventId, south.id, elsewhere!.attendeeId, actor);
  const open = () => prisma.attendeeGroupMembership.findMany({ where: { groupId: north.id, endedAt: null, personId: { in: [one!.personId, two!.personId] } } });
  assert((await outcome(placeRegistration(eventId, north.id, one!.registrationId, actor, { overrideReason: "Synthetic household reason" }))) === "KEEP_APART", "keep-apart needs an administrator");
  assert((await open()).length === 0, "nobody was added");
  const shown = await placeRegistration(eventId, north.id, one!.registrationId, actor, { canOverrideKeepApart: true })
    .then(() => null, (error: { details?: { ruleKeys: string[] } }) => error.details ?? null);
  await placeRegistration(eventId, north.id, one!.registrationId, actor, { canOverrideKeepApart: true, overrideReason: "Synthetic household reason", overrideRuleKeys: shown?.ruleKeys });
  const rows = await open();
  assert(rows.length === 2 && rows.every((row) => row.overrideReason === "Synthetic household reason"), "the override is recorded");
  const expected = [one!, two!, uncounted!, rival!, elsewhere!].map((row) => row.personId).sort().join();
  assert(rows.every((row) => [...row.overrideAboutPersonIds].sort().join() === expected), `one set of people on every row: ${JSON.stringify(rows.map((row) => row.overrideAboutPersonIds))}`);
  await prisma.$transaction((tx) => clearOverrideReasonsForPerson(tx, uncounted!.personId));
  assert((await open()).every((row) => row.overrideReason === null), "removing one of them clears the reason everywhere");

  const header = "Registration code,First name,Last name,Group\n";
  const code = (index: number) => `AG-${run}-${index}`;
  const file = `${header}${code(82)},Synthetic,Member 82,Bulk small\n${code(80)},Synthetic,Member 80,Bulk small\n${code(80)},Synthetic,Nobody,Bulk big\nNOPE,Synthetic,Member 1,Bulk big\n`;
  const before = await count();
  const preview = await previewImport(eventId, crews.id, file);
  assert((await count()) === before, "an import preview writes nothing");
  assert(preview.problems.map((row) => row.row).join() === "3,4,5", `the split, the unknown name and code are reported: ${JSON.stringify(preview.problems)}`);
  await applyMoves(eventId, crews.id, preview.moves.map(({ attendeeId, groupId, fromGroupId }) => ({ attendeeId, groupId, fromGroupId })), actor);
  assert((await loadRoster(eventId, small.id)).members.some((member) => member.attendee.id === loner.attendeeId), "the import moved them");
  const marked = await previewImport(eventId, crews.id, `${header}\n${code(82)},Synthetic,Member 82,Not in a group\n\nNOPE,Synthetic,Member 1,'=Bulk big\n`);
  assert(marked.problems.map((row) => row.row).join() === "3,5" && marked.problems[0]!.reason.includes("Bulk small"), `blank lines count, and a grouped person is told: ${JSON.stringify(marked.problems)}`);
  assert((await outcome(previewImport(eventId, crews.id, "Name\nSynthetic\n"))) === "INVALID_FILE", "a file without the columns is refused");
}

/** A full group's line keeps its order and empties on assignment or removal; preferences never block. */
async function waitingLists() {
  const people = [];
  for (let index = 130; index < 135; index += 1) people.push(await makeAttendee(eventId, index));
  const [inside, first, second, third, friend] = people;
  const type = await createGroupType(eventId, typeInput("Waiting"), actor);
  const small = await createGroup(eventId, type.id, input("Waiting small", 1), actor);
  const other = await createGroup(eventId, type.id, input("Waiting other", 9), actor);
  assert((await outcome(addToWaitlist(eventId, small.id, first!.attendeeId, actor))) === "HAS_ROOM", "no line for a group with room");
  await assignAttendee(eventId, small.id, inside!.attendeeId, actor);
  assert((await outcome(addToWaitlist(eventId, small.id, inside!.attendeeId, actor))) === "ALREADY_THERE", "a member does not wait");
  assert((await outcome(addToWaitlist(otherEventId, small.id, first!.attendeeId, actor))) === "NOT_FOUND", "another event's group is refused");
  for (const person of [first!, second!, third!]) await addToWaitlist(eventId, small.id, person.attendeeId, actor);
  const rush = await Promise.all([1, 2].map(() => outcome(addToWaitlist(eventId, small.id, friend!.attendeeId, actor))));
  assert(rush.sort().join() === "ALREADY_THERE,OK", `one place in line each: ${rush.join()}`);
  const line = async () => (await loadRoster(eventId, small.id)).waitlist.map((entry) => entry.attendee.id);
  assert((await line()).join() === [first, second, third, friend].map((row) => row!.attendeeId).join(), "the order added is kept");
  assert((await outcome(assignAttendee(eventId, small.id, first!.attendeeId, actor))) === "GROUP_FULL", "moving in follows the capacity rule");

  const member = (await loadRoster(eventId, small.id)).members[0]!;
  await removeMember(eventId, small.id, member.membershipId, actor);
  await assignAttendee(eventId, small.id, first!.attendeeId, actor);
  const after = await loadRoster(eventId, small.id);
  assert(after.waitlist.map((entry) => entry.attendee.id).join() === [second, third, friend].map((row) => row!.attendeeId).join(), "assignment leaves the line");
  assert(after.waitlistHistory.some((entry) => entry.joined && entry.endedBy === "Synthetic Staff"), "history says they joined");

  await removeFromWaitlist(eventId, small.id, after.waitlist[0]!.id, actor);
  assert((await outcome(removeFromWaitlist(eventId, small.id, after.waitlist[0]!.id, actor))) === "CHANGED", "removing twice is refused");
  await prisma.registration.update({ where: { id: third!.registrationId }, data: { status: "CANCELLED" } });
  assert((await line()).join() === friend!.attendeeId, "a cancelled registration is not in line");
  await prisma.$transaction(async (tx) => {
    await endMembershipsForRemovedAttendees(tx, [friend!.attendeeId], null, new Date());
    await tx.registrationAttendee.delete({ where: { id: friend!.attendeeId } });
  });
  assert((await prisma.attendeeGroupWaitlistEntry.count({ where: { attendeeId: null, endedAt: null, groupId: small.id } })) === 0, "removal ends the place in line");

  /** Makes the group exactly full, joins the line, then leaves it one place bigger than its members. */
  async function addToWaitlistAfterFilling(groupId: string, attendeeId: string) {
    const count = (await loadRoster(eventId, groupId)).members.length;
    await updateGroup(eventId, groupId, input("Waiting small", Math.max(count, 1)), actor);
    await addToWaitlist(eventId, groupId, attendeeId, actor);
    await updateGroup(eventId, groupId, input("Waiting small", count + 1), actor);
  }

  // A preference never blocks, and is listed while unmet.
  await createRule(eventId, { attendeeId: first!.attendeeId, otherAttendeeId: second!.attendeeId, kind: "WOULD_LIKE", groupTypeId: type.id }, actor);
  await assignAttendee(eventId, other.id, second!.attendeeId, actor);
  const state = await loadGroupsState(eventId);
  assert(state.preferences.some((row) => row.groupTypeId === type.id) && !state.violations.some((row) => row.groupTypeId === type.id), "unmet, not broken");
  assert((await loadRoster(eventId, other.id)).preferences.length === 1, "shown on the group's list");

  // What another module holds is read, never written.
  await prisma.eventModule.create({ data: { eventId, moduleKey: "event-sessions" } });
  const session = await prisma.eventSession.create({ data: { eventId, title: "Synthetic class" } });
  const time = await prisma.eventSessionOccurrence.create({ data: { eventId, sessionId: session.id, startsAtLocal: "2027-06-01T10:00", endsAtLocal: "2027-06-01T11:00" } });
  await prisma.eventSessionSignup.create({ data: { eventId, occurrenceId: time.id, registrationId: second!.registrationId, attendeeId: second!.attendeeId } });
  const extras = await loadRosterExtras(eventId, [second!.attendeeId], { room: true });
  assert(extras.shows.sessions && !extras.shows.room && extras.byAttendee[second!.attendeeId]!.sessions!.startsWith("Synthetic class"), "session sign-ups show");

  const property = await prisma.lodgingProperty.create({ data: { id: `ag_property_${run}`, key: `ag-${run}`, name: "Synthetic property", templateVersion: 1 } });
  const lodging = await prisma.eventLodging.create({ data: { eventId, propertyId: property.id, templateVersion: 1 } });
  const bucket = await prisma.eventLodgingBucket.create({ data: { eventId, eventLodgingId: lodging.id, kind: "HOTEL", label: "Synthetic hotel" } });
  const night = new Date("2027-06-01T00:00:00Z");
  await prisma.eventLodgingAssignment.create({ data: { eventId, bucketId: bucket.id, attendeeId: second!.attendeeId, firstNight: night, lastNight: night, source: "STAFF", history: { create: { type: "ASSIGNED", revision: 1 } } } });
  const rooms = await loadRosterExtras(eventId, [second!.attendeeId], { room: true });
  assert(rooms.byAttendee[second!.attendeeId]!.room === "Synthetic hotel (Jun 1)", `the room shows: ${rooms.byAttendee[second!.attendeeId]!.room}`);
  assert(!(await loadRosterExtras(eventId, [second!.attendeeId], { room: false })).byAttendee[second!.attendeeId]!.room, "and not to someone who may not see it");

  // A hard rule replaces a wish, when added and when a corrected name brings both to one pair.
  const [old, renamed, mate] = [await makeAttendee(eventId, 140), await makeAttendee(eventId, 141), await makeAttendee(eventId, 142)];
  const pairRules = (personId: string) => prisma.attendeeGroupRule.findMany({ where: { eventId, removedAt: null, OR: [{ personAId: personId }, { personBId: personId }] } });
  await createRule(eventId, { attendeeId: old!.attendeeId, otherAttendeeId: mate!.attendeeId, kind: "WOULD_LIKE", groupTypeId: type.id }, actor);
  await createRule(eventId, { attendeeId: old!.attendeeId, otherAttendeeId: mate!.attendeeId, kind: "KEEP_APART", groupTypeId: type.id }, actor);
  assert((await pairRules(mate!.personId)).map((rule) => rule.kind).join() === "KEEP_APART", "a hard rule replaces a wish");
  assert((await outcome(createRule(eventId, { attendeeId: old!.attendeeId, otherAttendeeId: mate!.attendeeId, kind: "WOULD_LIKE", groupTypeId: type.id }, actor))) === "RULE_EXISTS", "a wish does not replace a hard rule");

  // The corrected record already has a wish: the hard rule wins, and the place in line moves with its date.
  await createRule(eventId, { attendeeId: renamed!.attendeeId, otherAttendeeId: mate!.attendeeId, kind: "WOULD_LIKE", groupTypeId: type.id }, actor);
  await addToWaitlist(eventId, small.id, old!.attendeeId, actor);
  const before = await prisma.attendeeGroupWaitlistEntry.findFirstOrThrow({ where: { groupId: small.id, attendeeId: old!.attendeeId, endedAt: null } });
  await prisma.registrationAttendee.delete({ where: { id: renamed!.attendeeId } });
  await prisma.$transaction(async (tx) => {
    await carryRulesToReplacedPerson(tx, { eventId, attendeeId: old!.attendeeId, fromPersonId: old!.personId, toPersonId: renamed!.personId });
    await tx.registrationAttendee.update({ where: { id: old!.attendeeId }, data: { personId: renamed!.personId, profileSnapshot: {} } });
  });
  assert((await pairRules(renamed!.personId)).map((rule) => rule.kind).join() === "KEEP_APART", "the hard rule wins the pair");
  const moved = await prisma.attendeeGroupWaitlistEntry.findUniqueOrThrow({ where: { id: before.id } });
  assert(moved.personId === renamed!.personId && moved.addedAt.getTime() === before.addedAt.getTime() && !moved.endedAt, "the place in line follows");
  assert((await line()).includes(old!.attendeeId), "and still shows");

  // A substitute does not inherit the place, and joining does not say the person before them joined.
  const substitute = await prisma.person.create({ data: { id: `ag_person_${eventId}_substitute`, firstName: "Synthetic", lastName: "Substitute" } });
  personIds.push(substitute.id);
  await prisma.registrationAttendee.update({ where: { id: old!.attendeeId }, data: { personId: substitute.id } });
  assert(!(await line()).includes(old!.attendeeId), "a substitute is not in line");
  await updateGroup(eventId, small.id, input("Waiting small", 5), actor);

  // Fill keeps a free place for whoever is waiting, and says so.
  await addToWaitlistAfterFilling(small.id, mate!.attendeeId);
  await assignAttendee(eventId, small.id, old!.attendeeId, actor);
  const outgoing = await prisma.attendeeGroupWaitlistEntry.findUniqueOrThrow({ where: { id: before.id } });
  assert(outgoing.endedAt && !outgoing.joined, "the substituted person did not join");

  await updateGroup(eventId, small.id, input("Waiting small", 5), actor);
  const preview = await previewFill(eventId, type.id);
  assert(preview.reserved.join() === "1 place in Waiting small is kept for its waiting list.", `the preview says what is kept: ${preview.reserved.join()}`);
  assert(!preview.moves.some((move) => move.attendeeId === mate!.attendeeId), "whoever is waiting is left for staff");

  // More waiting than free places: only the first in line are held back, the rest are filled like anyone.
  const later = await makeAttendee(eventId, 143);
  const count = (await loadRoster(eventId, small.id)).members.length;
  await updateGroup(eventId, small.id, input("Waiting small", count), actor);
  await addToWaitlist(eventId, small.id, later.attendeeId, actor);
  await updateGroup(eventId, small.id, input("Waiting small", count + 1), actor);
  assert((await line()).join() === [mate!.attendeeId, later.attendeeId].join(), "two wait for one place");
  // Room for everyone elsewhere.
  await updateGroup(eventId, other.id, input("Waiting other", 500), actor);
  const crowded = await previewFill(eventId, type.id);
  assert(!crowded.moves.some((move) => move.attendeeId === mate!.attendeeId), "the first in line is held back");
  assert(crowded.moves.some((move) => move.attendeeId === later.attendeeId && move.groupId !== small.id), "the next one is filled elsewhere");

  await addToWaitlistAfterFilling(small.id, second!.attendeeId);
  await removeGroup(eventId, small.id, actor);
  assert((await prisma.attendeeGroupWaitlistEntry.count({ where: { groupId: small.id, endedAt: null } })) === 0, "deleting a group empties its line");
}

const input = (name: string, capacity: number) => ({ name, capacity, locationText: "", leaderName: "" });
const members = async (groupId: string) => (await loadGroupsState(eventId)).groups.find((group) => group.id === groupId)!.memberCount;
const codes = (results: PromiseSettledResult<unknown>[]) => results.map((result) => (result.status === "rejected" ? (result.reason as { code?: string }).code ?? String(result.reason) : "OK"));

/** What the check-in desk and a private registration page are given: private types only when asked, one registration at a time. */
async function shownElsewhere() {
  const [one, two] = [await makeAttendee(eventId, 90), await makeAttendee(eventId, 91)];
  const hidden = await createGroupType(eventId, typeInput("Shown hidden"), actor);
  const open = await createGroupType(eventId, typeInput("Shown open", { isPrivate: false }), actor, true);
  const quiet = await createGroup(eventId, hidden.id, input("Quiet room", 8), actor);
  const table = await createGroup(eventId, open.id, { ...input("Table one", 8), locationText: "Hall", leaderName: "Sample Leader" }, actor);
  for (const person of [one, two]) for (const group of [quiet, table]) await assignAttendee(eventId, group.id, person.attendeeId, actor);

  assert((await loadCurrentGroups(eventId)).size === 0, "nothing shows while the module is off");
  await prisma.eventModule.create({ data: { eventId, moduleKey: "attendee-groups" } });
  const names = async (options: Parameters<typeof loadCurrentGroups>[1]) =>
    [...await loadCurrentGroups(eventId, options)].filter(([id]) => id === one.attendeeId || id === two.attendeeId)
      .map(([id, person]) => [id, person.groups.map((group) => group.groupName).join(",")]);
  const registrant = await loadCurrentGroups(eventId, { registrationId: one.registrationId });
  assert([...registrant.keys()].join() === one.attendeeId, "a registration sees only its own people");
  assert(registrant.get(one.attendeeId)!.groups.map((group) => `${group.groupName}|${group.locationText}|${group.leaderName}`).join() === "Table one|Hall|Sample Leader", "private types are left out");
  assert((await names({})).every(([, shown]) => shown === "Table one"), "without permission only open types show");
  assert((await names({ includePrivate: true })).every(([, shown]) => shown === "Quiet room,Table one"), "staff who manage registrations see private types");
  await updateGroupType(eventId, open.id, typeInput("Shown open"), actor, true);
  assert((await loadCurrentGroups(eventId, { registrationId: one.registrationId })).size === 0, "turning Private back on hides the group");
  await prisma.registration.update({ where: { id: one.registrationId }, data: { status: "CANCELLED" } });
  assert(!(await loadCurrentGroups(eventId, { includePrivate: true })).has(one.attendeeId), "a cancelled registration shows nothing");
}

/** Choosing from the private page: only open types, only own people, capacity and waiting lists kept, staff places and rules untouched. */
async function selfChoice() {
  const [me, other, third, paired, partner] = [await makeAttendee(eventId, 200), await makeAttendee(eventId, 201), await makeAttendee(eventId, 202), await makeAttendee(eventId, 203), await makeAttendee(eventId, 204)];
  await prisma.event.update({ where: { id: eventId }, data: { isPublished: true } });
  await prisma.eventModule.upsert({ where: { eventId_moduleKey: { eventId, moduleKey: "attendee-groups" } }, create: { eventId, moduleKey: "attendee-groups" }, update: {} });
  const access = (person: { registrationId: string }) => ({ eventId, registrationId: person.registrationId });
  assert((await outcome(createGroupType(eventId, typeInput("Choose", { isPrivate: false, selfChoice: true }), actor))) === "FORBIDDEN", "only an administrator lets people choose");
  assert(!groupTypeInputSchema.safeParse({ name: "Both", selfChoice: true }).success, "a private type cannot offer a choice");
  // An advisory capacity still limits a registrant.
  const type = await createGroupType(eventId, typeInput("Choose", { isPrivate: false, selfChoice: true, capacityHardLimit: false }), actor, true);
  assert((await outcome(updateGroupType(eventId, type.id, typeInput("Choose", { isPrivate: false, selfChoice: true }), actor))) === "OK", "staff may keep it on");
  await updateGroupType(eventId, type.id, typeInput("Choose", { isPrivate: false, selfChoice: true, capacityHardLimit: false }), actor, true);
  const one = await createGroup(eventId, type.id, input("Choose one", 1), actor);
  const two = await createGroup(eventId, type.id, input("Choose two", 5), actor);
  const mine = async () => (await getSelfChoiceView(access(me))).find((view) => view.groupTypeId === type.id)!;
  const pick = (person: typeof me, groupId: string | null) => chooseGroup(access(person), { groupTypeId: type.id, attendeeIds: [person.attendeeId], groupId });

  assert((await mine()).choosers.map((row) => row.attendeeIds.join()).join() === me.attendeeId, "only this registration's people are offered");
  const rush = await Promise.allSettled([pick(me, one.id), pick(other, one.id)]);
  assert(codes(rush).sort().join() === "GROUP_FULL,OK", `one place goes to one person: ${codes(rush).join()}`);
  const winner = codes(rush)[0] === "OK" ? me : other;
  const loser = winner === me ? other : me;
  await pick(winner, two.id);
  await pick(loser, one.id);
  await pick(loser, null);
  const history = (await loadRoster(eventId, one.id)).history;
  assert(history.every((row) => row.startedBy === "The registrant" && row.endedBy === "The registrant"), "history says the registrant did it");

  assert((await outcome(chooseGroup(access(me), { groupTypeId: type.id, attendeeIds: [third.attendeeId], groupId: two.id }))) === "CHANGED", "another registration's person is refused");
  assert((await outcome(chooseGroup({ eventId: otherEventId, registrationId: me.registrationId }, { groupTypeId: type.id, attendeeIds: [me.attendeeId], groupId: two.id }))) === "NOT_FOUND", "another event is refused");

  // A waiting list keeps its places.
  await pick(third, one.id);
  await addToWaitlist(eventId, one.id, paired.attendeeId, actor);
  await pick(third, null);
  assert((await outcome(pick(loser, one.id))) === "GROUP_FULL", "a free place is kept for the waiting list");

  // A staff place stays, and so does everyone named in a rule, with nothing about the groups sent.
  await pick(me, null);
  await assignAttendee(eventId, two.id, me.attendeeId, actor);
  assert((await mine()).choosers[0]!.locked && (await mine()).groups.length === 0, "a staff place is locked");
  for (const target of [one.id, two.id, null]) assert((await outcome(pick(me, target))) === "FORBIDDEN", "a staff place is not changed");
  for (const kind of ["KEEP_APART", "KEEP_TOGETHER"] as const) {
    const rule = await createRule(eventId, { kind, groupTypeId: type.id, attendeeId: third.attendeeId, otherAttendeeId: partner.attendeeId }, actor);
    for (const person of [third, partner]) assert((await outcome(pick(person, two.id))) === "FORBIDDEN", `${kind}: staff place them`);
    await removeRule(eventId, rule.id, actor, true);
  }
  await pick(third, two.id);

  // Staff adding someone to the group they chose makes it a staff place.
  assert((await placeRegistration(eventId, two.id, third.registrationId, actor)).added === 1, "staff take over a chosen place");
  assert((await outcome(pick(third, null))) === "FORBIDDEN", "and it stays");
  for (const row of await prisma.attendeeGroupMembership.findMany({ where: { groupTypeId: type.id, personId: third.personId, endedAt: null } })) {
    await removeMember(eventId, row.groupId, row.id, actor);
  }

  // The same person on a second registration: that link neither sees nor changes the first one's choice.
  await pick(third, two.id);
  const extra = await makeAttendee(eventId, 205);
  await prisma.registrationAttendee.update({ where: { id: extra.attendeeId }, data: { personId: third.personId } });
  const seen = (await getSelfChoiceView(access(extra))).find((view) => view.groupTypeId === type.id)!;
  assert(seen.choosers[0]!.locked && seen.choosers[0]!.groupId === null && seen.groups.length === 0, "the other registration learns nothing");
  assert((await outcome(chooseGroup(access(extra), { groupTypeId: type.id, attendeeIds: [extra.attendeeId], groupId: null }))) === "FORBIDDEN", "and changes nothing");
  await prisma.registration.update({ where: { id: extra.registrationId }, data: { status: "CANCELLED" } });

  // A household that stays together: split across groups it can still leave, and a staff place for anyone keeps it with staff.
  const [parent, child] = [await makeAttendee(eventId, 206), await makeAttendee(eventId, 207)];
  await prisma.registrationAttendee.update({ where: { id: child.attendeeId }, data: { registrationId: parent.registrationId } });
  const household = () => getSelfChoiceView(access(parent)).then((views) => views.find((view) => view.groupTypeId === type.id)!.choosers);
  await pick(parent, two.id);
  await chooseGroup(access(parent), { groupTypeId: type.id, attendeeIds: [child.attendeeId], groupId: (await createGroup(eventId, type.id, input("Choose three", 5), actor)).id });
  await updateGroupType(eventId, type.id, typeInput("Choose", { isPrivate: false, selfChoice: true, capacityHardLimit: false, keepRegistrationsTogether: true }), actor, true);
  assert((await household())[0]!.split && !(await household())[0]!.locked, "a split household is shown as split");
  await chooseGroup(access(parent), { groupTypeId: type.id, attendeeIds: [parent.attendeeId, child.attendeeId], groupId: null });
  assert(!(await household())[0]!.split && (await household())[0]!.groupId === null, "and can leave");
  await prisma.registrationAttendee.update({ where: { id: parent.attendeeId }, data: { profileSnapshot: { ageOnEventDate: 40 } } });
  await prisma.registrationAttendee.update({ where: { id: child.attendeeId }, data: { profileSnapshot: { ageOnEventDate: 8 } } });
  await assignAttendee(eventId, two.id, child.attendeeId, actor);
  await updateGroupType(eventId, type.id, typeInput("Choose", { isPrivate: false, selfChoice: true, capacityHardLimit: false, keepRegistrationsTogether: true, minimumAge: 18 }), actor, true);
  assert((await household())[0]!.locked, "a staff place for someone no longer eligible keeps the household with staff");
  await updateGroupType(eventId, type.id, typeInput("Choose", { isPrivate: false, selfChoice: true, capacityHardLimit: false }), actor, true);

  // Closed once the event starts, once Private is on again, and for a cancelled registration.
  const { startsAt } = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  await prisma.event.update({ where: { id: eventId }, data: { startsAt: new Date(Date.now() - 60_000) } });
  assert((await getSelfChoiceView(access(third))).length === 0 && (await outcome(pick(third, null))) === "NOT_FOUND", "closed once the event starts");
  await prisma.event.update({ where: { id: eventId }, data: { startsAt } });
  await updateGroupType(eventId, type.id, typeInput("Choose"), actor, true);
  assert((await outcome(pick(third, null))) === "NOT_FOUND", "a private type offers no choice");
  await removeGroupType(eventId, type.id, actor);
}

/** Every team a club registered goes into one group together, or nobody does. */
async function wholeClub() {
  const organization = await prisma.organization.create({ data: { id: `ag_club_${run}`, type: "CLUB", name: "Synthetic Club", normalizedName: `synthetic club ${run}` } });
  const teams = [];
  for (const [index, teamKey] of [[210, "red"], [211, "blue"]] as const) {
    const person = await makeAttendee(eventId, index);
    await prisma.clubEventRegistration.create({ data: { eventId, organizationId: organization.id, registrationId: person.registrationId, teamName: teamKey, teamKey } });
    teams.push(person);
  }
  const type = await createGroupType(eventId, typeInput("Campsite"), actor);
  const tiny = await createGroup(eventId, type.id, input("Tiny", 1), actor);
  const field = await createGroup(eventId, type.id, input("Field", 10), actor);
  const club = (await loadGroupsState(eventId)).clubs.find((row) => row.id === organization.id)!;
  assert(club.registrationIds.length === 2, "one club, both teams");
  assert((await outcome(placeClub(eventId, tiny.id, organization.id, actor))) === "GROUP_FULL" && (await members(tiny.id)) === 0, "all or none");
  assert((await outcome(placeClub(eventId, field.id, "missing", actor))) === "NOT_ELIGIBLE", "a club with nobody registered adds nothing");
  assert((await outcome(placeClub(otherEventId, field.id, organization.id, actor))) === "NOT_FOUND", "another event's group is refused");
  assert((await placeClub(eventId, field.id, organization.id, actor)).added === 2 && (await members(field.id)) === 2, "everyone is added");
  assert((await placeClub(eventId, field.id, organization.id, actor)).added === 0, "adding again changes nothing");
  await removeGroupType(eventId, type.id, actor);
}

async function main() {
  await prisma.user.create({ data: { id: actor, email: `${actor}@example.invalid`, displayName: "Synthetic Staff" } });
  for (const id of [eventId, otherEventId]) {
    await prisma.event.create({
      data: { id, slug: id.replaceAll("_", "-"), name: "Synthetic groups event", startsAt: new Date("2027-06-01T15:00:00Z"), endsAt: new Date("2027-06-03T18:00:00Z"), timezone: "America/Chicago" },
    });
  }
  const people = [];
  for (let index = 0; index < 12; index += 1) people.push(await makeAttendee(eventId, index));
  const stranger = await makeAttendee(otherEventId, 100);

  const type = await createGroupType(eventId, typeInput("Team", { defaultCapacity: 4 }), actor);
  const red = await createGroup(eventId, type.id, input("Red", 4), actor);
  const blue = await createGroup(eventId, type.id, input("Blue", 20), actor);

  const rush = await Promise.allSettled(people.map((person) => assignAttendee(eventId, red.id, person.attendeeId, actor)));
  assert(codes(rush).filter((code) => code === "OK").length === 4, `exactly four fit: ${codes(rush).join(",")}`);
  assert(codes(rush).filter((code) => code === "GROUP_FULL").length === 8, `the rest are told it is full: ${codes(rush).join(",")}`);
  assert((await members(red.id)) === 4, "Red holds four");

  const free = people.filter((_, index) => rush[index]!.status === "rejected");
  const one = free[0]!;
  const green = await createGroup(eventId, type.id, input("Green", 20), actor);
  const twice = await Promise.allSettled([blue.id, green.id, blue.id, green.id].map((groupId) => assignAttendee(eventId, groupId, one.attendeeId, actor)));
  assert(codes(twice).every((code) => code === "OK"), `each add is a move: ${codes(twice).join(",")}`);
  assert((await prisma.attendeeGroupMembership.count({ where: { groupTypeId: type.id, personId: one.personId, endedAt: null } })) === 1, "one current group per type");
  const second = await prisma.attendeeGroupMembership
    .create({ data: { eventId, groupTypeId: type.id, groupId: red.id, personId: one.personId, attendeeId: one.attendeeId, startedByUserId: actor } })
    .then(() => "created", () => "refused");
  assert(second === "refused", "the database refuses a second current membership");

  const race = await Promise.allSettled([
    updateGroup(eventId, blue.id, input("Blue", 2), actor),
    ...free.slice(1, 6).map((person) => assignAttendee(eventId, blue.id, person.attendeeId, actor)),
  ]);
  const blueRow = await prisma.attendeeGroup.findUniqueOrThrow({ where: { id: blue.id } });
  assert((await members(blue.id)) <= blueRow.capacity, `capacity ${blueRow.capacity} is never below the members: ${codes(race).join(",")}`);

  const roster = await loadRoster(eventId, red.id);
  const [first, gone, cancelled] = roster.members;
  await assignAttendee(eventId, green.id, first!.attendee.id, actor);
  await removeMember(eventId, red.id, gone!.membershipId, actor);
  const again = await removeMember(eventId, red.id, gone!.membershipId, actor).then(() => "OK", (error: { code?: string }) => error.code);
  assert(again === "CHANGED", "removing twice is refused");
  const ended = await prisma.attendeeGroupMembership.findMany({ where: { groupId: red.id, endedAt: { not: null } } });
  assert(ended.length === 2 && ended.every((row) => row.endedByUserId === actor), "moved and removed rows are kept with who did it");

  const cancelledPerson = people.find((person) => person.attendeeId === cancelled!.attendee.id)!;
  assert((await members(red.id)) === 2, "two remain");
  await prisma.registration.update({ where: { id: cancelledPerson.registrationId }, data: { status: "CANCELLED" } });
  assert((await members(red.id)) === 1, "a cancelled registration leaves the count");
  const refused = await assignAttendee(eventId, green.id, cancelledPerson.attendeeId, actor).then(() => "OK", (error: { code?: string }) => error.code);
  assert(refused === "NOT_ELIGIBLE", "a cancelled registration cannot be assigned");
  await prisma.registrationAttendee.delete({ where: { id: cancelledPerson.attendeeId } });
  const after = await loadRoster(eventId, red.id);
  assert(after.history.some((entry) => entry.name.includes("Member")) && after.history.length === 4, "history survives the attendee row");

  for (const [groupId, attendeeId, code] of [[green.id, stranger.attendeeId, "NOT_ELIGIBLE"], ["missing", one.attendeeId, "NOT_FOUND"]] as const) {
    const result = await assignAttendee(eventId, groupId, attendeeId, actor).then(() => "OK", (error: { code?: string }) => error.code);
    assert(result === code, `refused with ${code}, got ${result}`);
  }
  const crossEvent = await assignAttendee(otherEventId, green.id, stranger.attendeeId, actor).then(() => "OK", (error: { code?: string }) => error.code);
  assert(crossEvent === "NOT_FOUND", "another event cannot use this group");

  // A substitution gives the attendee row to another person: the old membership stops counting, and history keeps the name.
  const swapType = await createGroupType(eventId, typeInput("Crew", { defaultCapacity: 1 }), actor);
  const crew = await createGroup(eventId, swapType.id, input("Crew one", 1), actor);
  // Fresh people: who got into the full group above is not fixed, and one of those is deleted.
  const [leaving, waiting] = [await makeAttendee(eventId, 120), await makeAttendee(eventId, 121)];
  await prisma.registration.updateMany({ where: { id: { in: [leaving.registrationId, waiting.registrationId] } }, data: { status: "CONFIRMED" } });
  await assignAttendee(eventId, crew.id, leaving.attendeeId, actor);
  const replacement = await prisma.person.create({ data: { id: `ag_person_${eventId}_replacement`, firstName: "Synthetic", lastName: "Replacement" } });
  personIds.push(replacement.id);
  await prisma.registrationAttendee.update({ where: { id: leaving.attendeeId }, data: { personId: replacement.id, profileSnapshot: { firstName: "Synthetic", lastName: "Replacement" } } });
  assert((await members(crew.id)) === 0, "a substituted attendee row no longer counts");
  const swapped = await loadRoster(eventId, crew.id);
  assert(swapped.members.length === 0 && swapped.history[0]!.name === "Synthetic Member 120" && !swapped.history[0]!.counted, "history still names who was added");
  await assignAttendee(eventId, crew.id, leaving.attendeeId, actor);
  const openRows = () => prisma.attendeeGroupMembership.findMany({ where: { groupId: crew.id, endedAt: null } });
  assert((await openRows()).map((row) => row.personId).join() === replacement.id, "assigning the replacement closes the old row");
  const full = await assignAttendee(eventId, crew.id, waiting.attendeeId, actor).then(() => "OK", (error: { code?: string }) => error.code);
  assert(full === "GROUP_FULL", `the replacement holds the one place, got ${full}`);

  // An anonymized person's name does not come back from the registration's own copy.
  await prisma.person.update({ where: { id: replacement.id }, data: { firstName: "Removed", lastName: "Person", anonymizedAt: new Date() } });
  const hidden = await loadRoster(eventId, crew.id);
  assert(!JSON.stringify([hidden.members, hidden.history.filter((entry) => entry.counted)]).includes("Replacement"), "anonymized names stay hidden");

  // Removing an attendee from a registration ends the membership before the row goes.
  await prisma.$transaction(async (tx) => {
    await endMembershipsForRemovedAttendees(tx, [leaving.attendeeId], null, new Date());
    await tx.registrationAttendee.delete({ where: { id: leaving.attendeeId } });
  });
  assert((await openRows()).length === 0, "no open membership is left behind");
  assert((await loadRoster(eventId, crew.id)).history.every((entry) => entry.endedAt !== null), "history says when each left");

  await constraints();
  await lists();
  await bulk();
  await shownElsewhere();
  await waitingLists();
  await selfChoice();
  await wholeClub();

  await prisma.event.delete({ where: { id: eventId } });
  for (const count of [
    await prisma.attendeeGroupType.count({ where: { eventId } }),
    await prisma.attendeeGroup.count({ where: { eventId } }),
    await prisma.attendeeGroupMembership.count({ where: { eventId } }),
    await prisma.attendeeGroupRule.count({ where: { eventId } }),
    await prisma.attendeeGroupWaitlistEntry.count({ where: { eventId } }),
  ]) assert(count === 0, "deleting the event removes every row");

  console.log("Attendee groups checks passed.");
}

async function cleanup() {
  await prisma.event.deleteMany({ where: { id: { in: [eventId, otherEventId] } } });
  await prisma.lodgingProperty.deleteMany({ where: { id: `ag_property_${run}` } });
  await prisma.personMerge.deleteMany({ where: { primaryPersonId: { in: personIds } } });
  await prisma.person.deleteMany({ where: { id: { in: personIds } } });
  await prisma.organization.deleteMany({ where: { id: `ag_club_${run}` } });
  await prisma.user.deleteMany({ where: { id: actor } }).catch(() => undefined);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
