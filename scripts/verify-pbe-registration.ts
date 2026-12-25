/**
 * Proves the Pathfinder Bible Experience registration (#809) against a real PostgreSQL database, where the unit
 * tests' in-memory stand-ins can't:
 *
 * - the starter template creates an event with team rules, the two Area sites, the December 18 deadline and the form;
 * - a club registers two teams with different names; a duplicate name is refused (any case or spacing), across clubs
 *   too, and two clubs racing for one name give exactly one winner (the partial unique index);
 * - team size: 1 and 8 refused, 2 and 7 accepted, coaches never counted, a second alternate refused;
 * - a member who is 20 on 2026-01-01 is refused by name, one who is 19 on that date is accepted though older at the event;
 * - a team member or alternate is on one team of a club only (a coach may lead several), and two racing submits of one person give one;
 * - a director edit keeps every rule;
 * - the settings can't be changed under registered teams, nor while drafts or classes would be stranded, and a settings
 *   save racing a team submit never leaves a named team on an event without teams;
 * - the table constraints: a named team's key is unique in the event, and a name and key go together;
 * - results entry, audit, the director's read-only view, the staff report and CSV;
 * - the printed form, filled and blank, renders;
 * - billing and church views list each team on its own and group a club's teams together;
 * - an event without team rules behaves exactly as a club event always has;
 * - a coach on two teams of one club counts and pays once, on the team registered first (#2080): one seat, one charge, the
 *   later team's row kept on its roster and printed form, check-in lists them once, an edit keeps it, and cancelling the
 *   first team moves the seat and the charge to the second, where they stay when the first is reinstated, a coach added to
 *   the earlier team is not charged there, and a team promoted from the waitlist gives way to the seat another team holds.
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:pbe-registration
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrismaClient, RegistrationFormStatus } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-pbe-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const P = `pbe_${randomUUID().slice(0, 8)}`;
const S = P.replace(/_/g, "-");
const staffUserId = `${P}_staff`;
const actor = { userId: staffUserId, actAsId: `${P}_actas` };
const plainEventId = `${P}_plain_event`;
const raceEventIds: string[] = [];
const now = new Date("2026-10-20T15:00:00Z");
const clubOf = (key: string) => `${P}_club_${key}`;
const churchId = `${P}_church`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function caught(promise: Promise<unknown>) {
  return promise.then(() => null, (error: unknown) => error);
}

async function expectCode(promise: Promise<unknown>, code: string, message: string, includes: string[] = []) {
  const error = await caught(promise);
  const found = error && typeof error === "object" && "code" in error ? String((error as { code: string }).code) : "";
  assert(found === code, `${message}: expected ${code}, got ${String(error)}`);
  for (const text of includes) assert(String((error as Error).message).includes(text), `${message}: the message should say "${text}", got "${(error as Error).message}"`);
}

const dbError = (error: unknown) => (error instanceof Error ? error.message : String(error));

let templateIdsBefore = new Set<string>();

async function cleanup() {
  const events = await prisma.event.findMany({ where: { OR: [{ id: { startsWith: `${P}_` } }, { slug: { startsWith: `${S}-` } }] }, select: { id: true } });
  const eventIds = [...new Set([...events.map((event) => event.id), plainEventId, ...raceEventIds])];
  const registrationIds = (await prisma.registration.findMany({ where: { eventId: { in: eventIds } }, select: { id: true } })).map((row) => row.id);
  await prisma.messageOutbox.deleteMany({ where: { registrationId: { in: registrationIds } } });
  // Amendment records are immutable by trigger; this script's own synthetic rows are removed with the trigger off for that
  // one transaction, and it is back on before anything else can write.
  await prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE "RegistrationOperation" DISABLE TRIGGER "RegistrationOperation_immutable"'),
    prisma.registrationOperation.deleteMany({ where: { eventId: { in: eventIds } } }),
    prisma.$executeRawUnsafe('ALTER TABLE "RegistrationOperation" ENABLE TRIGGER "RegistrationOperation_immutable"'),
  ]);
  await prisma.auditLog.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { actorUserId: staffUserId }] } });
  await prisma.clubRegistrationDraft.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.clubEventRegistration.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.eventTemplateApplication.deleteMany({ where: { actorUserId: staffUserId } });
  await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  const templates = await prisma.eventTemplate.findMany({ where: { createdByUserId: staffUserId }, select: { id: true } });
  const created = templates.map((template) => template.id).filter((id) => !templateIdsBefore.has(id));
  await prisma.eventTemplateVersion.deleteMany({ where: { templateId: { in: created } } });
  await prisma.eventTemplate.deleteMany({ where: { id: { in: created } } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { startsWith: `${P}_` } } });
  await prisma.clubDirectorGrant.deleteMany({ where: { organizationId: { startsWith: `${P}_club_` } } });
  await prisma.memberTransfer.deleteMany({ where: { toOrganizationId: { startsWith: `${P}_club_` } } });
  await prisma.organization.deleteMany({ where: { id: { startsWith: `${P}_club_` } } });
  await prisma.organization.deleteMany({ where: { id: churchId } });
  await prisma.person.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.person.deleteMany({ where: { normalizedEmail: { startsWith: "pbe-" } } });
  await prisma.person.deleteMany({ where: { firstName: { startsWith: "Pbe" } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.user.deleteMany({ where: { id: staffUserId } });
}

async function main() {
  const { sealBirthDate } = await import("../modules/club-rosters/birth-dates");
  const { clubAttendeeClientId, clubGuestClientId } = await import("../modules/club-registrations/domain");
  const club = await import("../modules/club-registrations/repository");
  const { addStarterEventTemplates } = await import("../modules/event-templates/starter-repository");
  const { applyEventTemplate } = await import("../modules/event-templates/repository");
  const { getTeamSettings, saveTeamSettings } = await import("../modules/club-teams/settings-repository");
  const { saveTeamResult, listTeamResults, getResultsForRegistration } = await import("../modules/club-teams/results-repository");
  const { teamResultsCsvRows } = await import("../modules/club-teams/results-domain");
  const { loadFilledTeamForm, loadBlankTeamForm } = await import("../modules/club-teams/team-form-repository");
  const { TeamFormSheet } = await import("../components/team-form-sheet");
  const { churchAmountsOwedCsvRows } = await import("../modules/club-registrations/church-owed");
  const { getBillingResponsibilityView, setInvoiceGrouping, resolveEventBillingResponsibility } = await import("../modules/billing-responsibility/repository");
  const { loadReconciliationFacts } = await import("../modules/attendance-reconciliation/repository");
  const { getClubPacketData } = await import("../modules/reporting/club-packet-repository");
  const { createDirectorClubPass } = await import("../modules/checkin/club-pass-repository");
  const { listClubAssignments } = await import("../modules/club-registrations/assignments-repository");
  const honors = await import("../modules/honors/repository");
  const { updateTieredRegistrationAnswersWithClient } = await import("../modules/attendee-accounts/answer-update-repository");

  templateIdsBefore = new Set((await prisma.eventTemplate.findMany({ select: { id: true } })).map((row) => row.id));
  await cleanup();
  await prisma.user.create({ data: { id: staffUserId, email: `${P}-staff@example.test`, displayName: "PBE Check Staff", globalRole: "SYSTEM_ADMIN" } });
  await prisma.organization.create({ data: { id: churchId, type: "CHURCH", name: `Pbe Church ${P}`, normalizedName: `pbe church ${P}` } });
  const clubKeys = ["a", "b", "c", "d", "e", "f", "g", "h", "i"] as const;
  await prisma.organization.createMany({
    data: clubKeys.map((key) => ({ id: clubOf(key), type: "CLUB" as const, name: `Pbe Club ${key} ${P}`, normalizedName: `pbe club ${key} ${P}`, parentOrganizationId: churchId })),
  });

  // Roster: people are born so their age on 2026-01-01 is what the checks need.
  const born = {
    youth: sealBirthDate("2013-06-01"),
    // 20 on 2026-01-01 (turns 20 on 2025-12-31), so too old; 19 on 2026-01-01 (turns 20 on 2026-01-02), so still eligible.
    twenty: sealBirthDate("2005-12-31"),
    nineteen: sealBirthDate("2006-01-02"),
    // 18 on 2026-01-01 (turned 18 on 2025-06-01).
    eighteen: sealBirthDate("2007-06-01"),
    // 17 on 2026-01-01 (turns 18 on 2026-06-01).
    seventeen: sealBirthDate("2008-06-01"),
    adult: sealBirthDate("1985-03-02"),
  };
  const members = new Map<string, string>();
  const personOf = new Map<string, string>();
  async function addMember(club: string, key: string, kind: keyof typeof born, type: "YOUTH" | "STAFF", first: string, last: string) {
    const person = await prisma.person.create({ data: { id: `${P}_${club}_${key}`, firstName: first, lastName: last } });
    const member = await prisma.clubRosterMember.create({
      data: { organizationId: clubOf(club), clubYear: "2026-27", personId: person.id, attendeeType: type, role: type === "STAFF" ? "Counselor" : "Pathfinder", sealedBirthDate: born[kind], source: "DIRECTOR" },
    });
    members.set(`${club}:${key}`, member.id);
    personOf.set(`${club}:${key}`, person.id);
  }
  for (let index = 1; index <= 16; index += 1) await addMember("a", `y${index}`, "youth", "YOUTH", "PbeAlex", `Aa${index}`);
  await addMember("a", "twenty", "twenty", "YOUTH", "PbeOlder", "Twenty");
  await addMember("a", "nineteen", "nineteen", "YOUTH", "PbeEdge", "Nineteen");
  await addMember("a", "coach1", "adult", "STAFF", "PbeCoach", "One");
  await addMember("a", "coach2", "adult", "STAFF", "PbeCoach", "Two");
  for (let index = 1; index <= 9; index += 1) await addMember("b", `y${index}`, "youth", "YOUTH", "PbeBlake", `Bb${index}`);
  await addMember("b", "coach1", "adult", "STAFF", "PbeCoach", "Three");
  await addMember("b", "coach2", "adult", "STAFF", "PbeCoach", "Four");
  for (let index = 1; index <= 5; index += 1) await addMember("c", `y${index}`, "youth", "YOUTH", "PbeCory", `Cc${index}`);
  await addMember("c", "coach1", "adult", "STAFF", "PbeCoach", "Five");
  // Club d: the people for the role, guest, amend-race and staff-amendment checks.
  for (let index = 1; index <= 9; index += 1) await addMember("d", `y${index}`, "youth", "YOUTH", "PbeDana", `Dd${index}`);
  await addMember("d", "staff13", "youth", "STAFF", "PbeStaffKid", "Thirteen");
  await addMember("d", "staff13b", "youth", "STAFF", "PbeStaffKid", "ThirteenB");
  await addMember("d", "staff18", "eighteen", "STAFF", "PbeStaffTlt", "Eighteen");
  await addMember("d", "coach1", "adult", "STAFF", "PbeCoach", "Six");
  // Clubs e and f: the Area Coordinator permission checks (e), and the single-team event with rules (f).
  await addMember("e", "tlt18", "eighteen", "YOUTH", "PbeTlt", "Eighteen");
  await addMember("e", "tlt18b", "eighteen", "YOUTH", "PbeTltB", "Eighteen");
  for (const key of ["u17", "u17b", "u17c"]) await addMember("e", key, "seventeen", "YOUTH", "PbeSeventeen", key.toUpperCase());
  await addMember("e", "tlt18c", "eighteen", "YOUTH", "PbeTltC", "Eighteen");
  for (const key of ["u17d", "u17e", "u17f"]) await addMember("e", key, "seventeen", "YOUTH", "PbeSeventeen", key.toUpperCase());
  await addMember("e", "tlt18d", "eighteen", "YOUTH", "PbeTltD", "Eighteen");
  for (const key of ["u17g", "u17h"]) await addMember("e", key, "seventeen", "YOUTH", "PbeSeventeen", key.toUpperCase());
  await addMember("e", "coach1", "adult", "STAFF", "PbeCoach", "Seven");
  // For the approval-request switch check (#1016).
  await addMember("e", "tlt18s", "eighteen", "YOUTH", "PbeTltS", "Eighteen");
  for (const key of ["u17s1", "u17s2"]) await addMember("e", key, "seventeen", "YOUTH", "PbeSeventeen", key.toUpperCase());
  for (let index = 1; index <= 10; index += 1) await addMember("f", `y${index}`, "youth", "YOUTH", "PbeFran", `Ff${index}`);
  // 19 on the solo event's day (born 2007-06-01), so a team member who needs the Area Coordinator's permission there.
  await addMember("f", "tlt19", "eighteen", "YOUTH", "PbeFranTlt", "Nineteen");
  // Club g: the partner club checks (#963).
  for (let index = 1; index <= 6; index += 1) await addMember("g", `y${index}`, "youth", "YOUTH", "PbeGina", `Gg${index}`);
  const clientId = (club: string, key: string) => clubAttendeeClientId(members.get(`${club}:${key}`)!);

  // 1. The starter template creates the event: team rules, two sites, the deadline, the form.
  await addStarterEventTemplates(staffUserId);
  const template = await prisma.eventTemplate.findFirstOrThrow({ where: { versions: { some: { payload: { path: ["starterKey"], equals: "pathfinder_bible_experience" } } } } });
  const applied = await applyEventTemplate(template.id, staffUserId, {
    name: `Pbe check ${P}`, slug: `${S}-pbe`, startsOn: "2027-01-17", endsOn: "2027-01-17", requestKey: `${P}-apply-key-1`,
  });
  assert(applied.event, "the template creates an event");
  const eventId = applied.event.id;
  // These checks cover coaches and the Yes/No release, which the form no longer asks (#1044): put them back as an older form version.
  await (await import("./support/pbe-legacy-form")).restoreLegacyPbeFields(prisma, eventId);
  const settings = await getTeamSettings(eventId);
  assert(settings?.allowMultipleTeams && settings.minTeamMembers === 2 && settings.maxTeamMembers === 7 && settings.maxAlternates === 1
    && settings.ageAsOf === "2026-01-01" && settings.maxMemberAge === 19, "the event has the Pathfinder Bible Experience team rules");
  assert(settings.levelInfo.length === 2 && settings.booksLine.startsWith("The Book of Mark"), "the level dates and the books line are carried");
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  assert(event.registrationClosesOn === "2026-12-18" && event.audience === "CLUB" && event.billingMode === "DEFERRED_ORGANIZATION_INVOICE" && !event.isPublished, "the deadline, audience and church billing are set, unpublished");
  const sites = await prisma.eventLocation.findMany({ where: { eventId }, orderBy: { sortOrder: "asc" } });
  assert(sites.map((site) => site.name).join() === "Missouri,Iowa" && sites.every((site) => site.address === null && site.isActive), "Missouri and Iowa are active sites with the venue unknown");
  const form = await prisma.registrationForm.findFirstOrThrow({ where: { eventId }, include: { versions: true } });
  assert(form.versions.length === 1, "the form was created from the template");
  // Staff publish the form and event (a human step); here it is done directly.
  await prisma.registrationFormVersion.updateMany({ where: { formId: form.id }, data: { status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date() } });
  await prisma.registrationForm.update({ where: { id: form.id }, data: { status: RegistrationFormStatus.PUBLISHED } });
  await prisma.event.update({ where: { id: eventId }, data: { isPublished: true } });
  const versionId = form.versions[0]!.id;
  const [missouri, iowa] = sites;
  console.log("ok  the starter template creates the event with its team rules, two sites, deadline and form");

  type Person = { client: string; role?: string; alternate?: boolean };
  const person = (club: string, key: string, role = "Pathfinder", alternate = false): Person => ({ client: clientId(club, key), role, alternate });
  const coach = (club: string, key: string): Person => ({ client: clientId(club, key), role: "Coach" });
  const input = (people: Person[], extra: Record<string, unknown> = {}) => ({
    versionId,
    idempotencyKey: randomUUID(),
    responses: {
      director_name: "Pbe Director", email: "pbe-director@example.test", phone: "515-555-0100",
      coordinator_name: "Pbe Coordinator", coordinator_address: "1 Synthetic Road", coordinator_city: "Testville", coordinator_state: "IA", coordinator_zip: "50000",
      coordinator_phone: "515-555-0101", coordinator_email: "pbe-coordinator@example.test",
      director_confirmation: true, photo_video_release: "Yes", ...extra,
    },
    attendees: people.map((entry) => ({ clientId: entry.client, responses: { attendee_type: entry.role ?? "Pathfinder", ...(entry.alternate ? { alternate: true } : {}) } })),
    website: "" as const,
  });
  const draftKey = () => randomUUID().replaceAll("-", "");
  const submit = (clubKey: string, teamName: string, people: Person[], site = missouri!.id, extra: Record<string, unknown> = {}) =>
    club.submitClubRegistration(clubOf(clubKey), eventId, actor, input(people, extra), now, { locationId: site, teamName, draftKey: draftKey() });
  const rowOf = (clubKey: string, teamName: string) => prisma.clubEventRegistration.findFirstOrThrow({
    where: { eventId, organizationId: clubOf(clubKey), teamName }, include: { registration: { include: { attendees: true } } },
  });
  const registrationCount = () => prisma.clubEventRegistration.count({ where: { eventId } });

  // 2. A club registers two teams with different names; the draft of each is its own.
  const draftA1 = draftKey();
  await club.saveClubRegistrationDraft(clubOf("a"), eventId, actor, {
    selectedMemberIds: [members.get("a:y1")!], guests: [], responses: {}, attendeeResponses: {}, baseRevision: 0, saveId: randomUUID(), draftKey: draftA1, teamName: "Bible Bees",
  });
  const draftA2 = draftKey();
  await club.saveClubRegistrationDraft(clubOf("a"), eventId, actor, {
    selectedMemberIds: [members.get("a:y3")!], guests: [], responses: {}, attendeeResponses: {}, baseRevision: 0, saveId: randomUUID(), draftKey: draftA2, teamName: "Sword Drill",
  });
  assert(await prisma.clubRegistrationDraft.count({ where: { eventId, organizationId: clubOf("a") } }) === 2, "a club keeps one draft for each team it is starting");
  await club.submitClubRegistration(clubOf("a"), eventId, actor, input([person("a", "y1"), person("a", "y2"), coach("a", "coach1")]), now, { locationId: missouri!.id, teamName: "  Bible   Bees ", draftKey: draftA1 });
  await club.submitClubRegistration(clubOf("a"), eventId, actor, input([person("a", "y3"), person("a", "y4")]), now, { locationId: iowa!.id, teamName: "Sword Drill", draftKey: draftA2 });
  assert(await registrationCount() === 2, "two teams of one club are two registrations");
  const bees = await rowOf("a", "Bible Bees");
  assert(bees.teamKey === "bible bees" && bees.teamName === "Bible Bees", "the team name is cleaned and its key normalized");
  assert(await prisma.clubRegistrationDraft.count({ where: { eventId, organizationId: clubOf("a") } }) === 0, "each submit removed its own team's draft");
  const roles = bees.registration.attendees.map((attendee) => (attendee.profileSnapshot as { teamRole?: string }).teamRole).sort();
  assert(roles.join() === "COACH,MEMBER,MEMBER", `each person's role is kept on the registration, got ${roles.join()}`);
  assert(Number(bees.registration.totalAmount) === 0, "the event is free");
  console.log("ok  a club registers two teams with different names, each with its own draft");

  // 3. Duplicate names are refused, in any case or spacing, and across clubs.
  await expectCode(submit("b", "BIBLE bees", [person("b", "y1"), person("b", "y2")]), "CLUB_TEAM_NAME_TAKEN", "another club cannot reuse a team's name", ["already registered for this event"]);
  await expectCode(submit("a", "bible BEES", [person("a", "y6"), person("a", "y7")]), "CLUB_ALREADY_REGISTERED", "a club cannot register the same team name again");
  await expectCode(submit("b", "   ", [person("b", "y1"), person("b", "y2")]), "TEAM_INVALID", "a team needs a name");
  assert(await registrationCount() === 2, "refused names created nothing");
  console.log("ok  a duplicate team name is refused, case and spacing aside, across clubs too");

  // 4. Team size: 1 and 8 refused, 2 to 7 accepted, coaches never counted, a second alternate refused.
  await expectCode(submit("b", "One Only", [person("b", "y1")]), "TEAM_RULES", "one team member is refused", ["at least 2 team members", "this one has 1"]);
  await expectCode(submit("b", "One And Coaches", [person("b", "y1"), coach("b", "coach1"), coach("b", "coach2")]), "TEAM_RULES", "coaches do not make a team", ["this one has 1", "Coaches don't count"]);
  await expectCode(submit("b", "Eight", Array.from({ length: 8 }, (_, index) => person("b", `y${index + 1}`))), "TEAM_RULES", "eight team members are refused", ["at most 7 team members", "this one has 8"]);
  const seven = Array.from({ length: 7 }, (_, index) => person("b", `y${index + 1}`, "Pathfinder", index === 6));
  await submit("b", "Quiz Kids", [...seven, coach("b", "coach1"), coach("b", "coach2")]);
  const quiz = await rowOf("b", "Quiz Kids");
  assert(quiz.registration.attendees.length === 9, "seven team members, an alternate among them, and two coaches registered");
  await submit("c", "Pair", [person("c", "y1"), person("c", "y2")], iowa!.id);
  await expectCode(submit("b", "Two Alts", [person("b", "y8", "Pathfinder", true), person("b", "y9", "Pathfinder", true), coach("b", "coach1")]), "TEAM_RULES", "a second alternate is refused", ["Only 1 team member can be the alternate", "PbeBlake Bb8", "PbeBlake Bb9"]);
  await expectCode(submit("b", "Coach Alt", [person("b", "y8"), person("b", "y9"), { ...coach("b", "coach1"), alternate: true }]), "TEAM_RULES", "a coach cannot be the alternate", ["is a coach, so can't be the alternate"]);
  console.log("ok  1 and 8 refused, 2 and 7 accepted, coaches never counted, a second alternate refused");

  // 5. The age date: ages are counted on 2026-01-01, not the event day. Someone older than the limit on that date is a coach
  // (never a team member); someone 19 on it is a team member though older at the event.
  await expectCode(submit("a", "Too Old", [person("a", "twenty"), person("a", "y5")]), "TEAM_RULES", "a person who is 20 on 2026-01-01 is a coach, so the team has one member", ["this one has 1", "Coaches don't count"]);
  await submit("a", "Edge Team", [person("a", "nineteen"), person("a", "y5")]);
  const edge = await rowOf("a", "Edge Team");
  const edgeSnapshot = (edge.registration.attendees.find((attendee) => attendee.personId === personOf.get("a:nineteen")!)!.profileSnapshot as { ageOnEventDate?: number; teamRole?: string });
  assert(edgeSnapshot.ageOnEventDate === 19 && edgeSnapshot.teamRole === "MEMBER", `ages are counted on 2026-01-01, not the event day, got ${edgeSnapshot.ageOnEventDate}`);
  // An extra person's age is their age on that date too: 20 is a coach, 19 a team member.
  const guestDraft = draftKey();
  const guestOld = "gstold000001";
  const guestOk = "gstok0000001";
  await club.saveClubRegistrationDraft(clubOf("c"), eventId, actor, {
    selectedMemberIds: [members.get("c:y3")!], guests: [
      { id: guestOld, firstName: "PbeGuest", lastName: "Old", age: 20, email: null },
      { id: guestOk, firstName: "PbeGuest", lastName: "Young", age: 19, email: null },
    ], responses: {}, attendeeResponses: {}, baseRevision: 0, saveId: randomUUID(), draftKey: guestDraft, teamName: "Joint Team",
  });
  const guestInput = (ids: string[]) => ({
    ...input([person("c", "y3")]),
    attendees: [{ clientId: clientId("c", "y3"), responses: { attendee_type: "Pathfinder" } }, ...ids.map((id) => ({ clientId: clubGuestClientId(id), responses: { attendee_type: "Pathfinder" } }))],
  });
  await expectCode(club.submitClubRegistration(clubOf("c"), eventId, actor, guestInput([guestOld]), now, { locationId: iowa!.id, teamName: "Joint Team", draftKey: guestDraft }), "TEAM_RULES", "an extra person of 20 is a coach, so one team member is too few", ["this one has 1"]);
  await club.submitClubRegistration(clubOf("c"), eventId, actor, { ...guestInput([guestOld, guestOk]), idempotencyKey: randomUUID(), responses: input([]).responses }, now, { locationId: iowa!.id, teamName: "Joint Team", draftKey: guestDraft });
  const joint = await rowOf("c", "Joint Team");
  const jointRoles = joint.registration.attendees.map((attendee) => (attendee.profileSnapshot as { firstName?: string; teamRole?: string }).teamRole).sort();
  assert(jointRoles.join() === "COACH,MEMBER,MEMBER", `the 20-year-old extra person is a coach, the 19-year-old a team member, got ${jointRoles.join()}`);
  console.log("ok  the age limit counts on 2026-01-01: 20 is a coach, 19 a team member, extra people the same");

  // 6. A team member or alternate is on one team of a club only; a coach may lead several.
  await expectCode(submit("a", "Twice", [person("a", "y1"), person("a", "y6")]), "TEAM_RULES", "a team member already on another team is refused", ["PbeAlex Aa1 is already on another team from your club"]);
  // A coach may lead more than one team of the club: coach1 coaches Bible Bees and this team, so both register.
  await submit("a", "Coach Twice", [person("a", "y6"), person("a", "y7"), coach("a", "coach1")]);
  assert(await prisma.clubEventRegistration.count({ where: { eventId, organizationId: clubOf("a"), teamName: "Coach Twice" } }) === 1, "a coach who leads another team of the club can lead this one too");
  console.log("ok  a team member already on another team is refused, naming them; a coach may lead more than one team");

  // 7. Racing submits that share one person (or one coach) give one registration, never two.
  const personRace = await Promise.allSettled([
    submit("a", "Race One", [person("a", "y8"), person("a", "y9")]),
    submit("a", "Race Two", [person("a", "y8"), person("a", "y10")]),
  ]);
  assert(personRace.filter((result) => result.status === "fulfilled").length === 1, "exactly one of two submits sharing a team member wins");
  assert(personRace.flatMap((result) => (result.status === "rejected" ? [result.reason as { code?: string }] : [])).every((reason) => reason.code === "TEAM_RULES"), "the loser is refused by the one-team rule");
  assert(await prisma.registrationAttendee.count({ where: { personId: personOf.get("a:y8")!, registration: { eventId } } }) === 1, "the shared person is on one team only");
  const coachRace = await Promise.allSettled([
    submit("a", "Coach Race One", [person("a", "y11"), person("a", "y12"), coach("a", "coach2")]),
    submit("a", "Coach Race Two", [person("a", "y13"), person("a", "y14"), coach("a", "coach2")]),
  ]);
  // A coach may lead more than one team, so two racing teams that share a coach both register; a shared team member still gives one.
  assert(coachRace.filter((result) => result.status === "fulfilled").length === 2, "two submits sharing a coach both win, since a coach may lead several teams");
  assert(await prisma.registrationAttendee.count({ where: { personId: personOf.get("a:coach2")!, registration: { eventId } } }) === 2, "the shared coach leads both teams");
  console.log("ok  racing submits that share a team member: exactly one wins; sharing a coach: both win");

  // 8. The names race: two clubs submitting one name at once give exactly one winner (the partial unique index).
  const nameRace = await Promise.allSettled([
    submit("a", "Photo Finish", [person("a", "y15"), person("a", "y16")], missouri!.id),
    submit("c", "photo  FINISH", [person("c", "y4"), person("c", "y5")], iowa!.id),
  ]);
  const winners = nameRace.filter((result) => result.status === "fulfilled").length;
  const losers = nameRace.flatMap((result) => (result.status === "rejected" ? [result.reason as { code?: string }] : []));
  assert(winners === 1 && losers.length === 1 && losers[0]!.code === "CLUB_TEAM_NAME_TAKEN", `exactly one of two same-name submits wins, got ${winners} (${losers.map((loser) => String(loser.code))})`);
  assert(await prisma.clubEventRegistration.count({ where: { eventId, teamKey: "photo finish" } }) === 1, "one registration holds the name");
  console.log("ok  two clubs racing for one team name: exactly one won");

  // 9. A director edit keeps every rule.
  const quizRow = await rowOf("b", "Quiz Kids");
  const edit = (selected: string[], extra: Record<string, unknown> = {}, expected = quizRow.registration.updatedAt) => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: expected.toISOString(), selectedMemberIds: selected.map((key) => members.get(`b:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("b", key), { attendee_type: key.startsWith("coach") ? "Coach" : "Pathfinder" }])),
    teamKey: "quiz kids", ...extra,
  });
  await expectCode(club.amendClubRegistration(clubOf("b"), eventId, actor, edit(["y1", "coach1", "coach2"]), now), "TEAM_RULES", "an edit down to one team member and two coaches is refused", ["at least 2 team members"]);
  await expectCode(club.amendClubRegistration(clubOf("b"), eventId, actor, edit(["y1", "y2", "y3", "y4", "y5", "y6", "y7", "y8"]), now), "TEAM_RULES", "an edit up to eight is refused", ["at most 7 team members", "this one has 8"]);
  await club.amendClubRegistration(clubOf("b"), eventId, actor, edit(["y1", "y2", "y3", "y4", "y5", "y6"]), now);
  assert((await prisma.registrationAttendee.count({ where: { registrationId: quizRow.registrationId } })) === 6, "an edit to six team members and no coaches is saved");
  const after = await rowOf("b", "Quiz Kids");
  await expectCode(
    club.amendClubRegistration(clubOf("b"), eventId, actor, { ...edit(["y1", "y2", "y3", "y4", "y5", "y6"], { teamKey: "photo finish" }, after.registration.updatedAt) }, now),
    "REGISTRATION_NOT_FOUND", "another club's team key finds nothing under this club",
  );
  const unknown = await caught(club.amendClubRegistration(clubOf("b"), eventId, actor, edit(["y1", "y2"], { teamKey: "no such team" }), now));
  assert(unknown && (unknown as { code?: string }).code === "REGISTRATION_NOT_FOUND", "an unknown team key finds nothing");
  console.log("ok  a director edit keeps the size rules, and finds only this club's team");

  // 10. Settings: guarded under registered teams, drafts and classes; and a settings save racing a submit.
  await expectCode(saveTeamSettings(eventId, staffUserId, { ...settings, allowMultipleTeams: false }), "TEAMS_IN_USE", "several teams cannot be turned off under registered teams");
  await saveTeamSettings(eventId, staffUserId, { ...settings, maxTeamMembers: 8 });
  await saveTeamSettings(eventId, staffUserId, { ...settings });
  await expectCode(honors.createHonorOffering(eventId, { honorId: "none", span: "ALL_SESSIONS", sessionId: null, locationId: null, capacity: 5, perClubLimit: null, minimumAge: null, teacherName: "", location: "", additionalCostCents: null, requirementNote: "", isActive: true } as never, staffUserId), "EVENT_HAS_TEAMS", "no class can be created while teams are on");
  const plainEventData = {
    startsAt: new Date("2026-12-05T15:00:00Z"), endsAt: new Date("2026-12-06T22:00:00Z"), timezone: "America/Chicago", isPublished: true,
    registrationOpensOn: "2026-10-01", registrationClosesOn: "2026-11-30", billingMode: "DEFERRED_ORGANIZATION_INVOICE" as const, audience: "CLUB" as const,
  };
  await prisma.event.create({ data: { id: plainEventId, slug: `${S}-plain`, name: "Pbe check plain camporee", ...plainEventData } });
  await prisma.clubRegistrationDraft.create({ data: { eventId: plainEventId, organizationId: clubOf("a"), draftKey: "", selectedMemberIds: [] } });
  await expectCode(saveTeamSettings(plainEventId, staffUserId, { allowMultipleTeams: true }), "DRAFTS_IN_PROGRESS", "teams cannot be turned on while a draft exists, which is never deleted");
  assert(await prisma.clubRegistrationDraft.count({ where: { eventId: plainEventId } }) === 1, "the draft was not deleted");
  await prisma.clubRegistrationDraft.deleteMany({ where: { eventId: plainEventId } });
  console.log("ok  the settings are guarded: teams in use, drafts in progress, classes");

  // A settings save racing a team submit: on a fresh event with teams on, turn teams off while a team submits. Whatever
  // the order, an event without teams never ends up holding a named team.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const raceId = `${P}_race_${attempt}`;
    raceEventIds.push(raceId);
    await prisma.event.create({ data: { id: raceId, slug: `${S}-race-${attempt}`, name: `Pbe race ${attempt}`, ...plainEventData } });
    await prisma.eventTeamSettings.create({ data: { eventId: raceId, allowMultipleTeams: true, minTeamMembers: 2, maxTeamMembers: 7, maxAlternates: 1 } });
    const raceForm = await prisma.registrationForm.create({
      data: {
        id: `${P}_raceform_${attempt}`, eventId: raceId, createdByUserId: staffUserId, name: "race", slug: `${S}-race-form`, status: RegistrationFormStatus.PUBLISHED,
        versions: { create: { id: `${P}_racever_${attempt}`, createdByUserId: staffUserId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition: form.versions[0]!.definition as never } },
      },
    });
    void raceForm;
    const race = await Promise.allSettled([
      club.submitClubRegistration(clubOf("c"), raceId, actor, { ...input([person("c", "y1"), person("c", "y2")]), versionId: `${P}_racever_${attempt}` }, now, { teamName: "Racers", draftKey: draftKey() }),
      saveTeamSettings(raceId, staffUserId, { allowMultipleTeams: false }),
    ]);
    const named = await prisma.clubEventRegistration.count({ where: { eventId: raceId, teamKey: { not: "" } } });
    const after = await getTeamSettings(raceId);
    assert(!(named > 0 && after?.allowMultipleTeams === false), `attempt ${attempt}: a named team must never sit on an event that has turned teams off (${race.map((entry) => entry.status).join()})`);
    assert(race.some((entry) => entry.status === "fulfilled"), `attempt ${attempt}: one of the two succeeds`);
  }
  console.log("ok  a settings save racing a team submit never strands a named team");

  // 11. The table constraints.
  const other = await prisma.registration.findFirstOrThrow({ where: { eventId, clubRegistration: { teamName: "Pair" } }, select: { id: true } });
  const dupName = await caught(prisma.clubEventRegistration.create({ data: { eventId, organizationId: clubOf("a"), registrationId: (await prisma.registration.findFirstOrThrow({ where: { eventId, clubRegistration: { teamName: "Edge Team" } }, select: { id: true } })).id, teamName: "Pair", teamKey: "pair" } }));
  assert(dupName, "a second named team with the same key in the event is refused by the database");
  const unnamedWithKey = await caught(prisma.$executeRawUnsafe(`UPDATE "ClubEventRegistration" SET "teamName" = NULL WHERE "registrationId" = '${other.id}'`));
  assert(unnamedWithKey && /ClubEventRegistration_team_check/.test(dbError(unnamedWithKey)), `a key with no name is refused by the check, got ${dbError(unnamedWithKey)}`);
  const namedWithoutKey = await caught(prisma.$executeRawUnsafe(`UPDATE "ClubEventRegistration" SET "teamKey" = '' WHERE "registrationId" = '${other.id}'`));
  assert(namedWithoutKey && /ClubEventRegistration_team_check/.test(dbError(namedWithoutKey)), `a name with no key is refused by the check, got ${dbError(namedWithoutKey)}`);
  const limits = await caught(prisma.eventTeamSettings.create({ data: { eventId: plainEventId, minTeamMembers: 5, maxTeamMembers: 3 } }));
  assert(limits && /EventTeamSettings_limits_check/.test(dbError(limits)), `team limits that contradict are refused by the check, got ${dbError(limits)}`);
  const sameClubKey = await caught(prisma.clubEventRegistration.create({ data: { eventId, organizationId: clubOf("a"), registrationId: (await prisma.registration.findFirstOrThrow({ where: { eventId, clubRegistration: { teamName: "Sword Drill" } }, select: { id: true } })).id, teamName: "Sword Drill", teamKey: "sword drill" } }));
  assert(sameClubKey, "a club's team key is unique");
  console.log("ok  the table constraints: a key is unique in the event, a name and key go together, limits are consistent");

  // 12. Results: entered by staff, audited, read by the director, in the report and CSV.
  const swordRow = await rowOf("a", "Sword Drill");
  await expectCode(saveTeamResult(eventId, "no-such-team", { level: "AREA", placementRank: 1 }, staffUserId), "REGISTRATION_NOT_FOUND", "a result needs a team of this event");
  await saveTeamResult(eventId, swordRow.id, { level: "AREA", placementRank: 2, notes: "Strong in Mark" }, staffUserId);
  await saveTeamResult(eventId, swordRow.id, { level: "CONFERENCE", placementRank: 5 }, staffUserId);
  const unchanged = await saveTeamResult(eventId, swordRow.id, { level: "CONFERENCE", placementRank: 5 }, staffUserId);
  assert(!unchanged.changed, "saving what is stored changes nothing");
  assert(await prisma.auditLog.count({ where: { eventId, action: { startsWith: "CLUB_TEAM_RESULT_" } } }) === 2, "two entries are audited, and the repeat is not");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { eventId, action: "CLUB_TEAM_RESULT_ENTERED" }, orderBy: { createdAt: "asc" } });
  assert(JSON.stringify(audit.metadata).includes('"placementRank":2') && audit.actorUserId === staffUserId, "the audit row holds the actor and the values");
  const report = await listTeamResults(eventId);
  const swordReport = report.find((row) => row.teamName === "Sword Drill")!;
  assert(swordReport.results.AREA?.qualified === true && swordReport.results.CONFERENCE?.placementRank === 5 && swordReport.results.UNION === null, "the report shows each level");
  // Nine before coaches could lead several teams, plus "Coach Twice" and the second coach race team, which now both register.
  assert(report.length === 11, `every registered team is in the report, got ${report.length}`);
  const csv = teamResultsCsvRows(report);
  assert(csv[0]!.length === 15 && csv.some((row) => row[0] === "Sword Drill" && row[6] === "2nd" && row[7] === "Yes"), "the CSV has the columns and the row");
  const directorView = await club.getClubEventWorkspace(clubOf("a"), eventId, now, { teamKey: "sword drill" });
  assert(directorView.registration?.results.length === 2 && directorView.registration.teamName === "Sword Drill", "the director sees the results of their own team");
  const otherTeamView = await club.getClubEventWorkspace(clubOf("a"), eventId, now, { teamKey: "bible bees" });
  assert(otherTeamView.registration?.results.length === 0, "and none on a team that has none");
  const strangerView = await club.getClubEventWorkspace(clubOf("c"), eventId, now, { teamKey: "sword drill" });
  assert(strangerView.registration === null, "another club asking for the team sees nothing");
  await saveTeamResult(eventId, swordRow.id, { level: "CONFERENCE", clear: true }, staffUserId);
  assert((await getResultsForRegistration(swordRow.id)).CONFERENCE === null, "saving a level blank clears it");
  console.log("ok  results: entered, audited once per change, shown to the director read only, in the report and CSV");

  // 13. The printed form: filled and blank, for the director's club and for staff.
  const filled = await loadFilledTeamForm({ eventId, organizationId: clubOf("a"), teamKey: "bible bees" });
  assert(filled, "the filled form loads under the club and team");
  const html = renderToStaticMarkup(createElement(TeamFormSheet, { model: filled.model }));
  for (const text of ["Iowa-Missouri Conference Pathfinder", "Due December 18", "January 17, 2027", "Pbe Coordinator", "PbeAlex Aa1", "PbeCoach One", "Bible Bees", `Pbe Club a ${P}`, "4-1"]) {
    assert(html.includes(text), `the filled form shows "${text}"`);
  }
  assert(!(await loadFilledTeamForm({ eventId, organizationId: clubOf("c"), teamKey: "bible bees" })), "another club cannot load a team's form");
  assert(!!(await loadFilledTeamForm({ eventId, clubEventRegistrationId: bees.id })), "staff load it by the registration");
  const blank = await loadBlankTeamForm(eventId, { publishedClubOnly: true });
  assert(blank, "the blank form loads");
  const blankHtml = renderToStaticMarkup(createElement(TeamFormSheet, { model: blank.model }));
  assert(blankHtml.includes("Club Director&#x27;s Signature:") && blankHtml.includes("January 17, 2027") && !blankHtml.includes("Pbe Coordinator"), "the blank form has the signature line, the dates, and no one's details");
  console.log("ok  the printed form renders filled and blank");

  // 14. Billing and church views: each team is its own line; a club's teams group together.
  const owed = await club.listChurchAmountsOwed(eventId);
  assert(owed.filter((row) => row.organizationId === clubOf("a")).length >= 3, "church owed lists every team of a club");
  assert(owed.every((row) => row.teamName), "every row names its team");
  const owedCsv = churchAmountsOwedCsvRows(owed);
  assert(owedCsv[0]!.includes("Team") && owedCsv.slice(1).some((row) => row.includes("Sword Drill")), "the church-owed CSV has a Team column");
  await resolveEventBillingResponsibility(eventId, { apply: false, actorUserId: staffUserId }).catch(() => undefined);
  const byChurch = await getBillingResponsibilityView(eventId);
  const churchGroup = byChurch.groups.find((group) => group.title === `Pbe Church ${P}`);
  assert(churchGroup && churchGroup.lines.length === owed.length, "per church: one group, a line for each team");
  assert(churchGroup.lines.some((line) => line.clubName === `Sword Drill (Pbe Club a ${P})`), "each line names its team and club");
  await setInvoiceGrouping({ eventId, invoiceGrouping: "PER_CLUB", actorUserId: staffUserId });
  const perClub = await getBillingResponsibilityView(eventId);
  const clubA = perClub.groups.filter((group) => group.clubId === clubOf("a"));
  assert(clubA.length === 1 && clubA[0]!.title === `Pbe Club a ${P}` && clubA[0]!.lines.length >= 3, "per club: one group titled with the club's own name, with a line for each of its teams");
  const facts = await loadReconciliationFacts(prisma, eventId);
  const labels = facts.result.groups.flatMap((group) => group.registrations.map((registration) => registration.label));
  assert(labels.some((label) => label === `Sword Drill (Pbe Club a ${P})`), "the attendance reconciliation names each team");
  console.log("ok  billing and church views list each team and group a club's teams together");

  // 15. Check-in, packet, QR and assignments scope to the team.
  const packet = await getClubPacketData(eventId, clubOf("a"), "bible bees");
  assert(packet?.club.confirmationCode === bees.registration.confirmationCode, "the packet is the named team's");
  assert(!(await getClubPacketData(eventId, clubOf("a"), "no such team")), "an unknown team has no packet");
  assert(!(await getClubPacketData(eventId, clubOf("c"), "bible bees")), "another club's team has no packet");
  assert(!!(await createDirectorClubPass(clubOf("a"), eventId, now, "bible bees")), "the team has a check-in pass");
  assert(!(await createDirectorClubPass(clubOf("a"), eventId, now, "")), "the club alone has none on an event with teams");
  const checkIn = await club.listClubCheckInInfo(eventId);
  assert(checkIn.some((row) => row.organizationName === `Bible Bees (Pbe Club a ${P})`), "check-in lists each team by name");
  const assignments = await listClubAssignments(eventId);
  assert(assignments.filter((row) => row.organizationId === clubOf("a")).length >= 3, "assignments have a row for each team");
  console.log("ok  the packet, QR pass, check-in and assignments follow the team");

  // 15b. The group (public) path takes no team event: it would skip every team rule.
  const groupModule = await import("../modules/group-registrations/repository");
  const publicForms = await import("../modules/forms/public-repository");
  const landing = await import("../modules/events/public-repository");
  const eventSlug = `${S}-pbe`;
  await expectCode(groupModule.getGroupRegistrationExperience(eventSlug, now), "EVENT_NOT_FOUND", "the group page is refused on an event with team rules");
  await expectCode(groupModule.submitGroupRegistration(eventSlug, { ...input([]), attendees: [] } as never, {}, now), "EVENT_NOT_FOUND", "a group submission is refused on an event with team rules");
  // Even past that first gate, the submit transaction refuses a group on an event with team settings.
  await expectCode(
    publicForms.submitPublicRegistration(eventSlug, form.slug, { ...input([]), attendees: [{ clientId: "gstgrp000001", responses: { attendee_type: "Pathfinder" } }] } as never, now, {
      group: true, locationId: null, report: () => undefined, registered: () => undefined,
      prepareAttendees: async (_tx: unknown, context: { input: unknown }) => ({ input: context.input, attendees: new Map() }),
    } as never),
    "GROUP_REGISTRATION_UNAVAILABLE", "the submit transaction refuses a group on an event with team rules",
  );
  const landingPage = await landing.getPublicEventLanding(eventSlug, now);
  assert(landingPage && landingPage.groupRegistration === null, "the public event page offers no group registration on an event with team rules");
  console.log("ok  group registration is refused on an event with team rules: page, submit and landing link");

  // 15c. Who is a team member: by age on the age date, whatever the roster says.
  const staffDirector = (key: string, role: string): Person => ({ client: clientId("d", key), role });
  await submit("d", "Staff Kids", [staffDirector("staff13", "Pathfinder"), staffDirector("staff18", "TLT")], iowa!.id);
  const staffKids = await rowOf("d", "Staff Kids");
  const kidRoles = new Map(staffKids.registration.attendees.map((attendee) => [attendee.personId, (attendee.profileSnapshot as { teamRole?: string }).teamRole]));
  assert(kidRoles.get(personOf.get("d:staff13")!) === "MEMBER", "a 13-year-old marked staff on the roster counts as a team member");
  assert(kidRoles.get(personOf.get("d:staff18")!) === "MEMBER", "an 18-year-old TLT marked staff on the roster can be a team member");
  // Marking a child as staff does not hide them from the count: 7 youth and a 13-year-old marked staff is 8 team members.
  await expectCode(submit("d", "Dodge", [...Array.from({ length: 7 }, (_, index) => person("d", `y${index + 1}`)), staffDirector("staff13b", "Pathfinder")], iowa!.id), "TEAM_RULES", "a child marked staff still counts toward the size limit", ["at most 7 team members", "this one has 8"]);
  console.log("ok  the role follows the age on the age date: staff-marked 13 and TLT 18 are team members");

  // 15d. The same extra person cannot be on two teams of a club: matched by name.
  const guestTeam = async (teamName: string, guestId: string, first: string, last: string, ids: string[]) => {
    const key = draftKey();
    await club.saveClubRegistrationDraft(clubOf("d"), eventId, actor, {
      selectedMemberIds: ids.map((id) => members.get(`d:${id}`)!), guests: [{ id: guestId, firstName: first, lastName: last, age: 15, email: null }],
      responses: {}, attendeeResponses: {}, baseRevision: 0, saveId: randomUUID(), draftKey: key, teamName,
    });
    return club.submitClubRegistration(clubOf("d"), eventId, actor, {
      ...input([]), idempotencyKey: randomUUID(),
      attendees: [...ids.map((id) => ({ clientId: clientId("d", id), responses: { attendee_type: "Pathfinder" } })), { clientId: clubGuestClientId(guestId), responses: { attendee_type: "Pathfinder" } }],
    } as never, now, { locationId: iowa!.id, teamName, draftKey: key });
  };
  await guestTeam("Visitors One", "gstvis000001", "PbeVisitor", "Pat", ["y1"]);
  await expectCode(guestTeam("Visitors Two", "gstvis000002", "pbevisitor", "  PAT ", ["y2"]), "TEAM_RULES", "the same extra person on a second team is refused, naming them", ["pbevisitor PAT is already on another team from your club"]);
  console.log("ok  an extra person already on another team of the club is refused, matched by name");

  // 15e. Amend and submit racing for one person: exactly one lands. The amend reads the rules inside its own transaction.
  const alpha = await submit("d", "Alpha", [person("d", "y3"), person("d", "y4")], iowa!.id).then(() => rowOf("d", "Alpha"));
  const alphaEdit = (selected: string[], updatedAt: Date) => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: updatedAt.toISOString(), selectedMemberIds: selected.map((key) => members.get(`d:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("d", key), { attendee_type: "Pathfinder" }])), teamKey: "alpha",
  });
  const amendRace = await Promise.allSettled([
    club.amendClubRegistration(clubOf("d"), eventId, actor, alphaEdit(["y3", "y4", "y5"], alpha.registration.updatedAt), now),
    submit("d", "Beta", [person("d", "y5"), person("d", "y6")], iowa!.id),
  ]);
  assert(amendRace.filter((result) => result.status === "fulfilled").length === 1, `exactly one of an amend and a submit sharing a person lands, got ${amendRace.map((result) => result.status).join()}`);
  assert(await prisma.registrationAttendee.count({ where: { personId: personOf.get("d:y5")!, registration: { eventId } } }) === 1, "the shared person is on one team only after the race");
  console.log("ok  an amend racing a submit for the same person: exactly one landed");

  // 15f. A staff amendment of a team keeps the same rules and sets the role of the people staff add.
  const amendments = await import("../modules/registrations/amendments-repository");
  const staffActor = { kind: "STAFF" as const, id: staffUserId, displayName: "PBE Check Staff" };
  const gamma = await submit("d", "Gamma", [person("d", "y7"), person("d", "y8"), coach("d", "coach1")], iowa!.id).then(() => rowOf("d", "Gamma"));
  async function staffAmend(attendees: Array<{ attendeeId: string | null; clientId: string; responses: Record<string, unknown>; differentPerson?: boolean }>) {
    const answers = await amendments.currentRegistrationAnswers(eventId, gamma.registrationId);
    const amendInput = { clientRequestId: randomUUID(), expectedUpdatedAt: answers!.updatedAt, reason: "Staff check", responses: answers!.responses, attendees, previewOnly: true as boolean };
    const quote = await amendments.previewRegistrationAmendment(eventId, gamma.registrationId, amendInput);
    return amendments.amendRegistration(eventId, gamma.registrationId, { ...amendInput, previewOnly: false, quoteFingerprint: quote.quoteFingerprint }, staffActor, now);
  }
  const gammaAttendees = (await prisma.registrationAttendee.findMany({ where: { registrationId: gamma.registrationId }, orderBy: { position: "asc" } }))
    .map((attendee) => ({ attendeeId: attendee.id, clientId: `existing-${attendee.id}`, responses: attendee.formResponses as Record<string, unknown> }));
  // Under the form's own minimum of two people the engine refuses first; two people with one coach is the team rule's.
  await expectCode(staffAmend([gammaAttendees[0]!, gammaAttendees[2]!]), "TEAM_RULES", "staff cannot take a team below its minimum size", ["at least 2 team members", "this one has 1"]);
  assert((await prisma.registrationAttendee.count({ where: { registrationId: gamma.registrationId } })) === 3, "a refused staff change saved nothing");
  await expectCode(staffAmend([...gammaAttendees, { attendeeId: null, clientId: "staff-new-1", responses: { first_name: "PbeAdded", last_name: "Coachy", attendee_age: "40", attendee_type: "Pathfinder", alternate: true } }]), "TEAM_RULES", "an added 40-year-old is a coach and cannot be the alternate", ["can't be the alternate"]);
  await staffAmend([...gammaAttendees, { attendeeId: null, clientId: "staff-new-2", responses: { first_name: "PbeAdded", last_name: "Coachy", attendee_age: "40", attendee_type: "Coach" } }]);
  const added = (await prisma.registrationAttendee.findMany({ where: { registrationId: gamma.registrationId } })).find((attendee) => (attendee.profileSnapshot as { lastName?: string }).lastName === "Coachy")!;
  assert((added.profileSnapshot as { teamRole?: string }).teamRole === "COACH", "the person staff added has a team role set (a coach by age)");
  // Staff cannot put a person who is on another team of the club onto this one.
  const y1Attendee = await prisma.registrationAttendee.findFirstOrThrow({ where: { personId: personOf.get("d:y1")!, registration: { eventId } } });
  await expectCode(staffAmend([...gammaAttendees, { attendeeId: null, clientId: "staff-new-3", responses: { first_name: "PbeDana", last_name: "Dd1", attendee_age: "12", attendee_type: "Pathfinder" } }]), "TEAM_RULES", "staff cannot add a person who is on another team of the club", ["is already on another team from your club"]);
  assert(y1Attendee.personId === personOf.get("d:y1"), "the other team still holds that person");
  // Staff can confirm that a name-only match is a different person; it is recorded, and a person-record match can never be skipped.
  const gammaNow = (await prisma.registrationAttendee.findMany({ where: { registrationId: gamma.registrationId }, orderBy: { position: "asc" } }))
    .map((attendee) => ({ attendeeId: attendee.id, clientId: `existing-${attendee.id}`, responses: attendee.formResponses as Record<string, unknown> }));
  await staffAmend([...gammaNow, { attendeeId: null, clientId: "staff-new-4", differentPerson: true, responses: { first_name: "PbeDana", last_name: "Dd1", attendee_age: "12", attendee_type: "Pathfinder" } }]);
  assert(await prisma.auditLog.count({ where: { eventId, action: "CLUB_TEAM_DIFFERENT_PERSON_CONFIRMED", entityId: gamma.registrationId, actorUserId: staffUserId } }) === 1, "staff's confirmation of a different person is audited");
  console.log("ok  a staff amendment keeps the size, alternate and one-team rules and sets roles");

  // 15f2. Substituting a team member keeps the team rules too: the person must be new to the club's teams, and their age is not
  // carried over from the one they replace. Nothing is changed when it is refused.
  const operations = await import("../modules/registrations/operations-repository");
  const gammaMember = await prisma.registrationAttendee.findFirstOrThrow({ where: { registrationId: gamma.registrationId, personId: personOf.get("d:y7")! } });
  const substitution = (first: string, last: string, age?: number) => operations.substituteRegistrationAttendee(
    eventId, gamma.registrationId, gammaMember.id,
    { clientRequestId: randomUUID(), firstName: first, lastName: last, email: "", phone: "", reason: "", ...(age !== undefined ? { age } : {}) }, { id: staffUserId, displayName: "PBE Check Staff" }, now,
  );
  await expectCode(substitution("PbeFresh", "Replacement"), "TEAM_AGE_REQUIRED", "a replacement who is not on the roster needs an age, as the age rules apply", ["age"]);
  await expectCode(substitution("PbeDana", "Dd4", 13), "TEAM_RULES", "substituting someone already on another team of the club is refused", ["Someone named PbeDana Dd4 is already on another team from your club"]);
  assert((await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: gammaMember.id } })).personId === personOf.get("d:y7"), "a refused substitution changed nobody");
  // With an age of 19 the replacement is a team member who needs the Area Coordinator's permission; then substituted again, the
  // pending flag goes, with the same audit row the sync writes.
  await substitution("PbeFresh", "Replacement", 19);
  const freshFlag = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { registrationAttendeeId: gammaMember.id } });
  assert(freshFlag.status === "PENDING" && freshFlag.ageOnAgeDate === 19, "the 19-year-old replacement is flagged");
  // One 18-or-older team member swapped for another on the same attendee row: the old person's decision is kept (inactive,
  // unlinked) and the new person gets their own pending flag on that row. This used to collide on the unique attendee link.
  await prisma.clubTeamMemberPermission.update({ where: { id: freshFlag.id }, data: { status: "GRANTED", decidedAt: now } });
  await substitution("PbeSecond", "Replacement", 18);
  const keptGrant = await prisma.clubTeamMemberPermission.findUniqueOrThrow({ where: { id: freshFlag.id } });
  assert(keptGrant.status === "GRANTED" && !keptGrant.active && keptGrant.registrationAttendeeId === null, "the replaced person's decision is kept, inactive and unlinked");
  const swapFlag = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { registrationAttendeeId: gammaMember.id } });
  assert(swapFlag.id !== freshFlag.id && swapFlag.status === "PENDING" && swapFlag.active && swapFlag.ageOnAgeDate === 18, "the 18-year-old replacement gets a new pending flag on the same row");
  await substitution("PbeOther", "Replacement", 14);
  assert(await prisma.clubTeamMemberPermission.count({ where: { id: swapFlag.id } }) === 0, "substituting them away deletes the pending flag");
  assert(await prisma.auditLog.count({ where: { eventId, action: "CLUB_TEAM_PERMISSION_CLEARED", entityId: swapFlag.id, actorUserId: staffUserId } }) === 1, "and audits it, with who did it");
  console.log("ok  a substitution keeps the team rules: someone on another team is refused, and nothing is carried over from the old person");

  // 15g. A team member of 18 or older is flagged for the Area Coordinator's permission (a flag, not a block); a 17-year-old
  // and a coach are not. The Area Coordinator is asked once, decides, and the decision shows on the team page and the form.
  const permissions = await import("../modules/club-teams/permission-repository");
  const coordinatorId = `${P}_coordinator`;
  await prisma.attendeeAccount.create({ data: { id: coordinatorId, email: `${P}-ac@example.test`, displayName: "Pbe Area Coordinator", status: "ACTIVE" } });
  await prisma.areaCoordinatorGrant.create({ data: { attendeeAccountId: coordinatorId, grantedByUserId: staffUserId } });
  const otherAccountId = `${P}_not_coordinator`;
  await prisma.attendeeAccount.create({ data: { id: otherAccountId, email: `${P}-other@example.test`, displayName: "Pbe Someone Else", status: "ACTIVE" } });
  await prisma.areaCoordinatorGrant.create({ data: { attendeeAccountId: otherAccountId, grantedByUserId: staffUserId } });
  await prisma.eventLocation.update({ where: { id: iowa!.id }, data: { coordinatorAccountId: coordinatorId } });
  const eOf = (key: string, role: string): Person => ({ client: clientId("e", key), role });
  const outboxFor = (registrationId: string) => prisma.messageOutbox.findMany({ where: { registrationId, templateKey: "TEAM_PERMISSION_REQUEST" } });
  await submit("e", "Flagged", [eOf("tlt18", "TLT"), eOf("u17", "Pathfinder"), eOf("coach1", "Coach")], iowa!.id);
  const flagged = await rowOf("e", "Flagged");
  const flagRows = await prisma.clubTeamMemberPermission.findMany({ where: { clubEventRegistrationId: flagged.id } });
  assert(flagRows.length === 1 && flagRows[0]!.status === "PENDING" && flagRows[0]!.ageOnAgeDate === 18, "only the 18-year-old team member is flagged, as pending");
  assert(flagRows[0]!.registrationAttendeeId === flagged.registration.attendees.find((attendee) => attendee.personId === personOf.get("e:tlt18"))!.id, "the flag is on the 18-year-old, not the 17-year-old or the coach");
  const askedOnce = await outboxFor(flagged.registrationId);
  assert(askedOnce.length === 1 && askedOnce[0]!.recipientEmail === `${P}-ac@example.test`.toLowerCase() && askedOnce[0]!.bodyTextSnapshot.includes("PbeTlt Eighteen (18)"), "the location's Area Coordinator is asked once, naming the person");
  assert(await prisma.auditLog.count({ where: { eventId, action: "CLUB_TEAM_PERMISSION_REQUESTED", entityId: flagRows[0]!.id, actorUserId: staffUserId } }) === 1, "the request is audited, with who acted");
  {
    // The approval request has its own switch (#1016): off, the person is still flagged pending, nobody is emailed; the
    // switch row is removed again.
    const { resetNotificationSettingsCache } = await import("../modules/notifications/settings");
    await prisma.notificationSetting.upsert({ where: { key: "TEAM_APPROVAL_REQUESTED" }, update: { enabled: false }, create: { key: "TEAM_APPROVAL_REQUESTED", enabled: false } });
    resetNotificationSettingsCache();
    try {
      await submit("e", "Switched off", [eOf("tlt18s", "TLT"), eOf("u17s1", "Pathfinder"), eOf("u17s2", "Pathfinder")], iowa!.id);
      const quiet = await rowOf("e", "Switched off");
      const quietFlags = await prisma.clubTeamMemberPermission.findMany({ where: { clubEventRegistrationId: quiet.id } });
      assert(quietFlags.length === 1 && quietFlags[0]!.status === "PENDING", "switch off: the 18-year-old is still flagged as pending");
      assert((await outboxFor(quiet.registrationId)).length === 0, "switch off: nobody is emailed the approval request");
    } finally {
      await prisma.notificationSetting.deleteMany({ where: { key: "TEAM_APPROVAL_REQUESTED" } });
      resetNotificationSettingsCache();
    }
    console.log("ok  the approval request skips while its switch is off; the flag still stands");
  }
  const pendingView = await club.getClubEventWorkspace(clubOf("e"), eventId, now, { teamKey: "flagged" });
  assert(pendingView.registration?.permissionNotices.length === 1 && pendingView.registration.permissionNotices[0]!.text === "PbeTlt Eighteen is 18 or older. Team members 18 and over need approval from the Area Coordinator. Your team is registered, and the Area Coordinator has been asked to review it.", "the director is told, in the agreed words, on the team page");
  // Saving the team again with the same people asks nobody again.
  const editE = (teamKey: string, row: Awaited<ReturnType<typeof rowOf>>, selected: Array<[string, string]>) => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: row.registration.updatedAt.toISOString(), selectedMemberIds: selected.map(([key]) => members.get(`e:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(selected.map(([key, role]) => [clientId("e", key), { attendee_type: role }])), teamKey,
  });
  const edited = await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("flagged", flagged, [["tlt18", "TLT"], ["u17", "Pathfinder"], ["coach1", "Coach"]]), now);
  assert((await outboxFor(flagged.registrationId)).length === 1, "an edit that changes nobody does not ask the Area Coordinator again");
  assert(edited.result.permissionNotices.length === 1 && edited.result.permissionNotices[0]!.includes("is 18 or older"), "the result of an edit tells the director too");
  // Who can see and decide.
  const coordinatorList = await permissions.listCoordinatorTeamPermissions(coordinatorId);
  assert(coordinatorList.some((row) => row.id === flagRows[0]!.id) && coordinatorList.every((row) => row.locationName === "Iowa"), "the location's Area Coordinator sees the request, and only teams at their own location");
  assert((await permissions.listCoordinatorTeamPermissions(otherAccountId)).length === 0, "another Area Coordinator sees nothing of it");
  await expectCode(permissions.decideTeamPermission({ permissionId: flagRows[0]!.id, decision: "GRANTED", actor: { accountId: otherAccountId }, scope: { coordinatorAccountId: otherAccountId } }), "REGISTRATION_NOT_FOUND", "an Area Coordinator of another location cannot decide it");
  const staffPendingList = await permissions.listEventTeamPermissions(eventId);
  assert(staffPendingList.some((row) => row.id === flagRows[0]!.id && row.status === "PENDING"), "staff see it pending in their list");
  assert((await permissions.pendingPermissionCounts(eventId)).get(flagged.id) === 1, "the results report counts it");
  const granted = await permissions.decideTeamPermission({ permissionId: flagRows[0]!.id, decision: "GRANTED", actor: { accountId: coordinatorId }, scope: { coordinatorAccountId: coordinatorId } });
  assert(granted.status === "GRANTED" && granted.decidedBy === "Pbe Area Coordinator" && granted.decidedAt !== null, "the Area Coordinator grants it, with who and when");
  const grantAudit = await prisma.auditLog.findFirst({ where: { eventId, action: "CLUB_TEAM_PERMISSION_GRANTED", entityId: flagRows[0]!.id } });
  assert(grantAudit && JSON.stringify(grantAudit.metadata).includes(coordinatorId), "the decision is audited with who decided");
  const grantedView = await club.getClubEventWorkspace(clubOf("e"), eventId, now, { teamKey: "flagged" });
  assert(grantedView.registration?.permissionNotices[0]?.text.includes("Approved by the Area Coordinator"), "the director sees the approval");
  const flaggedForm = await loadFilledTeamForm({ eventId, organizationId: clubOf("e"), teamKey: "flagged" });
  assert(flaggedForm?.model.filled?.members.some((name) => name === "PbeTlt Eighteen (AC permission: granted)"), "the printed form shows the permission as granted");
  assert(renderToStaticMarkup(createElement(TeamFormSheet, { model: flaggedForm!.model })).includes("AC permission: granted"), "and the rendered form carries it");
  // A decline by staff: the person has to become a coach (or leave); nobody is removed for the director.
  await submit("e", "Second", [eOf("tlt18b", "TLT"), eOf("u17b", "Pathfinder"), eOf("u17c", "Pathfinder")], iowa!.id);
  const second = await rowOf("e", "Second");
  const secondFlag = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { clubEventRegistrationId: second.id } });
  await permissions.decideTeamPermission({ permissionId: secondFlag.id, decision: "DECLINED", actor: { userId: staffUserId }, scope: { eventId } });
  assert((await prisma.registrationAttendee.count({ where: { registrationId: second.registrationId } })) === 3, "a decline removes nobody");
  const declinedView = await club.getClubEventWorkspace(clubOf("e"), eventId, now, { teamKey: "second" });
  assert(declinedView.registration?.permissionNotices[0]?.text.includes("did not approve"), "the director is shown the decline");
  await expectCode(club.amendClubRegistration(clubOf("e"), eventId, actor, editE("second", second, [["tlt18b", "TLT"], ["u17b", "Pathfinder"], ["u17c", "Pathfinder"]]), now), "TEAM_RULES", "saving the team with the declined person still a team member is refused", ["did not approve PbeTltB Eighteen"]);
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("second", await rowOf("e", "Second"), [["tlt18b", "Coach"], ["u17b", "Pathfinder"], ["u17c", "Pathfinder"]]), now);
  assert(await prisma.clubTeamMemberPermission.count({ where: { clubEventRegistrationId: second.id, active: true } }) === 0, "making the declined person a coach clears the flag (the decision is kept, inactive)");
  assert(await prisma.auditLog.count({ where: { eventId, action: "CLUB_TEAM_PERMISSION_CLEARED", entityId: secondFlag.id } }) === 1, "and audits that");
  // A decision belongs to the person on the team: it survives the person being a coach for a while, or off the team.
  const secondDeclinedRow = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { clubEventRegistrationId: second.id } });
  assert(secondDeclinedRow.id === secondFlag.id && secondDeclinedRow.status === "DECLINED" && !secondDeclinedRow.active && secondDeclinedRow.registrationAttendeeId === null, "making the declined person a coach keeps the decision, inactive");
  await expectCode(club.amendClubRegistration(clubOf("e"), eventId, actor, editE("second", await rowOf("e", "Second"), [["tlt18b", "TLT"], ["u17b", "Pathfinder"], ["u17c", "Pathfinder"]]), now), "TEAM_RULES", "coach and back to team member: still declined, so the save is refused again", ["Remove them or replace them with another team member"]);
  assert(await prisma.clubTeamMemberPermission.count({ where: { clubEventRegistrationId: second.id } }) === 1, "no second flag was made for the same person");
  // Granted, then coach, then member again: still granted, and nobody is asked again.
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("flagged", await rowOf("e", "Flagged"), [["tlt18", "Coach"], ["u17", "Pathfinder"], ["u17d", "Pathfinder"], ["coach1", "Coach"]]), now);
  const grantedKept = await prisma.clubTeamMemberPermission.findUniqueOrThrow({ where: { id: flagRows[0]!.id } });
  assert(grantedKept.status === "GRANTED" && !grantedKept.active, "a granted decision is kept while the person is a coach");
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("flagged", await rowOf("e", "Flagged"), [["tlt18", "TLT"], ["u17", "Pathfinder"], ["u17d", "Pathfinder"], ["coach1", "Coach"]]), now);
  const grantedBack = await prisma.clubTeamMemberPermission.findUniqueOrThrow({ where: { id: flagRows[0]!.id } });
  assert(grantedBack.status === "GRANTED" && grantedBack.active, "and is granted again when they are a team member again");
  // Removed from the team, then added again as a new attendee row: the decision is still theirs.
  const beforeAttendeeId = grantedBack.registrationAttendeeId;
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("flagged", await rowOf("e", "Flagged"), [["u17", "Pathfinder"], ["u17d", "Pathfinder"], ["coach1", "Coach"]]), now);
  assert(!(await prisma.clubTeamMemberPermission.findUniqueOrThrow({ where: { id: flagRows[0]!.id } })).active, "removing the person keeps their decision, inactive");
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("flagged", await rowOf("e", "Flagged"), [["tlt18", "TLT"], ["u17", "Pathfinder"], ["u17d", "Pathfinder"], ["coach1", "Coach"]]), now);
  const readded = await prisma.clubTeamMemberPermission.findUniqueOrThrow({ where: { id: flagRows[0]!.id } });
  assert(readded.status === "GRANTED" && readded.active && readded.registrationAttendeeId !== null && readded.registrationAttendeeId !== beforeAttendeeId, "re-added with a new attendee row, the decision is kept");
  assert((await outboxFor(flagged.registrationId)).length === 1, "none of this asked the Area Coordinator again");
  // A pending flag is deleted when the person stops needing it, and a new pending flag after that emails again.
  await submit("e", "Fresh", [eOf("tlt18c", "TLT"), eOf("u17e", "Pathfinder"), eOf("u17f", "Pathfinder")], iowa!.id);
  const fresh = await rowOf("e", "Fresh");
  const freshMessages = async () => (await outboxFor(fresh.registrationId)).length;
  assert(await freshMessages() === 1, "the new flag asked once");
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("fresh", fresh, [["tlt18c", "Coach"], ["u17e", "Pathfinder"], ["u17f", "Pathfinder"]]), now);
  assert(await prisma.clubTeamMemberPermission.count({ where: { clubEventRegistrationId: fresh.id } }) === 0, "a pending flag is deleted when the person becomes a coach");
  await club.amendClubRegistration(clubOf("e"), eventId, actor, editE("fresh", await rowOf("e", "Fresh"), [["tlt18c", "TLT"], ["u17e", "Pathfinder"], ["u17f", "Pathfinder"]]), now);
  assert(await freshMessages() === 2, "a new pending flag after an earlier one was cleared emails the Area Coordinator again");
  // An Area Coordinator who directs the team's own club does not decide its flags: the request goes to event staff, who decide.
  await prisma.clubDirectorGrant.create({ data: { organizationId: clubOf("e"), attendeeAccountId: coordinatorId, role: "DIRECTOR", reason: "Pbe check conflict of interest", grantedByUserId: staffUserId } });
  await submit("e", "Conflicted", [eOf("tlt18d", "TLT"), eOf("u17g", "Pathfinder"), eOf("u17h", "Pathfinder")], iowa!.id);
  const conflicted = await rowOf("e", "Conflicted");
  const conflictMail = await outboxFor(conflicted.registrationId);
  assert(conflictMail.length === 1 && conflictMail[0]!.recipientEmail === `${P}-staff@example.test`.toLowerCase(), "the request for a team of the coordinator's own club goes to event staff, not to the coordinator");
  const conflictFlag = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { clubEventRegistrationId: conflicted.id } });
  assert(!(await permissions.listCoordinatorTeamPermissions(coordinatorId)).some((entry) => entry.id === conflictFlag.id), "and it is not in the coordinator's list");
  await expectCode(permissions.decideTeamPermission({ permissionId: conflictFlag.id, decision: "GRANTED", actor: { accountId: coordinatorId }, scope: { coordinatorAccountId: coordinatorId } }), "REGISTRATION_NOT_FOUND", "the coordinator cannot decide their own club's team");
  assert((await permissions.decideTeamPermission({ permissionId: conflictFlag.id, decision: "GRANTED", actor: { userId: staffUserId }, scope: { eventId } })).status === "GRANTED", "event staff decide it");
  console.log("ok  a team member of 18 or older is flagged and the Area Coordinator asked once; a 17-year-old and a coach are not; grant, decline and the printed form");

  // 15h. An event with team rules but one registration per club keeps the rules on every edit.
  const soloEventId = `${P}_solo_event`;
  await prisma.event.create({ data: { id: soloEventId, slug: `${S}-solo`, name: "Pbe check solo team event", ...plainEventData, startsAt: new Date("2027-01-17T16:00:00Z"), endsAt: new Date("2027-01-17T22:00:00Z") } });
  await prisma.registrationForm.create({
    data: {
      id: `${P}_soloform`, eventId: soloEventId, createdByUserId: staffUserId, name: "solo", slug: `${S}-solo-form`, status: RegistrationFormStatus.PUBLISHED,
      versions: { create: { id: `${P}_solover`, createdByUserId: staffUserId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition: form.versions[0]!.definition as never } },
    },
  });
  await saveTeamSettings(soloEventId, staffUserId, { allowMultipleTeams: false, minTeamMembers: 2, maxTeamMembers: 7, maxAlternates: 1, ageAsOf: null, maxMemberAge: 19, booksLine: "", levelInfo: [] });
  const fOf = (key: string, alternate = false): Person => ({ client: clientId("f", key), role: "Pathfinder", alternate });
  await club.submitClubRegistration(clubOf("f"), soloEventId, actor, { ...input([fOf("y1"), fOf("y2"), fOf("y3"), fOf("y4")]), versionId: `${P}_solover` }, now, { locationId: null });
  const soloRow = await prisma.clubEventRegistration.findFirstOrThrow({ where: { eventId: soloEventId }, include: { registration: true } });
  assert(soloRow.teamKey === "", "the one registration of the club has the empty team key");
  const soloEdit = (selected: string[], alternates: string[], updatedAt: Date) => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: updatedAt.toISOString(), selectedMemberIds: selected.map((key) => members.get(`f:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("f", key), { attendee_type: "Pathfinder", ...(alternates.includes(key) ? { alternate: true } : {}) }])),
  });
  await expectCode(club.amendClubRegistration(clubOf("f"), soloEventId, actor, soloEdit(["y1", "y2", "y3", "y4", "y5", "y6", "y7", "y8", "y9"], [], soloRow.registration.updatedAt), now), "TEAM_RULES", "the director cannot edit the team up to 9 members", ["at most 7 team members", "this one has 9"]);
  await expectCode(club.amendClubRegistration(clubOf("f"), soloEventId, actor, soloEdit(["y1", "y2", "y3", "y4"], ["y1", "y2", "y3"], soloRow.registration.updatedAt), now), "TEAM_RULES", "the director cannot mark three alternates", ["Only 1 team member can be the alternate"]);
  assert(await prisma.registrationAttendee.count({ where: { registrationId: soloRow.registrationId } }) === 4, "the refused edits saved nothing");
  // Staff through the generic amendment: nine members, and three alternates.
  const soloAnswers = await amendments.currentRegistrationAnswers(soloEventId, soloRow.registrationId);
  const soloCurrent = (await prisma.registrationAttendee.findMany({ where: { registrationId: soloRow.registrationId }, orderBy: { position: "asc" } }))
    .map((attendee) => ({ attendeeId: attendee.id, clientId: `existing-${attendee.id}`, responses: attendee.formResponses as Record<string, unknown> }));
  async function soloStaffAmend(attendees: Array<{ attendeeId: string | null; clientId: string; responses: Record<string, unknown> }>) {
    const amendInput = { clientRequestId: randomUUID(), expectedUpdatedAt: soloAnswers!.updatedAt, reason: "Staff check", responses: soloAnswers!.responses, attendees, previewOnly: true as boolean };
    const quote = await amendments.previewRegistrationAmendment(soloEventId, soloRow.registrationId, amendInput);
    return amendments.amendRegistration(soloEventId, soloRow.registrationId, { ...amendInput, previewOnly: false, quoteFingerprint: quote.quoteFingerprint }, staffActor, now);
  }
  const extra = Array.from({ length: 5 }, (_, index) => ({ attendeeId: null, clientId: `solo-new-${index}`, responses: { first_name: `PbeSolo${index}`, last_name: "Added", attendee_age: "13", attendee_type: "Pathfinder" } }));
  await expectCode(soloStaffAmend([...soloCurrent, ...extra]), "TEAM_RULES", "staff cannot edit the team up to 9 members", ["at most 7 team members"]);
  await expectCode(soloStaffAmend(soloCurrent.map((entry, index) => (index < 3 ? { ...entry, responses: { ...entry.responses, alternate: true } } : entry))), "TEAM_RULES", "staff cannot mark three alternates", ["Only 1 team member can be the alternate"]);
  assert(await prisma.registrationAttendee.count({ where: { registrationId: soloRow.registrationId } }) === 4, "the refused staff edits saved nothing");
  // An attendee's own edit (self-service): a teammate's declined permission does not stop it, the declined person's own edit is
  // stopped without naming anyone. The solo form gets one editable attendee answer for this.
  await prisma.event.update({ where: { id: soloEventId }, data: { attendeeEditPolicy: "TIERED" } });
  const soloVersion = await prisma.registrationFormVersion.findUniqueOrThrow({ where: { id: `${P}_solover` } });
  const soloDefinition = JSON.parse(JSON.stringify(soloVersion.definition)) as { sections: Array<{ id: string; fields: unknown[] }> };
  soloDefinition.sections.find((section) => section.id === "pbe_roster")!.fields.push({ id: "solo_shirt", key: "shirt_size", label: "Shirt size", type: "SELECT", required: false, options: ["S", "M", "L"], scope: "ATTENDEE" });
  await prisma.registrationFormVersion.update({ where: { id: `${P}_solover` }, data: { definition: soloDefinition as never } });
  const soloNow = await prisma.clubEventRegistration.findFirstOrThrow({ where: { eventId: soloEventId }, include: { registration: true } });
  await club.amendClubRegistration(clubOf("f"), soloEventId, actor, soloEdit(["y1", "y2", "y3", "y4", "tlt19"], [], soloNow.registration.updatedAt), now);
  const soloFlag = await prisma.clubTeamMemberPermission.findFirstOrThrow({ where: { clubEventRegistrationId: soloNow.id } });
  assert(soloFlag.status === "PENDING" && soloFlag.ageOnAgeDate === 19, "the 19-year-old on the solo team is flagged pending (age counted on the event day there)");
  await permissions.decideTeamPermission({ permissionId: soloFlag.id, decision: "DECLINED", actor: { userId: staffUserId }, scope: { eventId: soloEventId } });
  const soloAfter = await prisma.clubEventRegistration.findFirstOrThrow({ where: { eventId: soloEventId }, include: { registration: { include: { attendees: true } } } });
  const attendeeOfPerson = (key: string) => soloAfter.registration.attendees.find((attendee) => attendee.personId === personOf.get(`f:${key}`)!)!;
  const selfService = async (key: string) => prisma.$transaction((tx) => updateTieredRegistrationAnswersWithClient(tx, {
    notifyApprovers: true, registrationId: soloAfter.registrationId, clientRequestId: randomUUID(), expectedUpdatedAt: currentUpdatedAt.toISOString(),
    attendees: [{ attendeeId: attendeeOfPerson(key).id, responses: { shirt_size: "M" } }],
    now, audit: { action: "ATTENDEE_ANSWERS_UPDATED", summary: (code) => `Updated answers for ${code}.`, metadata: {} },
  }));
  let currentUpdatedAt = soloAfter.registration.updatedAt;
  await selfService("y1");
  currentUpdatedAt = (await prisma.registration.findUniqueOrThrow({ where: { id: soloAfter.registrationId } })).updatedAt;
  assert((attendeeOfPerson("y1") && ((await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: attendeeOfPerson("y1").id } })).formResponses as { shirt_size?: string }).shirt_size === "M"), "a teammate's edit goes through although another team member's permission was declined");
  const ownEdit = await caught(selfService("tlt19"));
  assert(ownEdit instanceof Error && (ownEdit as { code?: string }).code === "INVALID_ANSWER" && ownEdit.message.includes("did not approve a team member on this team") && !ownEdit.message.includes("PbeFranTlt"), "the declined person's own edit is stopped, with a message that names nobody");
  console.log("ok  a teammate's declined permission does not block someone else's own edit, but blocks the declined person's");

  // A staff-only confirmation: the same request from a club director's account is ignored, and the person-record match stays.
  const directorActor = { kind: "CLUB_DIRECTOR" as const, attendeeAccountId: otherAccountId, displayName: "Pbe Not Staff" };
  const gammaForDirector = (await prisma.registrationAttendee.findMany({ where: { registrationId: gamma.registrationId }, orderBy: { position: "asc" } }))
    .map((attendee) => ({ attendeeId: attendee.id, clientId: `existing-${attendee.id}`, responses: attendee.formResponses as Record<string, unknown> }));
  const gammaAnswers = await amendments.currentRegistrationAnswers(eventId, gamma.registrationId);
  const nonStaffInput = { clientRequestId: randomUUID(), expectedUpdatedAt: gammaAnswers!.updatedAt, reason: "", responses: gammaAnswers!.responses, previewOnly: true as boolean,
    attendees: [...gammaForDirector, { attendeeId: null, clientId: "dir-new-1", differentPerson: true, responses: { first_name: "PbeDana", last_name: "Dd3", attendee_age: "12", attendee_type: "Pathfinder" } }] };
  const directorQuote = await amendments.previewRegistrationAmendment(eventId, gamma.registrationId, nonStaffInput);
  await expectCode(amendments.amendRegistration(eventId, gamma.registrationId, { ...nonStaffInput, previewOnly: false, quoteFingerprint: directorQuote.quoteFingerprint }, directorActor, now), "TEAM_RULES", "a non-staff actor's different-person confirmation is ignored", ["is already on another team from your club"]);
  console.log("ok  the different-person confirmation is honored for staff only");
  console.log("ok  an event with team rules and one registration per club keeps the size and alternate rules on every edit, director and staff");

  // 15i. The partner club (#963): picked from the directory, "Not listed" with a typed name, and never the team's own club.
  const ownClubName = `Pbe Club g ${P}`;
  await expectCode(submit("g", "Gee Own", [person("g", "y1"), person("g", "y2")], missouri!.id, { partner_club: ownClubName }), "INVALID_SUBMISSION", "a team's own club is refused as its partner", ["different club from your own"]);
  await expectCode(submit("g", "Gee Own", [person("g", "y1"), person("g", "y2")], missouri!.id, { partner_club: ownClubName.toLowerCase() }), "INVALID_SUBMISSION", "the refusal ignores case", ["different club from your own"]);
  assert(!(await prisma.clubEventRegistration.findFirst({ where: { eventId, organizationId: clubOf("g") } })), "a refused partner saved nothing");
  await submit("g", "Gee One", [person("g", "y1"), person("g", "y2")], missouri!.id, { partner_club: `Pbe Club b ${P}` });
  const geeOne = await rowOf("g", "Gee One");
  const geeAnswers = (await amendments.currentRegistrationAnswers(eventId, geeOne.registrationId))!;
  assert(geeAnswers.responses.partner_club === `Pbe Club b ${P}`, "a partner picked from the directory is saved");
  await submit("g", "Gee Two", [person("g", "y3"), person("g", "y4")], missouri!.id, { partner_club: "Not listed", partner_club_other: "Sample Falcons" });
  const geeTwoFilled = await loadFilledTeamForm({ eventId, organizationId: clubOf("g"), teamKey: "gee two" });
  assert(geeTwoFilled && renderToStaticMarkup(createElement(TeamFormSheet, { model: geeTwoFilled.model })).includes("Sample Falcons"), "a not-listed partner prints by its typed name on the team form");
  const geeTwoPacket = await getClubPacketData(eventId, clubOf("g"), "gee two");
  assert(geeTwoPacket?.otherDetails.partnerClub === "Sample Falcons", `the packet and report show the typed partner, got ${geeTwoPacket?.otherDetails.partnerClub}`);
  const geeOnePacket = await getClubPacketData(eventId, clubOf("g"), "gee one");
  assert(geeOnePacket?.otherDetails.partnerClub === `Pbe Club b ${P}`, "the packet shows a directory partner");
  // Staff cannot save the own club as the partner either; a different partner is fine, and a director's edit keeps it.
  async function staffAmendPartner(partner: string) {
    const answers = (await amendments.currentRegistrationAnswers(eventId, geeOne.registrationId))!;
    const kept = (await prisma.registrationAttendee.findMany({ where: { registrationId: geeOne.registrationId }, orderBy: { position: "asc" } }))
      .map((attendee) => ({ attendeeId: attendee.id, clientId: `existing-${attendee.id}`, responses: attendee.formResponses as Record<string, unknown> }));
    const amendInput = { clientRequestId: randomUUID(), expectedUpdatedAt: answers.updatedAt, reason: "Staff partner check", responses: { ...answers.responses, partner_club: partner }, attendees: kept, previewOnly: true as boolean };
    const quote = await amendments.previewRegistrationAmendment(eventId, geeOne.registrationId, amendInput);
    return amendments.amendRegistration(eventId, geeOne.registrationId, { ...amendInput, previewOnly: false, quoteFingerprint: quote.quoteFingerprint }, staffActor, now);
  }
  await expectCode(staffAmendPartner(ownClubName), "INVALID_AMENDMENT", "staff cannot set the team's own club as its partner", ["different club from your own"]);
  await staffAmendPartner(`Pbe Club c ${P}`);
  assert((await amendments.currentRegistrationAnswers(eventId, geeOne.registrationId))!.responses.partner_club === `Pbe Club c ${P}`, "staff can change the partner to another club");
  const geeOneNow = await rowOf("g", "Gee One");
  const geeEdit = {
    clientRequestId: randomUUID(), expectedUpdatedAt: geeOneNow.registration.updatedAt.toISOString(), selectedMemberIds: ["y1", "y2"].map((key) => members.get(`g:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(["y1", "y2"].map((key) => [clientId("g", key), { attendee_type: "Pathfinder" }])), teamKey: "gee one",
  };
  await club.amendClubRegistration(clubOf("g"), eventId, actor, geeEdit, now);
  const geeKept = (await amendments.currentRegistrationAnswers(eventId, geeOne.registrationId))!.responses;
  assert(geeKept.partner_club === `Pbe Club c ${P}` && geeKept.club_name === ownClubName, "a director's edit keeps the partner and the own club");
  console.log("ok  a partner club is picked from the directory or typed, never the team's own club, for submit and staff amendment");

  // 16. An event without team rules is a club event as it always was.
  await prisma.registrationForm.create({
    data: {
      id: `${P}_plainform`, eventId: plainEventId, createdByUserId: staffUserId, name: "plain", slug: `${S}-plain-form`, status: RegistrationFormStatus.PUBLISHED,
      versions: { create: { id: `${P}_plainver`, createdByUserId: staffUserId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition: form.versions[0]!.definition as never } },
    },
  });
  const plainInput = (people: Person[]) => ({ ...input(people), versionId: `${P}_plainver` });
  await club.submitClubRegistration(clubOf("a"), plainEventId, actor, plainInput([person("a", "y1"), person("a", "y2")]), now, { locationId: null });
  const plainRow = await prisma.clubEventRegistration.findFirstOrThrow({ where: { eventId: plainEventId } });
  assert(plainRow.teamKey === "" && plainRow.teamName === null, "a plain club registration has no team name and the empty key");
  await expectCode(saveTeamResult(plainEventId, plainRow.id, { level: "AREA", placementRank: 1 }, staffUserId), "RESULT_INVALID", "results can only be entered on an event with team rules");
  await expectCode(club.submitClubRegistration(clubOf("a"), plainEventId, actor, { ...plainInput([person("a", "y3"), person("a", "y4")]), idempotencyKey: randomUUID() }, now, { locationId: null }), "CLUB_ALREADY_REGISTERED", "a plain club event still takes one registration per club");
  await expectCode(club.submitClubRegistration(clubOf("c"), plainEventId, actor, plainInput([person("c", "y1"), person("c", "y2")]), now, { locationId: null, teamName: "Surprise" }), "TEAM_INVALID", "a team name is refused on an event with one registration per club");
  await expectCode(club.submitClubRegistration(clubOf("b"), plainEventId, actor, plainInput([person("b", "y1"), person("b", "y2")]), now, { locationId: null, draftKey: draftKey() }), "TEAM_INVALID", "a draft id is refused there too");
  // No size, alternate or age rule applies to an event without rules: one person, aged 20 on 2026-01-01, a coach in a role of their own.
  await club.submitClubRegistration(clubOf("b"), plainEventId, actor, plainInput([person("b", "y5"), person("b", "y6")]), now, { locationId: null });
  const plainWorkspace = await club.getClubEventWorkspace(clubOf("a"), plainEventId, now);
  assert(!plainWorkspace.teams.multiple && plainWorkspace.registration?.teamKey === "" && plainWorkspace.event.ageAsOf === false, "the plain workspace is the one registration, ages on the event day");
  const plainList = (await club.listClubEvents(clubOf("a"), now)).find((entry) => entry.id === plainEventId)!;
  assert(!plainList.multipleTeams && plainList.registration && plainList.teams.length === 0, "the plain event list shows the one registration");
  console.log("ok  an event without team rules behaves exactly as before");

  // 17. A team registered on the older form (with the role and release questions) is amended after the form dropped them (#1044).
  // The director's page sends only the answers the current form asks; the answers only the older version has are carried over.
  await addMember("g", "old1", "youth", "YOUTH", "PbeOld", "One");
  await addMember("g", "old2", "youth", "YOUTH", "PbeOld", "Two");
  await addMember("g", "old3", "youth", "YOUTH", "PbeOld", "Three");
  await submit("g", "Old Form Team", [person("g", "old1"), person("g", "old2")], iowa!.id);
  const { getFormTemplate } = await import("../modules/forms/definition");
  const currentDefinition = getFormTemplate("pbe_registration")!.definition;
  assert(!JSON.stringify(currentDefinition).includes("attendee_type"), "the current template has no role question");
  await prisma.registrationFormVersion.updateMany({ where: { formId: form.id, status: RegistrationFormStatus.PUBLISHED }, data: { status: RegistrationFormStatus.ARCHIVED } });
  await prisma.registrationFormVersion.create({
    data: { id: `${P}_norolever`, formId: form.id, createdByUserId: staffUserId, versionNumber: 2, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition: currentDefinition as never },
  });
  const oldRow = await rowOf("g", "Old Form Team");
  const keepOld = (selected: string[]) => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: oldRow.registration.updatedAt.toISOString(), selectedMemberIds: selected.map((key) => members.get(`g:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    // What the current form's page sends: no role answer.
    attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("g", key), {}])),
    teamKey: "old form team",
  });
  await club.amendClubRegistration(clubOf("g"), eventId, actor, keepOld(["old1", "old2"]), now);
  const keptAttendees = await prisma.registrationAttendee.findMany({ where: { registrationId: oldRow.registrationId } });
  assert(keptAttendees.length === 2 && keptAttendees.every((attendee) => (attendee.formResponses as { attendee_type?: string }).attendee_type === "Pathfinder"), "an amendment of a team from the older form keeps its role answers and is not asked for a role");
  console.log("ok  a team registered on the older form is amended without the role question, keeping its older answers");

  // 18. The director (here staff acting as the director, the same engine path as the staff amendment) adds a new person to
  // the old-form team after the form dropped the role question (#1050). The save succeeds; the new person gets the member
  // answer and counts as a member, the existing people keep their stored answers, and anyone over the age limit is a coach.
  const keepOldWith = async (selected: string[]) => {
    const row = await rowOf("g", "Old Form Team");
    return {
      clientRequestId: randomUUID(), expectedUpdatedAt: row.registration.updatedAt.toISOString(), selectedMemberIds: selected.map((key) => members.get(`g:${key}`)!),
      keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
      attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("g", key), {}])),
      teamKey: "old form team",
    };
  };
  await club.amendClubRegistration(clubOf("g"), eventId, actor, await keepOldWith(["old1", "old2", "old3"]), now);
  const afterAdd = await prisma.registrationAttendee.findMany({ where: { registrationId: oldRow.registrationId } });
  const newcomer = afterAdd.find((attendee) => attendee.personId === personOf.get("g:old3"))!;
  assert(afterAdd.length === 3, "the new person was newcomer to the old-form team");
  assert((newcomer.formResponses as { attendee_type?: string }).attendee_type === "Pathfinder", "the new person on an old-form team gets the Pathfinder answer");
  assert((newcomer.profileSnapshot as { teamRole?: string }).teamRole === "MEMBER", "the new person counts as a member");
  assert(afterAdd.filter((attendee) => attendee.id !== newcomer.id).every((attendee) => (attendee.formResponses as { attendee_type?: string }).attendee_type === "Pathfinder"), "existing people keep their stored answers");
  await addMember("g", "oldadult", "adult", "YOUTH", "PbeOld", "Adult");
  await club.amendClubRegistration(clubOf("g"), eventId, actor, await keepOldWith(["old1", "old2", "old3", "oldadult"]), now);
  const adultRow = (await prisma.registrationAttendee.findMany({ where: { registrationId: oldRow.registrationId } })).find((attendee) => attendee.personId === personOf.get("g:oldadult"))!;
  assert((adultRow.profileSnapshot as { teamRole?: string }).teamRole === "COACH", "a new person over the age limit is still a coach on an old-form team");
  console.log("ok  a person added to a team on the older form gets the member answer and counts as a member; the age rule still applies");

  // 19. A coach on two teams of one club counts and pays once, on the team registered first (#2080). The form is priced here
  // (Pathfinder $10, Coach $15) so the charge can be seen: team one is $35 and team two $20, never $35 twice.
  const { cancelRegistration, reactivateRegistration, moveRegistrationToWaitlist, promoteRegistrationFromWaitlist } = await import("../modules/registrations/lifecycle-repository");
  const { listRegistrations } = await import("../modules/registrations/repository");
  const { projectCheckInArrivals } = await import("../modules/checkin/arrival-view");
  const { COUNTED_WITH_ANOTHER_TEAM_NOTE } = await import("../modules/club-teams/shared-coach-seats-domain");
  // The version with the role question is the published one again, and the role answer prices it.
  await prisma.registrationFormVersion.update({ where: { id: `${P}_norolever` }, data: { status: RegistrationFormStatus.ARCHIVED } });
  await prisma.registrationFormVersion.update({ where: { id: versionId }, data: { status: RegistrationFormStatus.PUBLISHED } });
  let pricedVersions = 0;
  for (const version of await prisma.registrationFormVersion.findMany({ where: { form: { eventId } } })) {
    const definition = JSON.parse(JSON.stringify(version.definition)) as { sections: Array<{ fields: Array<Record<string, unknown>> }> };
    const role = definition.sections.flatMap((section) => section.fields).find((field) => field.key === "attendee_type");
    if (!role) continue;
    role.choicePricesCents = { Pathfinder: 1000, TLT: 1000, Coach: 1500 };
    await prisma.registrationFormVersion.update({ where: { id: version.id }, data: { definition: definition as never } });
    pricedVersions += 1;
  }
  assert(pricedVersions > 0, "a form version asks the role question");
  for (let index = 1; index <= 4; index += 1) await addMember("h", `y${index}`, "youth", "YOUTH", "PbeHana", `Hh${index}`);
  await addMember("h", "coach1", "adult", "STAFF", "PbeCoach", "Shared");
  const sharedCoach = personOf.get("h:coach1")!;
  const seatsOfClub = () => prisma.registrationAttendee.count({ where: { eventId, countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { organizationId: clubOf("h") } } } });
  const sharedState = async () => {
    const one = await rowOf("h", "Shared One");
    const two = await rowOf("h", "Shared Two");
    const coachRow = (row: typeof one) => row.registration.attendees.find((attendee) => attendee.personId === sharedCoach)!;
    return { one, two, oneCoach: coachRow(one), twoCoach: coachRow(two), oneTotal: Number(one.registration.totalAmount), twoTotal: Number(two.registration.totalAmount) };
  };
  await submit("h", "Shared One", [person("h", "y1"), person("h", "y2"), coach("h", "coach1")]);
  await submit("h", "Shared Two", [person("h", "y3"), person("h", "y4"), coach("h", "coach1")], iowa!.id);
  let shared = await sharedState();
  assert(shared.oneCoach.countsForEvent && !shared.twoCoach.countsForEvent, "the coach counts on the team registered first only");
  assert(shared.oneTotal === 35 && shared.twoTotal === 20, `the coach is charged once, on the first team: got ${shared.oneTotal} and ${shared.twoTotal}`);
  assert(await seatsOfClub() === 5, "two teams sharing a coach take five seats, not six");
  const iowaSeats = (await club.locationSeatCounts(prisma, eventId)).get(iowa!.id);
  assert(iowaSeats !== undefined && (await prisma.registrationAttendee.count({ where: { registrationId: shared.two.registrationId } })) === 3, "the second team keeps the coach on its roster");
  const iowaRows = await prisma.registrationAttendee.count({ where: { countsForEvent: true, registration: { locationId: iowa!.id, status: { in: ["SUBMITTED", "CONFIRMED"] } } } });
  assert(iowaSeats === iowaRows, "the second team's site counts the people who take a seat there, without the coach");
  const arrivals = projectCheckInArrivals(await listRegistrations(eventId, { statuses: ["SUBMITTED", "CONFIRMED"] }), { showBalances: false });
  assert(arrivals.filter((arrival) => arrival.lastName === "Shared").length === 1, "check-in lists the shared coach once");
  const sharedForm = await loadFilledTeamForm({ eventId, organizationId: clubOf("h"), teamKey: "shared two" });
  assert(sharedForm?.model.filled?.coaches.some((name) => name.includes(COUNTED_WITH_ANOTHER_TEAM_NOTE)), "the second team's printed form lists the coach with the note");
  // A director edit of the second team keeps the coach uncounted and uncharged.
  const editShared = (row: typeof shared.two, selected: string[], teamKey = "shared two") => ({
    clientRequestId: randomUUID(), expectedUpdatedAt: row.registration.updatedAt.toISOString(), selectedMemberIds: selected.map((key) => members.get(`h:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(selected.map((key) => [clientId("h", key), { attendee_type: key.startsWith("coach") ? "Coach" : "Pathfinder" }])),
    teamKey,
  });
  await club.amendClubRegistration(clubOf("h"), eventId, actor, editShared(shared.two, ["y3", "y4", "coach1"]), now);
  shared = await sharedState();
  assert(!shared.twoCoach.countsForEvent && shared.twoTotal === 20 && shared.oneTotal === 35, `an edit of the second team keeps the coach uncharged there: got ${shared.oneTotal} and ${shared.twoTotal}`);
  // Taking the coach off the second team and putting them back: they come back uncounted, at no charge.
  await club.amendClubRegistration(clubOf("h"), eventId, actor, editShared(shared.two, ["y3", "y4"]), now);
  shared = await sharedState();
  await club.amendClubRegistration(clubOf("h"), eventId, actor, editShared(shared.two, ["y3", "y4", "coach1"]), now);
  shared = await sharedState();
  assert(!shared.twoCoach.countsForEvent && shared.twoTotal === 20, `a coach added again to the second team is not charged there: got ${shared.twoTotal}`);
  // Cancelling the first team moves the coach's seat and charge to the second.
  await cancelRegistration(eventId, shared.one.registrationId, staffUserId, "Synthetic check", now);
  shared = await sharedState();
  assert(shared.twoCoach.countsForEvent && shared.twoTotal === 35, `with the first team cancelled the second team counts and charges the coach: got ${shared.twoTotal}`);
  assert(await seatsOfClub() === 3, "with the first team cancelled the club holds three seats");
  const moved = await prisma.registrationLedgerEntry.findFirst({ where: { registrationId: shared.two.registrationId, sourceType: "SHARED_COACH_SEAT" }, orderBy: { createdAt: "desc" } });
  assert(moved?.kind === "CHARGE" && moved.amountCents === 1500, "the coach's charge on the second team is in its ledger");
  const twoLedger = await prisma.registrationLedgerEntry.aggregate({ where: { registrationId: shared.two.registrationId }, _sum: { amountCents: true } });
  assert(twoLedger._sum.amountCents === 3500, `the second team's ledger adds up to its total: got ${twoLedger._sum.amountCents}`);
  // Reinstating the first team leaves the seat and the charge with the second, which already holds them.
  await reactivateRegistration(eventId, shared.one.registrationId, staffUserId, "Synthetic check", now);
  shared = await sharedState();
  assert(!shared.oneCoach.countsForEvent && shared.twoCoach.countsForEvent && shared.oneTotal === 20 && shared.twoTotal === 35, `the reinstated first team does not take the coach back: got ${shared.oneTotal} and ${shared.twoTotal}`);
  assert(await seatsOfClub() === 5, "the reinstated club holds five seats again");
  // An edit adding the coach to the earlier team: they come back uncounted and uncharged there, and the second team keeps them.
  await club.amendClubRegistration(clubOf("h"), eventId, actor, editShared(shared.one, ["y1", "y2"], "shared one"), now);
  shared = await sharedState();
  assert(shared.oneTotal === 20 && shared.twoTotal === 35, `taking the uncounted coach off the first team changes no total: got ${shared.oneTotal} and ${shared.twoTotal}`);
  await club.amendClubRegistration(clubOf("h"), eventId, actor, editShared(shared.one, ["y1", "y2", "coach1"], "shared one"), now);
  shared = await sharedState();
  assert(!shared.oneCoach.countsForEvent && shared.twoCoach.countsForEvent && shared.oneTotal === 20 && shared.twoTotal === 35, `a coach added to the earlier team is not charged there: got ${shared.oneTotal} and ${shared.twoTotal}`);
  assert(await seatsOfClub() === 5, "a coach added to the earlier team takes no second seat");
  // A team promoted from the waitlist gives way to the seat another team holds.
  await prisma.event.update({ where: { id: eventId }, data: { waitlistEnabled: true, autoPromoteWaitlist: false } });
  await moveRegistrationToWaitlist(eventId, shared.two.registrationId, staffUserId, "Synthetic check", now);
  shared = await sharedState();
  assert(shared.oneCoach.countsForEvent && shared.oneTotal === 35, `with the second team waitlisted the first counts and charges the coach: got ${shared.oneTotal}`);
  await promoteRegistrationFromWaitlist(eventId, shared.two.registrationId, staffUserId, "Synthetic check", now);
  shared = await sharedState();
  assert(shared.oneCoach.countsForEvent && !shared.twoCoach.countsForEvent && shared.oneTotal === 35 && shared.twoTotal === 20, `the promoted second team gives way to the first: got ${shared.oneTotal} and ${shared.twoTotal}`);
  assert(await seatsOfClub() === 5, "the promoted club holds five seats");
  const oneLedger = await prisma.registrationLedgerEntry.aggregate({ where: { registrationId: shared.one.registrationId }, _sum: { amountCents: true } });
  const twoLedgerAfter = await prisma.registrationLedgerEntry.aggregate({ where: { registrationId: shared.two.registrationId }, _sum: { amountCents: true } });
  assert(oneLedger._sum.amountCents === 3500 && twoLedgerAfter._sum.amountCents === 2000, `each team's ledger adds up to its total: got ${oneLedger._sum.amountCents} and ${twoLedgerAfter._sum.amountCents}`);
  await prisma.event.update({ where: { id: eventId }, data: { waitlistEnabled: false } });
  console.log("ok  a coach on two teams counts and pays once; an edit keeps it; a cancel moves it; a reinstated, added-to or promoted team gives way");

  // 20. The shared coach transfers to another club: the seat on the second team carries no charge, because the charge
  // moves with the person. Billing adds the same amount before and after.
  const transfers = await import("../modules/club-transfers/repository");
  await prisma.event.update({ where: { id: eventId }, data: { billingMode: "DEFERRED_ORGANIZATION_INVOICE" } });
  // The receiving club's team is registered on the priced form, so it has price lines of its own.
  for (const key of ["y1", "y2"]) await addMember("i", key, "youth", "YOUTH", "PbeIris", `Ii${key}`);
  await submit("i", "Priced Team", [person("i", "y1"), person("i", "y2")]);
  for (const key of ["y5", "y6"]) await addMember("h", key, "youth", "YOUTH", "PbeHana", `Hh${key}`);
  await submit("h", "Shared Three", [person("h", "y5"), person("h", "y6"), coach("h", "coach1")]);
  const billedCents = async () => {
    const { result } = await loadReconciliationFacts(prisma, eventId);
    const mine = new Set((await prisma.clubEventRegistration.findMany({ where: { eventId, organizationId: { in: [clubOf("h"), clubOf("i")] } } })).map((row) => row.registrationId));
    return result.groups.flatMap((group) => group.registrations)
      .filter((entry) => mine.has(entry.registrationId))
      .flatMap((entry) => entry.people)
      .reduce((total, entry) => total + entry.chargeCents, 0);
  };
  const billedBefore = await billedCents();
  const request = await transfers.requestTransfer(clubOf("i"), { fromOrganizationId: clubOf("h"), firstName: "PbeCoach", lastName: "Shared", reason: "Synthetic transfer" }, actor as never, now);
  await transfers.staffOverrideTransfer(request.transferId, { note: "Synthetic check" }, { userId: staffUserId }, now);
  const move = await prisma.memberTransferRegistrationMove.findFirstOrThrow({ where: { transferId: request.transferId, fromRegistrationId: shared.one.registrationId } });
  await transfers.approveRegistrationMove(move.id, "Synthetic check", { userId: staffUserId }, now);
  shared = await (async () => {
    const two = await rowOf("h", "Shared Two");
    return { ...shared, two, twoCoach: two.registration.attendees.find((attendee) => attendee.personId === sharedCoach)!, twoTotal: Number(two.registration.totalAmount) };
  })();
  assert(shared.twoCoach.countsForEvent && shared.twoTotal === 20, `the second team holds the seat without a charge: got ${shared.twoTotal}`);
  const billedAfter = await billedCents();
  assert(billedAfter === billedBefore, `a transferred shared coach is billed once: ${billedBefore} before, ${billedAfter} after`);
  console.log("ok  a transferred shared coach is billed once");

  // The seat moves again, to a third team: it still arrives without the charge.
  const threeBefore = await rowOf("h", "Shared Three");
  await cancelRegistration(eventId, shared.two.registrationId, staffUserId, "Synthetic check", now);
  const three = await rowOf("h", "Shared Three");
  const threeCoach = three.registration.attendees.find((attendee) => attendee.personId === sharedCoach)!;
  assert(threeCoach.countsForEvent && Number(three.registration.totalAmount) === Number(threeBefore.registration.totalAmount), `the third team holds the seat without a charge: got ${Number(three.registration.totalAmount)}`);
  const { result } = await loadReconciliationFacts(prisma, eventId);
  const billedThree = result.groups.flatMap((group) => group.registrations).flatMap((entry) => entry.people).find((entry) => entry.attendeeId === threeCoach.id);
  assert(billedThree?.chargeCents === 0, `the coach is not billed again on the third team: got ${billedThree?.chargeCents}`);
  console.log("ok  a seat moved again still carries no charge");

  // Which row carries the transferred coach's $15, over every order of cancelling the sending club's three teams and the
  // receiving team, then bringing each back, with check-in on neither, the sending side, the receiving side and both.
  await reactivateRegistration(eventId, shared.two.registrationId, staffUserId, "Synthetic check", now);
  const teams = {
    one: shared.one.registrationId,
    two: shared.two.registrationId,
    three: three.registrationId,
    receiving: (await rowOf("i", "Priced Team")).registrationId,
  };
  const attendance = { neither: [], sending: ["h"], receiving: ["i"], both: ["h", "i"] } as const;
  let checks = 0;
  const failures: string[] = [];
  const billedOnce = async (state: string) => {
    const seats = await prisma.registrationAttendee.findMany({
      where: { eventId, personId: sharedCoach, countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
      select: { id: true, registration: { select: { clubRegistration: { select: { organizationId: true } } } } },
    });
    for (const [label, sides] of Object.entries(attendance)) {
      const present = seats.filter((seat) => (sides as readonly string[]).some((side) => seat.registration.clubRegistration?.organizationId === clubOf(side)));
      for (const seat of present) await prisma.checkIn.create({ data: { eventId, registrationAttendeeId: seat.id, idempotencyKey: `${P}-coach-${checks}-${seat.id}` } });
      const facts = await loadReconciliationFacts(prisma, eventId);
      const coach = facts.result.groups.flatMap((group) => group.registrations).flatMap((entry) => entry.people).filter((entry) => seats.some((seat) => seat.id === entry.attendeeId));
      // With anyone checked in, only attended rows are invoiced; with no one, this is the figure on the rows.
      const billed = coach.filter((entry) => present.length === 0 || entry.checkedIn).reduce((total, entry) => total + entry.chargeCents, 0);
      const expected = seats.length > 0 ? 1500 : 0;
      if (billed !== expected) failures.push(`${state}, check-in ${label}: ${billed}`);
      checks += 1;
      // Removed rather than undone, so the later steps can still take the coach off a team.
      if (present.length > 0) await prisma.checkIn.deleteMany({ where: { registrationAttendeeId: { in: present.map((seat) => seat.id) } } });
    }
  };
  const orders = (names: string[]): string[][] => (names.length <= 1 ? [names] : names.flatMap((name) => orders(names.filter((other) => other !== name)).map((rest) => [name, ...rest])));
  for (const order of orders(Object.keys(teams))) {
    const path = order.join(" > ");
    for (const [index, name] of order.entries()) {
      await cancelRegistration(eventId, teams[name as keyof typeof teams], staffUserId, "Synthetic check", now);
      await billedOnce(`cancelled ${order.slice(0, index + 1).join(" > ")}`);
    }
    for (const [index, name] of order.entries()) {
      await reactivateRegistration(eventId, teams[name as keyof typeof teams], staffUserId, "Synthetic check", now);
      await billedOnce(`cancelled ${path}, back ${order.slice(0, index + 1).join(" > ")}`);
    }
  }
  assert(failures.length === 0, `the coach is billed once: ${failures.length} of ${checks} states are not, first ${failures.slice(0, 5).join("; ")}`);
  console.log(`ok  a transferred coach is billed once in all ${checks} team and check-in states`);

  // A staff correction counts as attendance, like a check-in.
  const { recordAttendanceCorrection } = await import("../modules/attendance-reconciliation/repository");
  const sendingSeat = await prisma.registrationAttendee.findFirstOrThrow({ where: { eventId, personId: sharedCoach, countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { organizationId: clubOf("h") } } } });
  await recordAttendanceCorrection({ eventId, attendeeId: sendingSeat.id, kind: "MARK_ATTENDED", reason: "Synthetic check", actorUserId: staffUserId });
  const corrected = (await loadReconciliationFacts(prisma, eventId)).result.groups.flatMap((group) => group.registrations).flatMap((entry) => entry.people).find((entry) => entry.attendeeId === sendingSeat.id);
  assert(corrected?.chargeCents === 1500, `a corrected seat carries the charge, got ${corrected?.chargeCents}`);
  await recordAttendanceCorrection({ eventId, attendeeId: sendingSeat.id, kind: "CLEAR", reason: "Synthetic check", actorUserId: staffUserId });
  console.log("ok  a staff correction decides the billed seat too");

  const receiving = await rowOf("i", "Priced Team");
  await club.amendClubRegistration(clubOf("i"), eventId, actor, {
    clientRequestId: randomUUID(), expectedUpdatedAt: receiving.registration.updatedAt.toISOString(), selectedMemberIds: ["y1", "y2"].map((key) => members.get(`i:${key}`)!),
    keptGuestIds: [] as string[], keptOffRosterAttendeeIds: [] as string[], newGuests: [] as never[],
    attendeeResponses: Object.fromEntries(["y1", "y2"].map((key) => [clientId("i", key), { attendee_type: "Pathfinder" }])),
    teamKey: "priced team",
  }, now);
  assert(!(await rowOf("i", "Priced Team")).registration.attendees.some((attendee) => attendee.personId === sharedCoach), "the coach is off the receiving team");
  await billedOnce("coach taken off the receiving team");
  const counted = await prisma.registrationAttendee.findFirstOrThrow({ where: { eventId, personId: sharedCoach, countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } });
  await cancelRegistration(eventId, counted.registrationId, staffUserId, "Synthetic check", now);
  await billedOnce("coach taken off and the holding team cancelled");
  assert(failures.length === 0, `the coach is billed once after being taken off: ${failures.join("; ")}`);
  console.log("ok  a coach the receiving team drops is billed once on the sending club");
}

main()
  .then(async () => {
    await cleanup();
    console.log("PBE registration verification passed.");
  })
  .catch(async (error) => {
    console.error(error);
    await cleanup().catch((cleanupError) => console.error("cleanup failed", cleanupError));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
