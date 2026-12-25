/**
 * Proves parent sign-up with director approval (#485) against a real PostgreSQL database: the link and key (off until
 * turned on, one event only, old ones stop working), that waiting sign-ups take no seat and bill nothing, approval into
 * a saved draft and into a submitted registration with a class, a parent's later changes, a conference override, and
 * completion invitations for one roster child (one use, replaced, cancelled and expired links, nothing private shown).
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:parent-signup
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient, RegistrationFormStatus } from "@prisma/client";
import { saveDuringHeldEdit } from "./support/held-edit";

loadEnvConfig(process.cwd());
// Synthetic values for this run only, when none are configured.
process.env.SECRET_ENCRYPTION_KEY ||= "verify-parent-signup-synthetic-key-not-a-secret";
process.env.APP_BASE_URL ||= "http://localhost:3000";
process.env.ACCOUNT_EMAIL_SENDER_ADDRESS ||= "events@parent-signup.example.test";

const databaseHost = (() => {
  try { return new URL(process.env.DATABASE_URL ?? "").hostname; } catch { return ""; }
})();
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(databaseHost)) {
  console.error(`Refusing to run: DATABASE_URL points at "${databaseHost || "nothing"}", not a local or CI database.`);
  process.exit(1);
}

const prisma = new PrismaClient();
const P = "psu";
const staffUserId = `${P}_staff`;
const eventId = `${P}_event`;
const otherEventId = `${P}_other_event`;
// Long-ended events for the retention and anonymization checks, so their clean-up runs touch nothing else.
const oldEventId = `${P}_old_event`;
const oldHeldEventId = `${P}_old_held_event`;
const versionOf = (id: string) => `${id}_formver`;
const draftClub = `${P}_club_draft`;
const registeredClub = `${P}_club_registered`;
const actor = { userId: staffUserId, actAsId: `${P}_actas` };
const now = new Date("2026-10-05T15:00:00Z");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function expectCode(promise: Promise<unknown>, code: string, message: string) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  assert(
    error && typeof error === "object" && "code" in error && (error as { code: string }).code === code,
    `${message}: expected ${code}, got ${String(error)}`,
  );
}

const rosterClub = `${P}_club_held_roster`;
const signupClub = `${P}_club_held_signup`;

async function cleanup() {
  const eventIds = [eventId, otherEventId, oldEventId, oldHeldEventId];
  const registrationIds = (await prisma.registration.findMany({ where: { eventId: { in: eventIds } }, select: { id: true } })).map((row) => row.id);
  await prisma.messageOutbox.deleteMany({ where: { OR: [{ registrationId: { in: registrationIds } }, { recipientEmail: { startsWith: `${P}-` } }] } });
  // Amendment records are immutable by trigger; this script's own synthetic rows are removed with the trigger off for that transaction only.
  await prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE "RegistrationOperation" DISABLE TRIGGER "RegistrationOperation_immutable"'),
    prisma.registrationOperation.deleteMany({ where: { eventId: { in: eventIds } } }),
    prisma.$executeRawUnsafe('ALTER TABLE "RegistrationOperation" ENABLE TRIGGER "RegistrationOperation_immutable"'),
  ]);
  await prisma.auditLog.deleteMany({ where: { OR: [{ eventId: { in: eventIds } }, { actorUserId: staffUserId }] } });
  const heldKeys = eventIds.map((id) => `parent-signup-held:${id}`);
  await prisma.messageOutbox.deleteMany({ where: { OR: heldKeys.map((key) => ({ idempotencyKey: { startsWith: `${key}:` } })) } });
  await prisma.adminAlertFeedItem.deleteMany({ where: { occurrenceKey: { in: heldKeys } } });
  await prisma.clubRegistrationDraft.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.clubEventRegistration.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
  await prisma.honor.deleteMany({ where: { id: { in: [`${P}_honor`, `${P}_honor_two`] } } });
  const people = (await prisma.clubRosterMember.findMany({ where: { organizationId: { in: [draftClub, registeredClub, rosterClub, signupClub] } }, select: { personId: true } })).map((row) => row.personId);
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { in: [draftClub, registeredClub, rosterClub, signupClub] } } });
  await prisma.organization.deleteMany({ where: { id: { in: [draftClub, registeredClub, rosterClub, signupClub] } } });
  await prisma.personAnonymization.deleteMany({ where: { approvedByUserId: staffUserId } });
  await prisma.personMerge.deleteMany({ where: { actorUserId: staffUserId } });
  await prisma.person.deleteMany({ where: { OR: [{ id: { in: people.filter((id): id is string => Boolean(id)) } }, { lastName: { startsWith: "Psu" } }] } });
  await prisma.healthSnapshotHold.deleteMany({ where: { placedByUserId: staffUserId } });
  await prisma.person.deleteMany({ where: { id: { startsWith: `${P}_p_` } } });
  await prisma.user.deleteMany({ where: { id: staffUserId } });
}

const field = (id: string, key: string, label: string, type: string, scope: "ATTENDEE" | "REGISTRATION", required = false) => (
  { id: `${P}_${id}`, key, label, helpText: "", type, scope, required, options: [] }
);

async function main() {
  const { registrationFormDefinitionSchema } = await import("../modules/forms/definition");
  const { sealBirthDate } = await import("../modules/club-rosters/birth-dates");
  const { clubAttendeeClientId } = await import("../modules/club-registrations/domain");
  const club = await import("../modules/club-registrations/repository");
  const intake = await import("../modules/parent-signups/intake");
  const parents = await import("../modules/parent-signups/public");
  const review = await import("../modules/parent-signups/review");
  const rosters = await import("../modules/club-rosters/repository");
  const { hashOpaqueToken } = await import("../modules/access/tokens");

  await cleanup();
  await prisma.user.create({ data: { id: staffUserId, email: `${P}-staff@example.test`, displayName: "Parent Sign-up Check Staff", globalRole: "SYSTEM_ADMIN" } });
  for (const id of [draftClub, registeredClub]) {
    await prisma.organization.create({ data: { id, type: "CLUB", name: id, normalizedName: id } });
  }
  for (const id of [eventId, otherEventId]) {
    await prisma.event.create({
      data: {
        id, slug: id.replaceAll("_", "-"), name: "Parent sign-up check", startsAt: new Date("2026-12-05T15:00:00Z"), endsAt: new Date("2026-12-06T22:00:00Z"),
        timezone: "America/Chicago", isPublished: true, registrationOpensOn: "2026-10-01", registrationClosesOn: "2026-11-30",
        billingMode: "DEFERRED_ORGANIZATION_INVOICE", audience: "CLUB",
      },
    });
    const definition = registrationFormDefinitionSchema.parse({
      title: "Parent sign-up check registration", description: "Fictitious.", confirmationMessage: "Registered.",
      attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 50, attendeeLabel: "Club member", addButtonLabel: "Add" },
      sections: [
        { id: `${P}_contact`, title: "Contact", description: "", fields: [
          field("c_first", "primary_contact_first_name", "First name", "TEXT", "REGISTRATION", true),
          field("c_last", "primary_contact_last_name", "Last name", "TEXT", "REGISTRATION", true),
          field("c_email", "email", "Email", "EMAIL", "REGISTRATION", true),
        ] },
        { id: `${P}_roster`, title: "Roster", description: "", fields: [
          field("a_first", "first_name", "First name", "TEXT", "ATTENDEE", true),
          field("a_last", "last_name", "Last name", "TEXT", "ATTENDEE", true),
          field("a_age", "attendee_age", "Age", "NUMBER", "ATTENDEE", true),
          field("a_shirt", "shirt_note", "Shirt note", "TEXT", "ATTENDEE"),
          field("a_phone", "child_phone", "Phone for this child", "PHONE", "ATTENDEE"),
        ] },
      ],
    });
    await prisma.registrationForm.create({
      data: {
        id: `${id}_form`, eventId: id, createdByUserId: staffUserId, name: definition.title, slug: `${P}-form`, status: RegistrationFormStatus.PUBLISHED,
        versions: { create: { id: versionOf(id), createdByUserId: staffUserId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition } },
      },
    });
  }
  const session = await prisma.honorSession.create({ data: { eventId, name: "Sabbath", normalizedName: "sabbath" } });
  await prisma.honor.create({ data: { id: `${P}_honor`, code: "PSU-001", name: "Sign-up Honor", normalizedName: "sign-up honor psu" } });
  const offeringId = `${P}_offering`;
  await prisma.honorOffering.create({ data: { id: offeringId, eventId, honorId: `${P}_honor`, sessionId: session.id, span: "SINGLE_SESSION", capacity: 5 } });

  // One club has already registered, with one person.
  const person = await prisma.person.create({ data: { firstName: "Existing", lastName: "Psumember" } });
  const member = await prisma.clubRosterMember.create({
    data: { organizationId: registeredClub, clubYear: "2026-27", personId: person.id, attendeeType: "YOUTH", role: "Pathfinder", sealedBirthDate: sealBirthDate("2014-03-02"), gender: "FEMALE", source: "DIRECTOR" },
  });
  await club.submitClubRegistration(registeredClub, eventId, actor, {
    versionId: versionOf(eventId), idempotencyKey: randomUUID(),
    responses: { primary_contact_first_name: "Psu", primary_contact_last_name: "Psudirector", email: `${P}-director@example.test` },
    attendees: [{ clientId: clubAttendeeClientId(member.id), responses: {} }],
    website: "",
  }, now);

  // 1. Off until turned on; the link and key work for one club and one event only, and old ones stop working.
  assert((await intake.getParentIntakeView(draftClub, eventId)).enabled === false, "sign-up is off by default");
  async function turnOn(organizationId: string, targetEvent: string, action: "ENABLE" | "NEW_LINK" = "ENABLE") {
    const view = await intake.setParentIntake(organizationId, targetEvent, actor, action);
    assert(view.enabled && !view.unreadable, "turned on");
    return { token: view.url.split("/").at(-1)!, key: view.key };
  }
  const first = await turnOn(draftClub, eventId);
  const elsewhere = await turnOn(draftClub, otherEventId);
  const second = await turnOn(registeredClub, eventId);
  const child = (key: string, firstName: string, extra: Record<string, unknown> = {}) => ({
    registrationKey: key, childFirstName: firstName, childLastName: "Psuchild", birthDate: "2015-05-04", gender: "MALE", answers: { shirt_note: "Small" },
    classOfferingIds: [], parentName: "Psu Parent", parentEmail: `${P}-parent@example.test`, parentPhone: "(515) 555-0100", website: "", ...extra,
  });
  await expectCode(parents.submitParentSignup(first.token, child("", "Nokey"), now).catch((error) => { throw Object.assign(error, { code: error.code ?? "INVALID" }); }), "INVALID", "no key is refused");
  await expectCode(parents.submitParentSignup(first.token, child("ZZZZ-ZZZZ", "Wrong"), now), "KEY_REFUSED", "a wrong key is refused");
  await expectCode(parents.submitParentSignup(first.token, child(elsewhere.key, "Wrong"), now), "KEY_REFUSED", "another event's key is refused");
  await expectCode(parents.submitParentSignup(first.token, child(second.key, "Wrong"), now), "KEY_REFUSED", "another club's key is refused");
  const replaced = await turnOn(draftClub, eventId, "NEW_LINK");
  await expectCode(parents.submitParentSignup(first.token, child(first.key, "Old"), now), "UNAVAILABLE", "the old link stops working");
  await expectCode(parents.submitParentSignup(replaced.token, child(first.key, "Old"), now), "KEY_REFUSED", "the old key stops working");
  console.log("ok  link and key: off by default, one club and event, replaced ones refused");

  // 2. A waiting sign-up holds no seat and bills nothing.
  const billed = () => prisma.registration.findMany({ where: { eventId }, select: { totalAmount: true, _count: { select: { attendees: true } } } });
  const before = JSON.stringify(await billed());
  const picks = { classOfferingIds: [offeringId] };
  await parents.submitParentSignup(replaced.token, child(replaced.key, "Draftkid", picks), now);
  await parents.submitParentSignup(replaced.token, child(replaced.key, "Draftkid", picks), now);
  await parents.submitParentSignup(second.token, child(second.key, "Addedkid", picks), now);
  assert(await prisma.clubParentSubmission.count({ where: { eventId } }) === 2, "the same child sent twice is one sign-up");
  assert(JSON.stringify(await billed()) === before, "nothing is billed or seated while waiting");
  assert(await prisma.honorEnrollment.count({ where: { offeringId } }) === 0, "no class seat while waiting");
  assert(await prisma.clubRosterMember.count({ where: { organizationId: draftClub } }) === 0, "no roster entry while waiting");
  console.log("ok  waiting: no seat, no bill, no roster entry, duplicates collapse");

  const itemFor = async (organizationId: string) => (await review.getDirectorQueue(organizationId, eventId)).items[0]!;
  const director = { kind: "DIRECTOR" as const, actor };

  // 3. Approval before the club registers goes into its draft; after, into the registration.
  const draftItem = await itemFor(draftClub);
  assert(draftItem.kind === "NEW", "a child not on the roster is a new person");
  await expectCode(review.decideSubmission({ eventId, organizationId: registeredClub }, draftItem.id, { decision: "APPROVE", revision: draftItem.revision, reason: "" }, director, now), "NOT_FOUND", "another club's sign-up is not found");
  await review.decideSubmission({ eventId, organizationId: draftClub }, draftItem.id, { decision: "APPROVE", revision: draftItem.revision, reason: "" }, director, now);
  const added = await prisma.clubRosterMember.findFirstOrThrow({ where: { organizationId: draftClub } });
  const draft = await prisma.clubRegistrationDraft.findFirstOrThrow({ where: { eventId, organizationId: draftClub } });
  const draftText = JSON.stringify(draft);
  assert(draftText.includes(added.id) && draftText.includes(offeringId), "the child and the class are in the draft");
  const draftAnswers = draft.attendeeResponses as Record<string, { shirt_note?: string } | undefined>;
  assert(draftAnswers[added.id]?.shirt_note === "Small", "the parent's answer is in the draft under the roster member");
  assert(!draftAnswers[clubAttendeeClientId(added.id)], "and not under a key the draft drops");
  assert((draft.honorSelections as Record<string, string[]>)[clubAttendeeClientId(added.id)]?.includes(offeringId), "the class pick is under the attendee key");
  const { findPlacement } = await import("../modules/parent-signups/apply");
  const placed = await findPlacement(draftClub, eventId, added.id);
  assert(placed?.kind === "DRAFT" && placed.responses.shirt_note === "Small" && placed.classOfferingIds.includes(offeringId), "and it reads back");
  assert(JSON.stringify(await billed()) === before, "a draft bills nothing");

  const addedItem = await itemFor(registeredClub);
  await review.decideSubmission({ eventId, organizationId: registeredClub }, addedItem.id, { decision: "APPROVE", revision: addedItem.revision, reason: "" }, director, now);
  const seated = () => prisma.registrationAttendee.count({ where: { registration: { eventId, clubRegistration: { organizationId: registeredClub } } } });
  assert(await seated() === 2, "the child is added to the submitted registration");
  assert(await prisma.honorEnrollment.count({ where: { offeringId } }) === 1, "with the class");
  console.log("ok  approval: into the draft, and into the submitted registration with a class");

  // 4. A parent's changes: contact details apply at once; a name change waits for the director.
  const statusToken = `${P}-status-token-synthetic-0001`;
  await prisma.clubParentSubmission.update({ where: { id: addedItem.id }, data: { statusTokenHash: hashOpaqueToken(statusToken) } });
  const current = await parents.resolveParentStatus(statusToken, now);
  const edit = { ...current.values, parentPhone: "(515) 555-0101" };
  const contact = await parents.editParentSignup(statusToken, { ...edit, answers: { ...edit.answers, child_phone: "(515) 555-0102" } }, now);
  assert(contact.needsApproval === false, "a phone change needs no approval");
  assert((await itemFor(registeredClub)).status === "APPROVED", "still approved");
  const renamed = await parents.resolveParentStatus(statusToken, now);
  const major = await parents.editParentSignup(statusToken, { ...renamed.values, childFirstName: "Renamedkid" }, now);
  assert(major.needsApproval === true, "a name change needs approval");
  const waiting = await itemFor(registeredClub);
  assert(waiting.status === "PENDING" && waiting.kind === "UPDATE", "back in the queue as an update");
  const rosterNames = async () => (await prisma.clubRosterMember.findMany({ where: { organizationId: registeredClub }, select: { person: { select: { firstName: true } } } })).map((row) => row.person?.firstName);
  assert(!(await rosterNames()).includes("Renamedkid"), "the registered version is unchanged until approved");
  const conferenceActor = { kind: "CONFERENCE" as const, userId: staffUserId };
  await expectCode(review.decideSubmission({ eventId }, waiting.id, { decision: "DECLINE", revision: waiting.revision, reason: "Synthetic override reason" }, conferenceActor, now), "NOT_POSSIBLE", "a change waiting for the director can't be overridden");
  assert(await seated() === 2, "the approved child stays on the registration");
  console.log("ok  changes: contact applies at once, name waits, no override while waiting");

  // A contact answer saved while another edit of the registered answers is in progress keeps both.
  const { applyContactAnswers } = await import("../modules/parent-signups/apply");
  const childId = (await prisma.clubParentSubmission.findUniqueOrThrow({ where: { id: addedItem.id }, select: { rosterMemberId: true } })).rosterMemberId!;
  const registered = await findPlacement(registeredClub, eventId, childId);
  assert(registered?.kind === "REGISTRATION", "the added child is on the submitted registration");
  const owner = await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: registered.attendeeId }, select: { registrationId: true } });
  const answers = await saveDuringHeldEdit(prisma, { registrationId: owner.registrationId, attendeeId: registered.attendeeId }, () => (
    applyContactAnswers(registeredClub, eventId, childId, { child_phone: "(515) 555-0103" })
  ));
  assert(answers.held_note === "kept" && answers.child_phone === "(515) 555-0103", `both edits are kept, got ${JSON.stringify(answers)}`);
  console.log("ok  a contact answer saved during another edit keeps both");

  // An archived event (#159): the parent's private link still shows the sign-up, and nothing changes.
  await prisma.event.update({ where: { id: eventId }, data: { archivedAt: now } });
  const archivedStatus = await parents.resolveParentStatus(statusToken, now);
  const archivedEdit = await parents.editParentSignup(statusToken, { ...archivedStatus.values }, now).then(() => "saved", (error: Error) => error.message);
  await prisma.event.update({ where: { id: eventId }, data: { archivedAt: null } });
  assert(archivedStatus.archived && !archivedStatus.editable, "an archived event shows the sign-up read-only");
  assert(archivedEdit.startsWith("This event is archived"), "a change on an archived event is refused");
  console.log("ok  archived: the status link stays view-only");

  // 5. Staff override needs a reason; declining an approved child takes them off the event.
  await review.decideSubmission({ eventId, organizationId: registeredClub }, waiting.id, { decision: "APPROVE", revision: waiting.revision, reason: "" }, director, now);
  assert((await rosterNames()).includes("Renamedkid"), "the approved change is applied");
  const decided = await itemFor(registeredClub);
  const conference = { kind: "CONFERENCE" as const, userId: staffUserId };
  await expectCode(review.decideSubmission({ eventId }, decided.id, { decision: "DECLINE", revision: decided.revision, reason: " " }, conference, now), "VALIDATION_FAILED", "an override needs a reason");
  await review.decideSubmission({ eventId }, decided.id, { decision: "DECLINE", revision: decided.revision, reason: "Synthetic override reason" }, conference, now);
  assert(await seated() === 1, "the override removes the child from the registration");
  assert(await prisma.honorEnrollment.count({ where: { offeringId, registration: { clubRegistration: { organizationId: registeredClub } } } }) === 0, "and their class seat");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { eventId, action: "PARENT_SIGNUP_OVERRIDDEN" } });
  assert(audit.actorUserId === staffUserId && JSON.stringify(audit.metadata).includes("Synthetic override reason"), "the override is audited with its reason");
  const logged = JSON.stringify(await prisma.auditLog.findMany({ where: { eventId, action: { startsWith: "PARENT_SIGNUP" } } }));
  assert(!logged.includes("2015-05-04") && !logged.includes("Psuchild") && !logged.includes("Small"), "no name, birth date or answer in the audit trail");
  console.log("ok  staff override: reason required, removed, audited");

  // The conference's decline stands: a parent's later change, or sending it again, doesn't put it back in the director's queue.
  await parents.editParentSignup(statusToken, { ...(await parents.resolveParentStatus(statusToken, now)).values, childFirstName: "Againkid" }, now);
  assert((await itemFor(registeredClub)).status === "DECLINED", "a later change stays not approved");
  const counted = await prisma.clubParentSubmission.count({ where: { eventId } });
  await parents.submitParentSignup(second.token, child(second.key, "Againkid"), now);
  assert(await prisma.clubParentSubmission.count({ where: { eventId } }) === counted, "sending the child again adds nothing");
  console.log("ok  conference decline: a parent's change or resend can't reopen it");

  // Sending the same child again emails the private link again to the address on file, no more than every ten minutes.
  const sent = () => prisma.messageOutbox.count({ where: { recipientEmail: `${P}-parent@example.test`, templateKey: "PARENT_SIGNUP_RECEIVED" } });
  const beforeResend = await sent();
  await parents.submitParentSignup(second.token, child(second.key, "Againkid"), now);
  assert(await sent() === beforeResend, "not twice within ten minutes");
  await prisma.messageOutbox.updateMany({ where: { recipientEmail: `${P}-parent@example.test` }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
  await parents.submitParentSignup(second.token, child(second.key, "Againkid"), now);
  assert(await sent() === beforeResend + 1, "the link is emailed again");
  console.log("ok  resend: the status link goes to the address on file");

  // A class rule the child doesn't clearly meet is refused before anything is written.
  await prisma.honorOffering.update({ where: { id: offeringId }, data: { minimumClassLevel: "GUIDE" } });
  await parents.submitParentSignup(second.token, child(second.key, "Levelkid", picks), now);
  const levelItem = (await review.getDirectorQueue(registeredClub, eventId)).items.find((item) => item.childName.includes("Levelkid"))!;
  const writes = async () => JSON.stringify([
    await seated(),
    await prisma.clubRosterMember.count({ where: { organizationId: registeredClub } }),
    await prisma.registrationOperation.count({ where: { eventId } }),
    await prisma.messageOutbox.count(),
  ]);
  const untouched = await writes();
  await expectCode(review.decideSubmission({ eventId, organizationId: registeredClub }, levelItem.id, { decision: "APPROVE", revision: levelItem.revision, reason: "" }, director, now), "CLASS_RULE", "a class level refuses the approval");
  assert(await writes() === untouched, "nothing was added, removed or emailed");
  await review.decideSubmission({ eventId, organizationId: registeredClub }, levelItem.id, { decision: "APPROVE", revision: levelItem.revision, reason: "", skipClassIds: [offeringId] }, director, now);
  assert(await seated() === 2 && await prisma.honorEnrollment.count({ where: { offeringId, registration: { clubRegistration: { organizationId: registeredClub } } } }) === 0, "approved without the class");
  await parents.submitParentSignup(second.token, child(second.key, "Confirmkid", picks), now);
  const confirmItem = (await review.getDirectorQueue(registeredClub, eventId)).items.find((item) => item.childName.includes("Confirmkid"))!;
  await review.decideSubmission({ eventId, organizationId: registeredClub }, confirmItem.id, { decision: "APPROVE", revision: confirmItem.revision, reason: "", confirmClassIds: [offeringId] }, director, now);
  assert(await prisma.honorEnrollment.count({ where: { offeringId, levelConfirmedByDirector: true, registration: { clubRegistration: { organizationId: registeredClub } } } }) === 1, "the director's confirmation is recorded");
  await prisma.honorOffering.update({ where: { id: offeringId }, data: { minimumClassLevel: null } });
  // Take the two extra children off again so the invitation checks start from one person.
  for (const id of [levelItem.id, confirmItem.id]) {
    const item = (await review.getDirectorQueue(registeredClub, eventId)).items.find((entry) => entry.id === id)!;
    await review.decideSubmission({ eventId }, id, { decision: "DECLINE", revision: item.revision, reason: "Synthetic override reason" }, conference, now);
  }
  assert(await seated() === 1, "both taken off again");
  console.log("ok  class rules: refused before any write, then approved without or with confirmation");

  // A class left out of a later approval: the earlier one stays, through the next approval too.
  const otherOfferingId = `${P}_offering_two`;
  await prisma.honor.create({ data: { id: `${P}_honor_two`, code: "PSU-002", name: "Second Sign-up Honor", normalizedName: "second sign-up honor psu" } });
  await prisma.honorOffering.create({ data: { id: otherOfferingId, eventId, honorId: `${P}_honor_two`, sessionId: session.id, span: "SINGLE_SESSION", capacity: 5, minimumClassLevel: "GUIDE" } });
  await parents.submitParentSignup(second.token, child(second.key, "Keepkid", picks), now);
  const keepItem = async () => (await review.getDirectorQueue(registeredClub, eventId)).items.find((item) => item.childName.includes("Keepkid"))!;
  const approveKeep = async (extra: { skipClassIds?: string[] } = {}) => {
    const item = await keepItem();
    await review.decideSubmission({ eventId, organizationId: registeredClub }, item.id, { decision: "APPROVE", revision: item.revision, reason: "", ...extra }, director, now);
  };
  await approveKeep();
  const keepId = (await keepItem()).id;
  const keepToken = `${P}-status-token-synthetic-0002`;
  await prisma.clubParentSubmission.update({ where: { id: keepId }, data: { statusTokenHash: hashOpaqueToken(keepToken) } });
  const keepEdit = async (change: (values: Awaited<ReturnType<typeof parents.resolveParentStatus>>["values"]) => object) => {
    const view = await parents.resolveParentStatus(keepToken, now);
    return parents.editParentSignup(keepToken, { ...view.values, ...change(view.values) }, now);
  };
  await keepEdit(() => ({ classOfferingIds: [otherOfferingId] }));
  await expectCode(approveKeep(), "CLASS_RULE", "the new class is refused");
  await approveKeep({ skipClassIds: [otherOfferingId] });
  const heldClasses = async () => (await prisma.honorEnrollment.findMany({ where: { offeringId: { in: [offeringId, otherOfferingId] }, registration: { clubRegistration: { organizationId: registeredClub } } }, select: { offeringId: true } })).map((row) => row.offeringId);
  assert(JSON.stringify(await heldClasses()) === JSON.stringify([offeringId]), "the earlier class stays");
  const afterSkip = await parents.resolveParentStatus(keepToken, now);
  assert(JSON.stringify(afterSkip.values.classOfferingIds) === JSON.stringify([offeringId]), "and the sign-up records it");
  assert(afterSkip.leftOutClasses.some((label) => label.includes("Second Sign-up Honor")), "the parent is told which class was left out");
  const changed = await keepEdit((values) => ({ answers: { ...values.answers, shirt_note: "Large" } }));
  assert(changed.revision === afterSkip.values.revision + 1, "the edit returns the new revision");
  await approveKeep();
  assert(JSON.stringify(await heldClasses()) === JSON.stringify([offeringId]), "a later approval does not remove it");
  const keepDecided = await keepItem();
  await review.decideSubmission({ eventId }, keepDecided.id, { decision: "DECLINE", revision: keepDecided.revision, reason: "Synthetic override reason" }, conference, now);
  assert(await seated() === 1, "taken off again");
  const contactOnly = await keepEdit((values) => ({ parentPhone: values.parentPhone === "(515) 555-0103" ? "(515) 555-0104" : "(515) 555-0103" }));
  assert(contactOnly.notApproved && contactOnly.revision === (await keepItem()).revision, "a contact edit on a held sign-up keeps its revision");
  await keepEdit(() => ({ parentPhone: "(515) 555-0105" }));
  console.log("ok  left-out class: earlier class kept and recorded, parent told, revisions match");

  // 6. Completion invitations: one child, one event, one use, and nothing from the roster beyond the first name.
  const invitations = await import("../modules/parent-signups/invitations");
  const existingAttendee = () => prisma.registrationAttendee.findFirstOrThrow({ where: { registration: { eventId, clubRegistration: { organizationId: registeredClub } } } });
  await prisma.registrationAttendee.update({ where: { id: (await existingAttendee()).id }, data: { formResponses: { ...((await existingAttendee()).formResponses as object), shirt_note: "Large" } } });
  const invite = async (organizationId: string, memberId: string) => (await invitations.createParentInvitation(organizationId, eventId, actor, memberId, now)).url.split("/").at(-1)!;
  await expectCode(invite(registeredClub, added.id), "NOT_FOUND", "another club's child can't be invited");
  const older = await invite(registeredClub, member.id);
  const newer = await invite(registeredClub, member.id);
  await expectCode(parents.resolveParentInvitation(older, now), "UNAVAILABLE", "a replaced link is refused");
  await expectCode(parents.resolveParentInvitation(`${P}-never-issued-token-000000`, now), "UNAVAILABLE", "an unknown link is refused");
  const shown = await parents.resolveParentInvitation(newer, now);
  assert(shown.childFirstName === "Existing" && !shown.needsBirthDate, "the first name, and no birth date question");
  const payload = JSON.stringify(shown);
  for (const hidden of ["Psumember", "2014-03-02", "Large", "Psudirector", registeredClub, member.id, "totalAmount"]) {
    assert(!payload.includes(hidden), `the parent's page must not carry ${hidden}`);
  }
  await expectCode(parents.resolveParentInvitation(newer, new Date(now.getTime() + 15 * 86_400_000)), "UNAVAILABLE", "an expired link is refused");
  const cancelled = await invite(registeredClub, member.id);
  const open = await prisma.clubParentInvitation.findFirstOrThrow({ where: { rosterMemberId: member.id, status: "INVITED" } });
  await invitations.revokeParentInvitation(registeredClub, eventId, actor, open.id, now);
  await expectCode(parents.resolveParentInvitation(cancelled, now), "UNAVAILABLE", "a cancelled link is refused");

  const answersFrom = (shirt: string) => ({
    answers: { shirt_note: shirt }, classOfferingIds: [] as string[], parentName: "Psu Guardian", parentEmail: `${P}-guardian@example.test`,
    parentPhone: "(515) 555-0100", relationship: "Mother", guardian: true, website: "",
    rosterMemberId: added.id, eventId: otherEventId, childFirstName: "Someone",
  });
  const live = await invite(registeredClub, member.id);
  await parents.submitParentInvitation(live, answersFrom(""), now);
  await expectCode(parents.submitParentInvitation(live, answersFrom("Tiny"), now), "UNAVAILABLE", "a link works once");
  const stored = await prisma.clubParentSubmission.findFirstOrThrow({ where: { rosterMemberId: member.id, channel: "INVITATION" } });
  assert(stored.eventId === eventId && stored.childFirstName === "Existing" && !stored.childLastName && !stored.sealedBirthDate && stored.gender === null, "only what the parent supplied, for the link's own child and event");
  assert(stored.relationship === "Mother" && stored.formVersionId === versionOf(eventId), "who and which form version");
  // A second sign-up for the same child, then both are approved: still one person, and a blank answer changes nothing.
  await parents.submitParentInvitation(await invite(registeredClub, member.id), answersFrom("Medium"), now);
  const waitingInvites = (await review.getDirectorQueue(registeredClub, eventId)).items.filter((item) => item.invited && item.status === "PENDING");
  assert(waitingInvites.length === 2 && waitingInvites.every((item) => item.childName.includes("Psumember") && item.onRegistration), "both are about the child already going");
  const seatedBefore = await seated();
  const blank = waitingInvites.find((item) => item.answers.length === 0)!;
  await review.decideSubmission({ eventId, organizationId: registeredClub }, blank.id, { decision: "APPROVE", revision: blank.revision, reason: "" }, director, now);
  assert(((await existingAttendee()).formResponses as { shirt_note?: string }).shirt_note === "Large", "a blank answer keeps what was there");
  const filled = waitingInvites.find((item) => item.id !== blank.id)!;
  await review.decideSubmission({ eventId, organizationId: registeredClub }, filled.id, { decision: "APPROVE", revision: filled.revision, reason: "" }, director, now);
  assert(await seated() === seatedBefore, "approving a child already going adds nobody");
  assert(((await existingAttendee()).formResponses as { shirt_note?: string }).shirt_note === "Medium", "their answers are updated");
  const afterFilled = (await review.getDirectorQueue(registeredClub, eventId)).items.find((item) => item.id === filled.id)!;
  await review.decideSubmission({ eventId }, afterFilled.id, { decision: "DECLINE", revision: afterFilled.revision, reason: "Synthetic override reason" }, conference, now);
  assert(await seated() === seatedBefore, "declining answers never removes a child the director put on");

  // Held sign-ups: once an event has ended the system administrators are told once, with counts only.
  const notice = await import("../modules/parent-signups/held-notice");
  const held = async (status: "DECLINED" | "PENDING") => prisma.clubParentSubmission.count({ where: { eventId, status } });
  const [declined, pending] = [await held("DECLINED"), await held("PENDING")];
  assert(declined + pending > 0, "the event holds sign-ups");
  await notice.sendDueHeldSignupNotices(now);
  const told = () => prisma.messageOutbox.findMany({ where: { idempotencyKey: { startsWith: `parent-signup-held:${eventId}:` } } });
  assert((await told()).length === 0, "nothing while the event has not ended");
  const afterEnd = new Date("2026-12-08T15:00:00Z");
  await Promise.all([notice.sendDueHeldSignupNotices(afterEnd), notice.sendDueHeldSignupNotices(afterEnd)]);
  const admins = await prisma.user.count({ where: { globalRole: "SYSTEM_ADMIN", accountStatus: "ACTIVE", NOT: { credential: { is: { disabledAt: { not: null } } } } } });
  const messages = await told();
  assert(messages.length === admins && messages.some((message) => message.accountUserId === staffUserId), "one for each active system administrator, even with two sweeps at once");
  for (const message of messages) {
    assert(message.bodyTextSnapshot.includes(`Cancelled (declined by a director or the conference): ${declined}`) && message.bodyTextSnapshot.includes(`Pending approval: ${pending}`), "the two counts");
    assert(message.bodyTextSnapshot.includes(notice.heldSignupsPath(eventId)), "a link to where they can be seen");
    for (const hidden of ["Psumember", "Existing", "Psu Guardian", "Psu Parent", `${P}-guardian`, `${P}-parent`, registeredClub, draftClub]) {
      assert(!message.bodyTextSnapshot.includes(hidden) && !message.subjectSnapshot.includes(hidden), `the notice must not carry ${hidden}`);
    }
  }
  await notice.sendDueHeldSignupNotices(afterEnd);
  assert((await told()).length === admins, "never a second notice for an event");
  console.log("ok  held sign-ups: system administrators told once after the event, counts only");

  // Turning sign-up off stops invitations; taking the child off the roster erases them.
  const beforeOff = await invite(registeredClub, member.id);
  await intake.setParentIntake(registeredClub, eventId, actor, "DISABLE");
  await expectCode(parents.resolveParentInvitation(beforeOff, now), "UNAVAILABLE", "turning sign-up off stops the link");
  await expectCode(invite(registeredClub, member.id), "NOT_POSSIBLE", "no new link while off");
  await rosters.removeRosterMember(registeredClub, member.id, actor, now);
  assert(await prisma.clubParentInvitation.count({ where: { rosterMemberId: member.id } }) === 0, "invitations are erased with the child");
  assert(await prisma.clubParentSubmission.count({ where: { rosterMemberId: member.id } }) === 0, "and their sign-ups");
  console.log("ok  invitations: one child and use, old links refused, nothing private, no duplicate, erased");
  await verifyRetentionAndAnonymization(sealBirthDate);
}

type HeldHelpers = {
  roster: (key: string, firstName: string, organizationId: string, birthDate: string) => Promise<{ id: string; personId: string | null }>;
  signup: (key: string, row: { child: string; club?: string; birthDate?: string; status?: "PENDING" | "APPROVED" | "DECLINED"; deciding?: Date; memberId?: string }) => Promise<void>;
  present: (...keys: string[]) => Promise<boolean>;
  gone: (...keys: string[]) => Promise<boolean>;
  holdOn: (personId: string) => Promise<{ id: string }>;
};

/**
 * The deletions on a real database: the 90-day clean-up of parent sign-ups and what anonymizing a person removes,
 * with and without legal holds. Long-ended events, so the clean-up's cut-off leaves every other row alone.
 */
async function verifyRetentionAndAnonymization(sealBirthDate: (value: string) => string) {
  const { deleteExpiredParentSignups } = await import("../modules/parent-signups/retention");
  const { anonymizePerson } = await import("../modules/people/anonymization");
  const { previewPersonRecords } = await import("../modules/people/anonymization-records");

  for (const id of [oldEventId, oldHeldEventId]) {
    await prisma.event.create({
      data: {
        id, slug: id.replaceAll("_", "-"), name: "Old parent sign-up check", startsAt: new Date("2019-06-01T15:00:00Z"), endsAt: new Date("2019-06-02T22:00:00Z"),
        timezone: "America/Chicago", billingMode: "DEFERRED_ORGANIZATION_INVOICE", audience: "CLUB",
      },
    });
    for (const organizationId of [draftClub, registeredClub]) {
      await prisma.clubParentIntake.create({ data: { id: `${id}_${organizationId}`, eventId: id, organizationId } });
    }
  }

  async function roster(key: string, firstName: string, organizationId: string, birthDate: string) {
    const personId = `${P}_p_${key}`;
    await prisma.person.upsert({ where: { id: personId }, update: {}, create: { id: personId, firstName, lastName: "Psuold" } });
    return prisma.clubRosterMember.create({
      data: { organizationId, clubYear: "2018-19", personId, attendeeType: "YOUTH", role: "Pathfinder", sealedBirthDate: sealBirthDate(birthDate), source: "DIRECTOR" },
    });
  }
  type Row = { child: string; club?: string; event?: string; birthDate?: string; status?: "PENDING" | "APPROVED" | "DECLINED"; approved?: boolean; override?: boolean; deciding?: Date; memberId?: string };
  async function signup(key: string, row: Row) {
    const organizationId = row.club ?? registeredClub;
    const event = row.event ?? oldEventId;
    await prisma.clubParentSubmission.create({
      data: {
        id: `${P}_s_${key}`, intakeId: `${event}_${organizationId}`, eventId: event, organizationId, childFirstName: row.child, childLastName: "Psuold",
        sealedBirthDate: sealBirthDate(row.birthDate ?? "2012-01-01"), parentName: "Psu Parent", parentEmail: `${P}-old-parent@example.test`, parentPhone: "(515) 555-0100",
        status: row.status ?? "DECLINED", firstApprovedAt: row.approved ? new Date("2019-05-01T00:00:00Z") : null,
        staffOverrideReason: row.override ? "Synthetic override reason" : "", decidingAt: row.deciding ?? null, rosterMemberId: row.memberId ?? null,
      },
    });
  }
  const remaining = async () => (await prisma.clubParentSubmission.findMany({ where: { id: { startsWith: `${P}_s_` } }, select: { id: true }, orderBy: { id: "asc" } })).map((row) => row.id.slice(`${P}_s_`.length));
  const gone = async (...keys: string[]) => (await remaining()).every((key) => !keys.includes(key));
  const present = async (...keys: string[]) => { const all = await remaining(); return keys.every((key) => all.includes(key)); };

  // A held person with a roster entry, and one with no roster entry at all.
  const heldMember = await roster("held", "Holly", registeredClub, "2012-02-02");
  await prisma.person.create({ data: { id: `${P}_p_norow`, firstName: "Norah", lastName: "Psuold" } });
  const holdOn = (personId: string) => prisma.healthSnapshotHold.create({ data: { scope: "PERSON", personId, reason: "Synthetic hold for verification", placedByUserId: staffUserId } });
  const personHold = await holdOn(heldMember.personId!);
  await holdOn(`${P}_p_norow`);
  await prisma.healthSnapshotHold.create({ data: { scope: "EVENT", eventId: oldHeldEventId, reason: "Synthetic hold for verification", placedByUserId: staffUserId } });

  await signup("approved", { child: "Ada", status: "APPROVED", approved: true });
  await signup("declined_change", { child: "Ben", status: "DECLINED", approved: true });
  await signup("overridden", { child: "Cal", status: "DECLINED", approved: true, override: true });
  await signup("declined", { child: "Dee", status: "DECLINED" });
  await signup("pending_change", { child: "Eli", status: "PENDING", approved: true });
  await signup("unanswered", { child: "Fay", status: "PENDING" });
  await signup("deciding", { child: "Gus", birthDate: "2014-07-07", deciding: new Date("2019-12-01T11:59:00Z") });
  await signup("held_event", { child: "Hal", event: oldHeldEventId });
  await signup("held_linked", { child: "Holly", memberId: heldMember.id });
  await signup("held_strict", { child: "Holly", birthDate: "2012-02-02", status: "DECLINED" });
  await signup("held_nickname", { child: "Hollie", birthDate: "2012-02-02" });
  await signup("held_accent", { child: "Hólly", club: draftClub, birthDate: "2013-04-04" });
  await signup("held_other_club", { child: "Holly", club: draftClub, birthDate: "2013-03-03" });
  await signup("held_sibling", { child: "Hugo" });
  await signup("norow", { child: "Norah" });

  const firstRun = new Date("2019-12-01T12:00:00Z");
  await deleteExpiredParentSignups(firstRun);
  assert(await present("approved", "declined_change", "pending_change"), "an approved child keeps their sign-up, also with a later change declined or waiting");
  assert(await gone("overridden", "declined"), "declined and overridden sign-ups are deleted");
  assert(await present("unanswered"), "a sign-up nobody has answered is left");
  assert(await present("deciding"), "a sign-up with a decision in progress is left");
  assert(await present("held_event"), "a held event keeps its sign-ups");
  assert(await present("held_linked", "held_strict", "held_other_club", "held_nickname", "held_accent", "norow"), "a hold on a person keeps what is or could be theirs");
  assert(await gone("held_sibling"), "a sibling's sign-up is not theirs");
  console.log("ok  retention: approved and unanswered kept, declined deleted, holds respected");

  // Anonymizing the held person keeps everything, and the clean-up still knows afterwards.
  const preview = await previewPersonRecords(prisma, heldMember.personId!);
  assert(preview.kept.parentSignups === 5 && preview.removed.parentSignups === 0, "the screen counts what the hold keeps");
  const heldResult = await anonymizePerson({ personId: heldMember.personId!, approvedByUserId: staffUserId, approvalReference: "Synthetic request 1" });
  assert(heldResult.records.kept.parentSignups === 5, "and the result says the same");
  await deleteExpiredParentSignups(new Date("2019-12-03T12:00:00Z"));
  assert(await present("held_linked", "held_strict", "held_other_club", "held_nickname", "held_accent"), "kept after the name is gone");
  assert(await gone("deciding"), "the earlier claim has lapsed, so a later run takes it");
  const afterwards = await previewPersonRecords(prisma, heldMember.personId!);
  assert(afterwards.kept.parentSignups === 5, "still listed as kept");
  assert((await deleteExpiredParentSignups(new Date("2019-12-04T12:00:00Z"))).deleted === 0, "a second run deletes nothing more");
  console.log("ok  retention: a held person's sign-ups stay after anonymizing");

  // Lifting the hold: a repeat removes what is certainly theirs; the less certain one follows the ordinary rules.
  await prisma.healthSnapshotHold.update({ where: { id: personHold.id }, data: { liftedAt: new Date() } });
  await anonymizePerson({ personId: heldMember.personId!, approvedByUserId: staffUserId, approvalReference: "Synthetic request 2" });
  assert(await gone("held_linked", "held_strict") && await present("held_other_club", "held_nickname", "held_accent"), "a repeat removes only the certain ones");
  await deleteExpiredParentSignups(new Date("2019-12-05T12:00:00Z"));
  assert(await gone("held_other_club") && await present("norow", "approved", "held_event"), "then the retention period applies");

  // Anonymizing someone with no hold: only what is certainly theirs goes.
  const member = await roster("plain", "Ivy", registeredClub, "2011-04-05");
  await prisma.clubRosterGuardian.create({ data: { rosterMemberId: member.id, position: 1, name: "Psu Guardian" } });
  await prisma.healthRecord.create({ data: { organizationId: registeredClub, rosterMemberId: member.id } });
  await prisma.healthRecordLink.create({ data: { organizationId: registeredClub, rosterMemberId: member.id, clubYear: "2018-19", recipientEmail: `${P}-old-parent@example.test`, expiresAt: new Date("2030-01-01T00:00:00Z") } });
  await signup("plain_linked", { child: "Ivy", memberId: member.id, status: "APPROVED", approved: true });
  await signup("plain_strict", { child: "Ivy", birthDate: "2011-04-05" });
  await signup("plain_other_date", { child: "Ivy", birthDate: "2010-04-05" });
  await signup("plain_other_club", { child: "Ivy", club: draftClub, birthDate: "2011-04-05" });
  await signup("plain_sibling", { child: "Ines", birthDate: "2011-04-05" });
  const result = await anonymizePerson({ personId: member.personId!, approvedByUserId: staffUserId, approvalReference: "Synthetic request 3" });
  assert(result.records.removed.parentSignups === 2 && result.records.removed.contacts === 1 && result.records.removed.healthRecords === 1 && result.records.healthLinks === 1, "the counts match what goes");
  assert(await gone("plain_linked", "plain_strict"), "their sign-ups are removed");
  assert(await present("plain_other_date", "plain_other_club", "plain_sibling"), "another birth date, another club and a sibling are kept");
  assert(await prisma.clubRosterGuardian.count({ where: { rosterMemberId: member.id } }) === 0 && await prisma.healthRecord.count({ where: { rosterMemberId: member.id } }) === 0, "contacts and the health record are removed");
  assert(await prisma.healthRecordLink.count({ where: { rosterMemberId: member.id, status: "OPEN" } }) === 0, "the open link is off");
  const again = await anonymizePerson({ personId: member.personId!, approvedByUserId: staffUserId, approvalReference: "Synthetic request 4" });
  assert(again.records.removed.parentSignups === 0 && await prisma.auditLog.count({ where: { action: "PERSON_ANONYMIZATION_RECORDS_REMOVED", entityId: member.personId! } }) === 1, "a repeat finds nothing and logs nothing more");
  console.log("ok  anonymizing: certain records removed, the rest kept, holds respected");
  await verifyHeldAcrossRecords({ roster, signup, present, gone, holdOn });
}

/** Holds that reach across records: a second record of the same child, merged records, two people of one name. */
async function verifyHeldAcrossRecords({ roster, signup, present, gone, holdOn }: HeldHelpers) {
  const { deleteExpiredParentSignups } = await import("../modules/parent-signups/retention");
  const { anonymizePerson } = await import("../modules/people/anonymization");
  const rosters = await import("../modules/club-rosters/repository");
  const director = { userId: staffUserId };
  const clubYearNow = new Date("2019-03-01T12:00:00Z");
  const anonymize = (personId: string, reference: string) => anonymizePerson({ personId, approvedByUserId: staffUserId, approvalReference: reference });
  const lift = (id: string) => prisma.healthSnapshotHold.update({ where: { id }, data: { liftedAt: new Date() } });
  const active = async (id: string) => (await prisma.clubRosterMember.findUniqueOrThrow({ where: { id } })).status === "ACTIVE";
  const refusedRemoval = async (organizationId: string, id: string, message: string) => {
    await expectCode(rosters.removeRosterMember(organizationId, id, director, clubYearNow), "MEMBER_CANNOT_BE_REMOVED", message);
    assert(await active(id), message);
  };

  // A second record of a held child: its sign-up and roster entry are kept.
  const held = await roster("jude_held", "Jude", draftClub, "2011-01-01");
  const second = await roster("jude_second", "Jude", registeredClub, "2011-01-01");
  const judeHold = await holdOn(held.personId!);
  await signup("jude_second", { child: "Jude", birthDate: "2011-01-01", status: "DECLINED", memberId: second.id });
  await signup("jude_unlinked", { child: "Jude", birthDate: "2011-01-01", status: "DECLINED" });
  const result = await anonymize(second.personId!, "Synthetic request 5");
  assert(result.records.removed.parentSignups === 0 && await present("jude_second", "jude_unlinked"), "kept for the held record");
  await refusedRemoval(registeredClub, second.id, "removing the second entry is refused while its sign-up is kept");
  assert(await present("jude_second", "jude_unlinked"), "and nothing is deleted");
  await expectCode(rosters.updateRosterMember(registeredClub, second.id, { firstName: "Jude", lastName: "Psuold" }, director, clubYearNow), "PERSON_ANONYMIZED", "no name goes back onto an anonymized record");

  // The held entry itself, before and after anonymizing: the person and the hold stay.
  await refusedRemoval(draftClub, held.id, "a held entry is not removed");
  await anonymize(held.personId!, "Synthetic request 6");
  await refusedRemoval(draftClub, held.id, "nor once anonymized");
  assert(await prisma.person.count({ where: { id: held.personId! } }) === 1 && await prisma.healthSnapshotHold.count({ where: { id: judeHold.id, liftedAt: null } }) === 1, "the person and the hold are still there");
  console.log("ok  holds: a second record and a held roster entry are kept");

  // A hold on a record merged into another covers the survivor's records.
  const survivor = await roster("kit", "Kit", registeredClub, "2010-02-02");
  const mergedAway = await prisma.person.create({ data: { id: `${P}_p_mira`, firstName: "Mira", lastName: "Psuold" } });
  await prisma.personMerge.create({ data: { primaryPersonId: survivor.personId!, secondaryPersonId: mergedAway.id, actorUserId: staffUserId, reason: "Synthetic merge", evidence: {}, priorState: {} } });
  await holdOn(mergedAway.id);
  await prisma.healthRecord.create({ data: { organizationId: registeredClub, rosterMemberId: survivor.id } });
  await signup("kit", { child: "Kit", status: "DECLINED", memberId: survivor.id });
  await deleteExpiredParentSignups(new Date("2019-12-06T12:00:00Z"));
  assert(await present("kit"), "the clean-up keeps the survivor's sign-up");
  const merged = await anonymize(survivor.personId!, "Synthetic request 7");
  assert(merged.records.kept.healthRecords === 1 && merged.records.kept.parentSignups === 1 && await present("kit"), "anonymizing keeps the survivor's records");
  await refusedRemoval(registeredClub, survivor.id, "and so does roster removal");
  assert(await prisma.healthRecord.count({ where: { rosterMemberId: survivor.id } }) === 1, "the health record is untouched");
  console.log("ok  holds: merged records are covered");

  // Two held people of one name: the sign-up stays while either hold stands.
  const first = await roster("lee_one", "Lee", registeredClub, "2009-03-03");
  const other = await roster("lee_two", "Lee", draftClub, "2009-04-04");
  const firstHold = await holdOn(first.personId!);
  const otherHold = await holdOn(other.personId!);
  await signup("lee", { child: "Lee", birthDate: "2001-01-01", status: "DECLINED" });
  await anonymize(first.personId!, "Synthetic request 8");
  await anonymize(other.personId!, "Synthetic request 9");
  await lift(otherHold.id);
  await deleteExpiredParentSignups(new Date("2019-12-07T12:00:00Z"));
  assert(await present("lee"), "the first hold still keeps it");
  await lift(firstHold.id);
  await deleteExpiredParentSignups(new Date("2019-12-08T12:00:00Z"));
  assert(await gone("lee"), "and it goes once no hold covers it");
  console.log("ok  holds: every held person a sign-up could be about is recorded");

  const busy = await roster("max", "Max", registeredClub, "2008-08-08");
  await signup("max", { child: "Max", memberId: busy.id, deciding: new Date() });
  await expectCode(anonymize(busy.personId!, "Synthetic request 10"), "SIGNUP_BEING_DECIDED", "anonymizing waits for a decision in progress");
  assert(await present("max") && (await prisma.person.findUniqueOrThrow({ where: { id: busy.personId! } })).anonymizedAt === null, "and changes nothing");
  console.log("ok  anonymizing: waits for a decision in progress");

  // Deleting a club that has a held person on its roster, or a sign-up that could be about one, is refused.
  const { deleteOrganization, getOrganizationDeletionCheck } = await import("../modules/organizations/repository");
  const blocker = "Records in this club are under a retention hold. Deactivate the club instead.";
  for (const id of [rosterClub, signupClub]) {
    await prisma.organization.create({ data: { id, name: id, normalizedName: id, type: "CLUB", clubKind: "PATHFINDER" } });
    await prisma.clubParentIntake.create({ data: { id: `${oldEventId}_${id}`, eventId: oldEventId, organizationId: id } });
  }
  const ollie = await roster("ollie", "Ollie", rosterClub, "2007-07-07");
  const ollieHold = await holdOn(ollie.personId!);
  await signup("ollie_elsewhere", { child: "Ollie", club: signupClub, birthDate: "2006-06-06" });
  for (const id of [rosterClub, signupClub]) {
    assert((await getOrganizationDeletionCheck(id)).blockers.includes(blocker), "the check names the hold");
    await expectCode(deleteOrganization(id, id, staffUserId), "ORGANIZATION_DELETE_BLOCKED", "the club is not deleted");
  }
  assert(await active(ollie.id) && await present("ollie_elsewhere"), "and nothing is removed");
  await lift(ollieHold.id);
  for (const id of [rosterClub, signupClub]) await deleteOrganization(id, id, staffUserId);
  assert(await prisma.organization.count({ where: { id: { in: [rosterClub, signupClub] } } }) === 0, "with no hold the clubs can be deleted");
  console.log("ok  club deletion: blocked while records are held");
}

main()
  .then(cleanup)
  .catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
