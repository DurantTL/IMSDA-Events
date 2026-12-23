/**
 * Proves club forms (#610) against a real PostgreSQL database, where the unit
 * tests' fake database can't:
 *
 * - templates are created disabled, invisible to clubs until a system
 *   administrator turns one on, and switching it off hides it again;
 * - sensitive answers are encrypted at rest: the row holds only a sealed value,
 *   the plaintext appears in no column, audit row or outbox row, it round-trips
 *   for the club's director, a value copied to another row cannot be opened,
 *   and the database CHECK constraints hold;
 * - role visibility on real rows: the club's director (drafts included), another
 *   club's director (nothing), an Area Coordinator ("Restricted", submitted
 *   forms only), an Event Admin (health and conduct answers, birth dates
 *   Restricted) and a system administrator (everything), and forms switched
 *   off (past submissions stay readable);
 * - a template version that makes a field newly sensitive re-seals existing
 *   submissions, and the club deletion check counts club forms;
 * - the re-seal and a concurrent save cannot leave plaintext behind: a save
 *   holding the template's share lock makes the re-seal wait and then seal
 *   the save's row, and a save started during a re-seal waits for it and
 *   reads the new keys;
 * - every view of a submission with sensitive answers writes one audit row that
 *   carries no answer text;
 * - a private link: the emailed token is minted at delivery and stored only as a
 *   hash, single use holds when many submits race (exactly one submission),
 *   expiry, withdrawal, a link that lost its email delivery, a submit racing a
 *   withdrawal, another club's link, and the real rate limits;
 * - the staff CSV has no sensitive column and no sensitive text;
 * - the emergency contact and physician/clinic answers of the slip and the
 *   passenger list are plain (owner decision, 2026-11-07): the sync applies the
 *   new versions, `unsealEmergencyAnswers` (dry run, then execute, then again)
 *   moves existing answers out of the sealed value and keeps everything else
 *   sealed, and Area Coordinators, staff and the CSV read them;
 * - outing permission slips (#1672): off until a system administrator turns the slip
 *   on, refused birth-date and medical questions, a director's send to the chosen
 *   family's own link (the migration's table and column on a real database), the
 *   parent's read-only details and server-set answers, the club's questions in the
 *   view an Area Coordinator opens, who has signed, and closing withdrawing links.
 *
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:club-forms
 */
import { createHash, randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { Prisma, PrismaClient } from "@prisma/client";

loadEnvConfig(process.cwd());
// Outbox rows are only written, never delivered, here: placeholders turn the
// queueing path on. The encryption key is synthetic when none is configured.
process.env.RESEND_API_KEY ||= "verify-script-placeholder-never-sent";
process.env.ACCOUNT_EMAIL_SENDER_ADDRESS ||= "events@clubforms.example.test";
process.env.SECRET_ENCRYPTION_KEY ||= "verify-club-forms-synthetic-key-not-a-secret";
process.env.APP_BASE_URL ||= "https://events.clubforms.example.test";

const prisma = new PrismaClient();
const P = "cf610";
const clubs = { a: `${P}_club_a`, b: `${P}_club_b` };
const clubIds = Object.values(clubs);
const users = { admin: `${P}_admin`, eventAdmin: `${P}_event_admin`, sysAdmin: `${P}_sys_admin` };
const accounts = { a: `${P}_acct_a`, b: `${P}_acct_b`, area: `${P}_acct_area` };
const SLIP = "off_premises_permission_slip";
const STAFF_FORM = "pathfinder_staff_service_information";
const PASSENGERS = "transportation_passenger_list";
const LEGACY_SLIP_SENSITIVE = ["physician_name", "physician_phone", "clinic_name", "clinic_phone", "emergency_contact_phone"];
const templateKeys = [SLIP, STAFF_FORM, PASSENGERS, "pathfinder_membership_application"];
const BUILDER_PREFIX = "cf712_";
const TLT_APPLICATION = "club_tlt_application";
const CAN_COLLECTING = "can_collecting_report";
const applicationKeyPrefix = `${P}-app-`;
const emailDomain = "clubforms.example.test";
const SECRET_PHYSICIAN = "Dr. Verify Physician Only";
// The normalised form: phones are stored as (515) 555-0134 (#855), so the sealed round trip compares that.
const SECRET_PHONE = "(515) 555-0177";
const SECRET_HEALTH = "Verify health detail only";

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

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function cleanup() {
  const links = await prisma.clubFormLink.findMany({ where: { organizationId: { in: clubIds } }, select: { id: true, messageId: true } });
  const submissions = await prisma.clubFormSubmission.findMany({ where: { organizationId: { in: clubIds } }, select: { id: true } });
  const outingRows = await prisma.clubFormOuting.findMany({ where: { organizationId: { in: clubIds } }, select: { id: true } });
  const applications = await prisma.clubFormSubmission.findMany({ where: { idempotencyKey: { startsWith: applicationKeyPrefix } }, select: { id: true } });
  const templates = await prisma.clubFormTemplate.findMany({ where: { OR: [{ key: { in: [...templateKeys, TLT_APPLICATION, CAN_COLLECTING] } }, { key: { startsWith: BUILDER_PREFIX } }] }, select: { id: true } });
  await prisma.auditLog.deleteMany({
    where: {
      OR: [
        { entityId: { in: [...links, ...submissions, ...applications, ...outingRows].map((row) => row.id) } },
        { actorUserId: { in: Object.values(users) } },
        { entityId: { in: templates.map((row) => row.id) }, entityType: "ClubFormTemplate", actorUserId: { in: Object.values(users) } },
      ],
    },
  });
  await prisma.clubFormSubmission.deleteMany({ where: { OR: [{ organizationId: { in: clubIds } }, { idempotencyKey: { startsWith: applicationKeyPrefix } }] } });
  await prisma.clubFormOpenLinkYear.deleteMany({ where: { template: { key: TLT_APPLICATION } } });
  await prisma.clubFormLink.deleteMany({ where: { organizationId: { in: clubIds } } });
  await prisma.clubFormOuting.deleteMany({ where: { organizationId: { in: clubIds } } });
  await prisma.messageOutbox.deleteMany({ where: { OR: [{ id: { in: links.flatMap((link) => (link.messageId ? [link.messageId] : [])) } }, { recipientEmail: { endsWith: `@${emailDomain}` } }] } });
  await prisma.rateLimitBucket.deleteMany({ where: { policy: { startsWith: "club-form." } } });
  // Templates made in the builder (#712) belong to this script: remove them with their versions.
  const builderTemplateIds = (await prisma.clubFormTemplate.findMany({ where: { key: { startsWith: BUILDER_PREFIX } }, select: { id: true } })).map((row) => row.id);
  await prisma.clubFormTemplateVersion.deleteMany({ where: { templateId: { in: builderTemplateIds } } });
  await prisma.clubFormTemplate.deleteMany({ where: { id: { in: builderTemplateIds } } });
  // Templates are shared rows: leave them, but switch every one back off.
  await prisma.clubFormTemplate.updateMany({ where: { key: { in: [...templateKeys, TLT_APPLICATION, CAN_COLLECTING] } }, data: { enabled: false, enabledAt: null, enabledByUserId: null, requirement: "NOT_REQUIRED", requiredRoles: [], requirementChangedAt: null, requirementChangedByUserId: null } });
  // The slip's stored keys follow the code's seed again (this script lists the old ones while it runs).
  const { clubFormTemplateSeeds: codeSeeds } = await import("../modules/club-forms/definitions");
  for (const seed of codeSeeds.filter((candidate) => [SLIP, PASSENGERS].includes(candidate.key))) {
    await prisma.clubFormTemplate.updateMany({ where: { key: seed.key }, data: { sensitiveFieldKeys: seed.sensitiveFieldKeys, customizedAt: null } });
  }
  // "Who fills it in" is the sync's again: back to the code's default, with no staff change recorded (#1229).
  const { clubFormTemplateSeeds } = await import("../modules/club-forms/definitions");
  for (const seed of clubFormTemplateSeeds.filter((candidate) => [TLT_APPLICATION, CAN_COLLECTING].includes(candidate.key))) {
    await prisma.clubFormTemplate.updateMany({ where: { key: seed.key }, data: { fillMode: seed.fillMode, fillModeChangedAt: null, fillModeChangedByUserId: null } });
  }
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { in: clubIds } } });
  await prisma.person.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: { in: Object.values(accounts) } } });
  await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
  await prisma.organization.deleteMany({ where: { OR: [{ id: { in: clubIds } }, { id: `${P}_church` }] } });
}

const slipAnswers = {
  child_name: "Riley Verify",
  street: "6 Example Road",
  city: "Exampleville",
  state: "IA",
  zip: "50001",
  phone: "515-555-0110",
  activity: "Canoe trip",
  activity_date: "2026-11-07",
  ride_with: "Pat Verify",
  parent_signature: "Pat Verify",
  parent_signature_date: "2026-10-30",
  relationship: "Parent",
  physician_name: SECRET_PHYSICIAN,
  emergency_contact_phone: SECRET_PHONE,
};

async function main() {
  const reqAuditSince = new Date();
  const templates = await import("../modules/club-forms/templates");
  const submissions = await import("../modules/club-forms/submissions");
  const links = await import("../modules/club-forms/links");
  const linkEmail = await import("../modules/club-forms/link-email");
  const sealed = await import("../modules/club-forms/sealed-answers");
  const csv = await import("../modules/club-forms/csv");
  const rateLimits = await import("../modules/rate-limit/service");
  const deliveryQueue = await import("../modules/communications/email-delivery");
  const webhooks = await import("../modules/communications/resend-webhook-repository");
  const reseal = await import("../modules/club-forms/reseal");
  const orgRepository = await import("../modules/organizations/repository");
  type Viewer = import("../modules/club-forms/domain").ClubFormsViewer;

  const directorA: Viewer = { kind: "CLUB_LEADER", organizationId: clubs.a, actor: { kind: "ATTENDEE", accountId: accounts.a } };
  const directorB: Viewer = { kind: "CLUB_LEADER", organizationId: clubs.b, actor: { kind: "ATTENDEE", accountId: accounts.b } };
  const area: Viewer = { kind: "AREA_COORDINATOR", actor: { kind: "ATTENDEE", accountId: accounts.area } };
  // Conference staff is only an Event Admin of a current event, or a system administrator.
  const eventAdmin: Viewer = { kind: "STAFF", userId: users.eventAdmin, systemAdmin: false, clubsAdministrator: false, sensitiveAnswers: true };
  const sysAdmin: Viewer = { kind: "STAFF", userId: users.sysAdmin, systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };

  await cleanup();
  await prisma.organization.createMany({
    data: [
      { id: clubs.a, type: "CLUB", name: "Verify Forms Club A", normalizedName: "verify forms club a" },
      { id: clubs.b, type: "CLUB", name: "Verify Forms Club B", normalizedName: "verify forms club b" },
      { id: `${P}_church`, type: "CHURCH", name: "Verify Forms Church", normalizedName: "verify forms church" },
    ],
  });
  for (const [key, id] of Object.entries(users)) {
    await prisma.user.create({ data: { id, email: `${key}@${emailDomain}`, displayName: `Verify ${key}`, globalRole: key === "admin" || key === "sysAdmin" ? "SYSTEM_ADMIN" : null } });
  }
  for (const [key, id] of Object.entries(accounts)) {
    await prisma.attendeeAccount.create({ data: { id, email: `account-${key}@${emailDomain}`, displayName: `Verify ${key}`, status: "ACTIVE" } });
  }
  const now = new Date();
  const clubYear = (await import("../modules/club-rosters/domain")).clubYearFor(now);
  await prisma.person.createMany({ data: [
    { id: `${P}_riley`, firstName: "Riley", lastName: "Verify" },
    { id: `${P}_other`, firstName: "Other", lastName: "Verify" },
  ] });
  const rileyRow = await prisma.clubRosterMember.create({
    data: { organizationId: clubs.a, clubYear, personId: `${P}_riley`, attendeeType: "YOUTH", role: "Pathfinder", source: "DIRECTOR" },
  });
  const otherClubRow = await prisma.clubRosterMember.create({
    data: { organizationId: clubs.b, clubYear, personId: `${P}_other`, attendeeType: "YOUTH", role: "Pathfinder", source: "DIRECTOR" },
  });

  // 1. Enablement --------------------------------------------------------
  await templates.syncClubFormTemplates();
  const seeded = await prisma.clubFormTemplate.findMany({ where: { key: { in: templateKeys } } });
  assert(seeded.length === 4, "all four templates are seeded");
  assert(seeded.every((row) => row.enabled === false), "every seeded template starts disabled");
  assert((await templates.listEnabledClubFormTemplates("PATHFINDER")).filter((row) => templateKeys.includes(row.key)).length === 0, "a club sees no disabled form");
  await expectCode(
    submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: true }),
    "TEMPLATE_NOT_FOUND",
    "a disabled form can't be filled in",
  );
  await expectCode(
    links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `parent@${emailDomain}` }),
    "TEMPLATE_NOT_FOUND",
    "a disabled form can't be sent by link",
  );
  await expectCode(
    links.createClubFormLink(area, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `coordinator@${emailDomain}` }),
    "TEMPLATE_NOT_FOUND",
    "a disabled form can't be sent by an Area Coordinator either",
  );
  // The Adventurer applications start off and, once on, are for Adventurer clubs only.
  for (const adventurerKey of ["adventurer_membership_application", "adventurer_membership_application_es"]) {
    assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: adventurerKey } })).enabled === false, `${adventurerKey} starts disabled`);
    await templates.setClubFormTemplateEnabled(adventurerKey, true, users.admin);
    assert(!(await templates.listEnabledClubFormTemplates("PATHFINDER")).some((row) => row.key === adventurerKey), `a Pathfinder club never sees ${adventurerKey}`);
    assert((await templates.listEnabledClubFormTemplates("ADVENTURER")).some((row) => row.key === adventurerKey), `an Adventurer club sees ${adventurerKey} once it is on`);
    await templates.setClubFormTemplateEnabled(adventurerKey, false, users.admin);
  }
  for (const key of templateKeys) await templates.setClubFormTemplateEnabled(key, true, users.admin);
  assert((await templates.listEnabledClubFormTemplates("PATHFINDER")).filter((row) => templateKeys.includes(row.key)).length === 4, "an enabled form shows to clubs");
  // The seeded slip's physician and emergency answers are plain (owner decision, 2026-11-07). The sealing, audit and
  // restriction rules below are the same for any sensitive key, so until section 12 the stored slip row lists the old
  // keys, as a copy edited in the app that still seals them would. Section 12 runs the real decision end to end.
  await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { sensitiveFieldKeys: LEGACY_SLIP_SENSITIVE } });
  const slipRow = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
  assert(slipRow.enabledByUserId === users.admin && slipRow.enabledAt, "who turned it on and when is recorded");
  assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_TEMPLATE_ENABLED", entityId: slipRow.id, actorUserId: users.admin } }) === 1, "turning a form on is audited once");

  // 2. Encryption at rest --------------------------------------------------
  const draft = await submissions.saveClubFormSubmission(directorA, {
    organizationId: clubs.a, templateKey: SLIP, rosterMemberId: rileyRow.id, answers: slipAnswers, submit: false,
  });
  assert(draft.status === "DRAFT", "a draft saves");
  const submitted = await submissions.saveClubFormSubmission(directorA, {
    organizationId: clubs.a, templateKey: SLIP, rosterMemberId: rileyRow.id, answers: slipAnswers, submit: true,
  });
  assert(submitted.status === "SUBMITTED", "a submission saves");

  const stored = await prisma.$queryRaw<Array<{ text: string; sealed: string | null; flag: boolean }>>`
    SELECT s::text AS text, s."sealedSensitiveAnswers" AS sealed, s."hasSensitiveAnswers" AS flag
    FROM "ClubFormSubmission" s WHERE s.id = ${submitted.id}`;
  assert(stored.length === 1 && stored[0].flag && stored[0].sealed?.startsWith("v1."), "the row carries a sealed value");
  for (const secret of [SECRET_PHYSICIAN, SECRET_PHONE]) {
    assert(!stored[0].text.includes(secret), "no sensitive plaintext in any column of the row");
  }
  assert(stored[0].text.includes("Canoe trip"), "non-sensitive answers are stored plainly");
  assert(
    JSON.stringify(sealed.openSensitiveAnswers(submitted.id, stored[0].sealed!)) === JSON.stringify({ physician_name: SECRET_PHYSICIAN, emergency_contact_phone: SECRET_PHONE }),
    "the sealed value round-trips",
  );
  let moved = false;
  try { sealed.openSensitiveAnswers("another-submission", stored[0].sealed!); moved = true; } catch { /* expected */ }
  assert(!moved, "a sealed value can't be opened as another submission");

  // The database itself refuses inconsistent rows.
  async function dbRefuses(sql: Promise<unknown>, message: string) {
    const failed = await sql.then(() => false, () => true);
    assert(failed, message);
  }
  await dbRefuses(prisma.$executeRaw`UPDATE "ClubFormSubmission" SET "hasSensitiveAnswers" = false WHERE id = ${submitted.id}`, "the sensitive flag must match the sealed value");
  await dbRefuses(prisma.$executeRaw`UPDATE "ClubFormSubmission" SET "submittedAt" = NULL WHERE id = ${submitted.id}`, "a submitted form must have its time");

  // Round trip through the audited read.
  const opened = await submissions.getSubmissionForViewer(directorA, submitted.id);
  assert(opened.answers.physician_name === SECRET_PHYSICIAN && opened.answers.emergency_contact_phone === SECRET_PHONE, "the club's director reads the sensitive answers");
  assert(opened.sensitiveRevealed && opened.restrictedKeys.length === 0, "nothing is restricted for the club's director");
  assert(opened.subjectName === "Riley Verify", "the roster member's name labels the form");

  // 3. Role visibility on real rows ------------------------------------------
  const leaderList = await submissions.listSubmissionsForViewer(directorA, {});
  assert(leaderList.length === 2, "the director sees the draft and the submitted form");
  assert((await submissions.listSubmissionsForViewer(directorA, { rosterMemberId: rileyRow.id })).length === 2, "forms list by member");
  assert((await submissions.listSubmissionsForViewer(directorB, {})).length === 0, "another club's director sees no forms");
  await expectCode(submissions.getSubmissionForViewer(directorB, submitted.id), "SUBMISSION_NOT_FOUND", "another club's director can't open the form");
  await expectCode(submissions.listSubmissionsForViewer(directorB, { organizationId: clubs.a }), "CLUB_NOT_FOUND", "another club's director can't list this club");
  await expectCode(
    submissions.saveClubFormSubmission(directorB, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: true }),
    "FORBIDDEN",
    "another club's director can't fill in for this club",
  );
  await expectCode(
    submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, rosterMemberId: otherClubRow.id, answers: slipAnswers, submit: true }),
    "MEMBER_NOT_FOUND",
    "another club's roster member can't be used",
  );
  for (const viewer of [area, eventAdmin, sysAdmin]) {
    await expectCode(
      submissions.saveClubFormSubmission(viewer, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: true }),
      "FORBIDDEN",
      "only the club's director writes",
    );
    // #1221: an Area Coordinator may send a link too (for any club); conference staff may not.
    if (viewer !== area) {
      await expectCode(
        links.createClubFormLink(viewer, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `x@${emailDomain}` }),
        "FORBIDDEN",
        "only the club's director or an Area Coordinator sends a link",
      );
    }
  }
  const areaSent = await links.createClubFormLink(area, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `coordinator@${emailDomain}` });
  const areaLinkRow = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: areaSent.linkId } });
  assert(areaLinkRow.organizationId === clubs.a && areaLinkRow.createdAs === "AREA_COORDINATOR" && areaLinkRow.createdByAccountId === accounts.area, "an Area Coordinator's link belongs to the club and records who sent it and as what");
  await links.revokeClubFormLink(directorA, clubs.a, areaSent.linkId);

  const areaList = await submissions.listSubmissionsForViewer(area, { organizationId: clubs.a });
  assert(areaList.length === 1 && areaList[0].status === "SUBMITTED", "an Area Coordinator sees submitted forms only");
  await expectCode(submissions.getSubmissionForViewer(area, draft.id), "SUBMISSION_NOT_FOUND", "an Area Coordinator can't open a draft");

  const auditBefore = await prisma.auditLog.count({ where: { action: "CLUB_FORM_SUBMISSION_VIEWED", entityId: submitted.id } });
  const areaView = await submissions.getSubmissionForViewer(area, submitted.id);
  assert(!areaView.sensitiveRevealed && areaView.restrictedKeys.length === slipRow.sensitiveFieldKeys.length, "an Area Coordinator gets Restricted for every sensitive field");
  assert(!("physician_name" in areaView.answers) && !JSON.stringify(areaView).includes(SECRET_PHYSICIAN) && !JSON.stringify(areaView).includes(SECRET_PHONE), "an Area Coordinator's view holds no sensitive text");
  const eventAdminView = await submissions.getSubmissionForViewer(eventAdmin, submitted.id);
  assert(eventAdminView.sensitiveRevealed && eventAdminView.answers.physician_name === SECRET_PHYSICIAN, "an Event Admin reads the physician and emergency answers");
  const sysAdminView = await submissions.getSubmissionForViewer(sysAdmin, submitted.id);
  assert(sysAdminView.answers.physician_name === SECRET_PHYSICIAN, "a system administrator reads the answers");

  // 4. Audit: one row per view, who and what, never the answers ------------
  const viewRows = await prisma.auditLog.findMany({ where: { action: "CLUB_FORM_SUBMISSION_VIEWED", entityId: submitted.id }, orderBy: { createdAt: "asc" } });
  assert(viewRows.length === auditBefore + 3, "each view of a form with sensitive answers wrote one audit row");
  const newRows = viewRows.slice(auditBefore);
  assert(newRows.map((row) => (row.metadata as { viewerKind: string }).viewerKind).join() === "AREA_COORDINATOR,STAFF,STAFF", "audit rows say who viewed");
  assert(newRows.map((row) => (row.metadata as { sensitiveRevealed: boolean }).sensitiveRevealed).join() === "false,true,true", "audit rows say whether answers were revealed");
  assert(newRows[1].actorUserId === users.eventAdmin && newRows[2].actorUserId === users.sysAdmin, "staff views are attributed to the staff user");
  assert((newRows[0].metadata as { actorAttendeeAccountId?: string }).actorAttendeeAccountId === accounts.area, "an attendee's view is attributed to their account");
  const everyClubFormAudit = await prisma.$queryRaw<Array<{ text: string }>>`
    SELECT a::text AS text FROM "AuditLog" a
    WHERE a."entityType" IN ('ClubFormSubmission', 'ClubFormLink', 'ClubFormTemplate')
      AND (a."actorUserId" IN (${users.admin}, ${users.eventAdmin}, ${users.sysAdmin}) OR a."entityId" = ${submitted.id} OR a."entityId" = ${draft.id})`;
  for (const secret of [SECRET_PHYSICIAN, SECRET_PHONE, SECRET_HEALTH, "Riley"]) {
    assert(everyClubFormAudit.every((row) => !row.text.includes(secret)), "no answer text in any audit row");
  }
  // A form with no sensitive answers is not audited on view.
  const plainOnly = await submissions.saveClubFormSubmission(directorA, {
    organizationId: clubs.a, templateKey: PASSENGERS, answers: { contact_name: "Dana Verify", contact_cell: "515-555-0120", driver_name: "Drew Verify", driver_cell: "515-555-0121", passenger_1_name: "Riley Verify" }, submit: true,
  });
  await submissions.getSubmissionForViewer(directorA, plainOnly.id);
  assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_SUBMISSION_VIEWED", entityId: plainOnly.id } }) === 0, "a form with no sensitive answers is not audited on view");

  // Birth dates follow ADR 0005 Addendum A: the club's leaders and system administrators only.
  const BIRTH = "1985-06-15";
  const birthForm = await submissions.saveClubFormSubmission(directorA, {
    organizationId: clubs.a, templateKey: STAFF_FORM, answers: {
      full_name: "Birth Verify", birth_date: BIRTH, gender: "Male", child_1_name: "Kid Verify", child_1_birth_date: "2018-02-03", street: "2 Example Road", city: "Exampleville",
      state: "MO", zip: "64000", email: `birth@${emailDomain}`, church: "Verify Forms Church", club: "Verify Forms Club A",
      health_limitation: "Yes", health_limitation_how: SECRET_HEALTH, conduct_accused: "No",
      reference_1_name: "A", reference_1_address: "B", reference_1_phone: "515-555-0140", reference_2_name: "A", reference_2_address: "B", reference_2_phone: "515-555-0140",
      reference_3_name: "A", reference_3_address: "B", reference_3_phone: "515-555-0140",
      signature: "Birth Verify", signature_date: "2026-10-02", signature_acknowledgment: true,
    }, submit: true,
  });
  const staffTemplate = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: STAFF_FORM } });
  assert(staffTemplate.birthDateFieldKeys.length === 6, "the staff template marks its six birth-date fields");
  const birthFor = async (viewer: Viewer) => submissions.getSubmissionForViewer(viewer, birthForm.id);
  for (const viewer of [directorA, sysAdmin]) {
    const view = await birthFor(viewer);
    assert(view.answers.birth_date === BIRTH && view.answers.child_1_birth_date === "2018-02-03" && view.answers.health_limitation === "Yes", "the club's director and a system administrator read birth dates");
  }
  const eventAdminBirth = await birthFor(eventAdmin);
  assert(eventAdminBirth.answers.health_limitation_how === SECRET_HEALTH, "an Event Admin reads the health answers");
  assert(!("birth_date" in eventAdminBirth.answers) && !JSON.stringify(eventAdminBirth).includes(BIRTH) && !JSON.stringify(eventAdminBirth).includes("2018-02-03"), "an Event Admin never receives a birth date");
  assert(staffTemplate.birthDateFieldKeys.every((key) => eventAdminBirth.restrictedKeys.includes(key)), "an Event Admin sees every birth date as Restricted");
  const areaBirth = await birthFor(area);
  assert(!JSON.stringify(areaBirth).includes(BIRTH) && !JSON.stringify(areaBirth).includes(SECRET_HEALTH), "an Area Coordinator receives no birth date and no health answer");
  assert(staffTemplate.sensitiveFieldKeys.every((key) => areaBirth.restrictedKeys.includes(key)), "an Area Coordinator sees every sensitive field as Restricted");
  const birthRow = await prisma.$queryRaw<Array<{ text: string }>>`SELECT s::text AS text FROM "ClubFormSubmission" s WHERE s.id = ${birthForm.id}`;
  assert(!birthRow[0].text.includes(BIRTH) && !birthRow[0].text.includes("2018-02-03"), "birth dates are sealed at rest");

  // The URL's club is checked before a view is audited.
  const viewedBefore = await prisma.auditLog.count({ where: { action: "CLUB_FORM_SUBMISSION_VIEWED", entityId: birthForm.id } });
  await expectCode(submissions.getSubmissionForViewer(area, birthForm.id, "VIEW", clubs.b), "SUBMISSION_NOT_FOUND", "a form is not opened through another club's path");
  assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_SUBMISSION_VIEWED", entityId: birthForm.id } }) === viewedBefore, "a wrong-club view writes no audit row");

  // A form that is switched off blocks new fills and links only: past submissions stay readable.
  await templates.setClubFormTemplateEnabled(SLIP, false, users.admin);
  for (const viewer of [directorA, area, eventAdmin, sysAdmin]) {
    const view = await submissions.getSubmissionForViewer(viewer, submitted.id);
    assert(view.id === submitted.id && view.template.enabled === false, "a switched-off form's past submission stays readable");
  }
  assert((await submissions.listSubmissionsForViewer(directorA, {})).some((row) => row.templateKey === SLIP), "a club still lists a switched-off form's submissions");
  assert((await submissions.listSubmissionsForViewer(area, { organizationId: clubs.a })).some((row) => row.templateKey === SLIP), "an Area Coordinator still lists them");
  await expectCode(
    submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: true }),
    "TEMPLATE_NOT_FOUND",
    "a switched-off form takes no new fills",
  );
  await expectCode(
    submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, submissionId: draft.id, answers: slipAnswers, submit: true }),
    "TEMPLATE_NOT_FOUND",
    "a switched-off form's draft can't be finished",
  );
  await expectCode(
    links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `off@${emailDomain}` }),
    "TEMPLATE_NOT_FOUND",
    "a switched-off form sends no new links",
  );
  await templates.setClubFormTemplateEnabled(SLIP, true, users.admin);

  // 5. Private links ---------------------------------------------------------
  const queued = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `Parent@${emailDomain}`, rosterMemberId: rileyRow.id });
  const linkRow = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: queued.linkId } });
  assert(linkRow.status === "OPEN" && linkRow.tokenHash === null && linkRow.messageId === queued.messageId, "a new link has no token yet");
  assert(linkRow.organizationId === clubs.a && linkRow.recipientEmail === `parent@${emailDomain}`, "the link is tied to the club and the typed address");
  const days = (linkRow.expiresAt.getTime() - linkRow.createdAt.getTime()) / 86_400_000;
  assert(days > 13.9 && days < 14.1, "a link lasts 14 days by default");
  const outbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: queued.messageId } });
  assert(outbox.templateKey === "CLUB_FORM_LINK" && outbox.status === "PENDING" && outbox.recipientEmail === `parent@${emailDomain}`, "one transactional email is queued for the typed address");
  assert(outbox.bodyTextSnapshot.includes(linkEmail.CLUB_FORM_LINK_SENTINEL), "the queued body holds a sentinel");

  // Delivery mints the token; only its hash is stored, and it is in no row.
  const prepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: queued.messageId, bodyText: outbox.bodyTextSnapshot, now });
  const token = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(prepared.bodyText)?.[1];
  assert(token && token.length >= 40, "delivery mints a long token into the emailed link");
  const afterDelivery = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: queued.linkId } });
  assert(afterDelivery.tokenHash === sha256(token), "only the SHA-256 of the token is stored");
  const tokenLeaks = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT (SELECT count(*) FROM "ClubFormLink" l WHERE l::text LIKE ${`%${token}%`})
         + (SELECT count(*) FROM "MessageOutbox" m WHERE m::text LIKE ${`%${token}%`})
         + (SELECT count(*) FROM "AuditLog" a WHERE a::text LIKE ${`%${token}%`}) AS n`;
  assert(Number(tokenLeaks[0].n) === 0, "the token is in no link, outbox or audit row");

  const publicView = await links.resolveClubFormLinkForFill(token);
  assert(publicView.clubName === "Verify Forms Club A", "the link shows the club's name");
  const publicText = JSON.stringify(publicView);
  for (const leaked of ["Riley", rileyRow.id, clubs.a, queued.linkId, `parent@${emailDomain}`, accounts.a]) {
    assert(!publicText.includes(leaked), `the link page shows nothing else about the club (${leaked})`);
  }
  assert(await prisma.clubFormLink.count({ where: { id: queued.linkId, status: "OPEN" } }) === 1, "opening a link does not use it up");

  // Single use under a race.
  const racers = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => links.submitClubFormViaLink(token, { ...slipAnswers, child_name: `Racer ${index}` })));
  const winners = racers.filter((result) => result.status === "fulfilled");
  assert(winners.length === 1, `exactly one of eight racing submits wins (got ${winners.length})`);
  for (const result of racers) {
    if (result.status === "rejected") assert((result.reason as { code?: string }).code === "LINK_UNAVAILABLE", "every loser is told the link is unavailable");
  }
  assert(await prisma.clubFormSubmission.count({ where: { linkId: queued.linkId } }) === 1, "exactly one submission exists for the link");
  const spent = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: queued.linkId } });
  assert(spent.status === "USED" && spent.usedAt, "the link is spent");
  const viaLink = await prisma.clubFormSubmission.findFirstOrThrow({ where: { linkId: queued.linkId } });
  assert(viaLink.organizationId === clubs.a && viaLink.enteredVia === "LINK" && viaLink.status === "SUBMITTED", "a link submission lands in the link's club");
  assert(viaLink.rosterMemberId === rileyRow.id && viaLink.enteredByAccountId === null && viaLink.enteredByUserId === null, "the link's member is kept, and no one is credited");
  assert(viaLink.hasSensitiveAnswers && viaLink.sealedSensitiveAnswers?.startsWith("v1."), "a link submission seals sensitive answers");
  assert(!JSON.stringify(viaLink).includes(SECRET_PHYSICIAN), "no sensitive plaintext in the link submission row");
  await expectCode(links.submitClubFormViaLink(token, slipAnswers), "LINK_UNAVAILABLE", "a used link is dead for submitting");
  await expectCode(links.resolveClubFormLinkForFill(token), "LINK_UNAVAILABLE", "a used link is dead for opening");

  // Expiry.
  const past = new Date(now.getTime() - 30 * 86_400_000);
  const oldLink = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `late@${emailDomain}` }, past);
  const oldOutbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: oldLink.messageId } });
  const oldPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: oldLink.messageId, bodyText: oldOutbox.bodyTextSnapshot, now: past });
  const oldToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(oldPrepared.bodyText)![1];
  await expectCode(links.resolveClubFormLinkForFill(oldToken), "LINK_UNAVAILABLE", "an expired link can't be opened");
  await expectCode(links.submitClubFormViaLink(oldToken, slipAnswers), "LINK_UNAVAILABLE", "an expired link can't be submitted");
  assert(await prisma.clubFormSubmission.count({ where: { linkId: oldLink.linkId } }) === 0, "an expired link makes no submission");
  const notDelivered = await linkEmail
    .prepareClubFormLinkBodyForDelivery({ messageId: oldLink.messageId, bodyText: oldOutbox.bodyTextSnapshot, now })
    .then(() => null, (caught: unknown) => caught);
  assert(notDelivered instanceof Error && /can't be delivered/.test(notDelivered.message), "an expired link is not delivered");

  // Wrong club.
  const other = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `other@${emailDomain}` });
  await expectCode(links.revokeClubFormLink(directorB, clubs.b, other.linkId), "LINK_NOT_FOUND", "another club can't withdraw this club's link");
  await expectCode(links.revokeClubFormLink(directorB, clubs.a, other.linkId), "FORBIDDEN", "another club can't act on this club's URL");
  assert((await links.listClubFormLinks(directorB, clubs.b)).length === 0, "another club's link list is empty");
  await expectCode(
    links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `x@${emailDomain}`, rosterMemberId: otherClubRow.id }),
    "MEMBER_NOT_FOUND",
    "a link can't be tied to another club's member",
  );

  // Withdrawal, a lost delivery, and a submit racing a withdrawal.
  const outboxOther = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: other.messageId } });
  const preparedOther = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: other.messageId, bodyText: outboxOther.bodyTextSnapshot, now });
  const otherToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(preparedOther.bodyText)![1];
  await links.revokeClubFormLink(directorA, clubs.a, other.linkId);
  await expectCode(links.submitClubFormViaLink(otherToken, slipAnswers), "LINK_UNAVAILABLE", "a withdrawn link can't be submitted");
  await expectCode(links.revokeClubFormLink(directorA, clubs.a, other.linkId), "LINK_UNAVAILABLE", "a withdrawn link can't be withdrawn twice");

  const lost = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `lost@${emailDomain}` });
  const lostOutbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: lost.messageId } });
  const lostPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: lost.messageId, bodyText: lostOutbox.bodyTextSnapshot, now });
  const lostToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(lostPrepared.bodyText)![1];
  await lostPrepared.revokeOnDefinitiveFailure?.();
  const lostRow = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: lost.linkId } });
  assert(lostRow.status === "REVOKED" && lostRow.tokenHash === null, "a definitive delivery failure retires the link");
  await expectCode(links.submitClubFormViaLink(lostToken, slipAnswers), "LINK_UNAVAILABLE", "a link that lost its email can't be used");

  for (let round = 0; round < 5; round += 1) {
    const raced = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `race${round}@${emailDomain}` });
    const racedOutbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: raced.messageId } });
    const racedPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: raced.messageId, bodyText: racedOutbox.bodyTextSnapshot, now });
    const racedToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(racedPrepared.bodyText)![1];
    await Promise.allSettled([
      links.submitClubFormViaLink(racedToken, slipAnswers),
      links.revokeClubFormLink(directorA, clubs.a, raced.linkId),
    ]);
    const finalLink = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: raced.linkId } });
    const made = await prisma.clubFormSubmission.count({ where: { linkId: raced.linkId } });
    assert(
      (finalLink.status === "USED" && made === 1) || (finalLink.status === "REVOKED" && made === 0),
      `a submit racing a withdrawal ends consistently (round ${round}: ${finalLink.status}, ${made} submissions)`,
    );
  }
  await dbRefuses(prisma.$executeRaw`UPDATE "ClubFormLink" SET "usedAt" = NULL WHERE id = ${queued.linkId}`, "a used link must record when it was used");

  // Rate limits, on the real buckets.
  const request = new Request("https://events.clubforms.example.test/x", { headers: { "user-agent": "verify-club-forms" } });
  const rateToken = "R".repeat(43);
  const outcomes: boolean[] = [];
  for (let attempt = 0; attempt < 8; attempt += 1) outcomes.push((await rateLimits.checkClubFormLinkRateLimit(request, rateToken, "submit")).allowed);
  assert(outcomes.slice(0, 6).every(Boolean) && outcomes.slice(6).every((allowed) => !allowed), `the link's submit limit stops the seventh try (${outcomes.join()})`);
  const createOutcomes: boolean[] = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    createOutcomes.push((await rateLimits.checkClubFormLinkCreateRateLimit(request, accounts.a, clubs.a, `ratelimited@${emailDomain}`)).allowed);
  }
  assert(createOutcomes.join() === "true,true,false,false", `sending to one address is limited to two an hour per club (${createOutcomes.join()})`);

  // Email that finally fails withdraws the link, and the director sees the delivery status.
  type Sender = NonNullable<NonNullable<Parameters<typeof deliveryQueue.processAccountEmailQueue>[0]>["dependencies"]>["sendEmail"];
  const failingSender = (retryable: boolean) => (async () => {
    const { EmailProviderRequestError } = await import("../integrations/email/resend");
    throw new EmailProviderRequestError("The provider refused the message.", "PROVIDER_REJECTED", retryable, retryable ? 503 : 422);
  }) as unknown as Sender;
  const startAt = new Date();
  async function freshLink(email: string) {
    const created = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: SLIP, recipientEmail: `${email}@${emailDomain}` });
    return created;
  }
  const rejected = await freshLink("rejected");
  await deliveryQueue.processAccountEmailQueue({ messageIds: [rejected.messageId], dependencies: { sendEmail: failingSender(false) } });
  assert((await prisma.clubFormLink.findUniqueOrThrow({ where: { id: rejected.linkId } })).status === "REVOKED", "a non-retryable delivery failure withdraws the link");
  assert((await links.listClubFormLinks(directorA, clubs.a)).find((row) => row.id === rejected.linkId)?.delivery === "NOT_DELIVERED", "the director's list says the email was not delivered");

  const exhausted = await freshLink("exhausted");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = (await prisma.clubFormLink.findUniqueOrThrow({ where: { id: exhausted.linkId } })).status;
    assert(before === "OPEN", `a link stays open while its email can still be retried (attempt ${attempt})`);
    await deliveryQueue.processAccountEmailQueue({
      messageIds: [exhausted.messageId],
      dependencies: { sendEmail: failingSender(true), now: () => new Date(startAt.getTime() + (attempt + 1) * 3 * 3_600_000) },
    });
  }
  assert((await prisma.messageOutbox.findUniqueOrThrow({ where: { id: exhausted.messageId } })).status === "FAILED", "the email is out of retries");
  assert((await prisma.clubFormLink.findUniqueOrThrow({ where: { id: exhausted.linkId } })).status === "REVOKED", "a link whose email ran out of retries is withdrawn");

  const bounced = await freshLink("bounced");
  const bouncedOutbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: bounced.messageId } });
  await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: bounced.messageId, bodyText: bouncedOutbox.bodyTextSnapshot, now: new Date() });
  await prisma.messageOutbox.update({ where: { id: bounced.messageId }, data: { status: "SENT", providerMessageId: `${P}_provider_bounce`, providerDeliveryStatus: "ACCEPTED", providerStatusAt: new Date(startAt.getTime() - 1000) } });
  await webhooks.recordResendWebhookEvent(`${P}_bounce_event`, { type: "email.bounced", created_at: new Date().toISOString(), data: { email_id: `${P}_provider_bounce`, to: [`bounced@${emailDomain}`] } } as never);
  const bouncedLink = await prisma.clubFormLink.findUniqueOrThrow({ where: { id: bounced.linkId } });
  assert(bouncedLink.status === "REVOKED" && bouncedLink.tokenHash === null, "a bounce withdraws the link");
  assert((await links.listClubFormLinks(directorA, clubs.a)).find((row) => row.id === bounced.linkId)?.delivery === "NOT_DELIVERED", "a bounced email shows as not delivered");
  await prisma.messageProviderEvent.deleteMany({ where: { providerEventId: `${P}_bounce_event` } });

  const delivered = await freshLink("delivered");
  let sentBody = "";
  await deliveryQueue.processAccountEmailQueue({
    messageIds: [delivered.messageId],
    dependencies: { sendEmail: (async (input: { bodyText: string }) => { sentBody = input.bodyText; return { providerMessageId: `${P}_provider_ok` }; }) as unknown as Sender },
  });
  const deliveredToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(sentBody)?.[1];
  assert(deliveredToken, "a delivered email carries the link");
  assert((await prisma.clubFormLink.findUniqueOrThrow({ where: { id: delivered.linkId } })).status === "OPEN", "a delivered link stays open");
  assert((await links.listClubFormLinks(directorA, clubs.a)).find((row) => row.id === delivered.linkId)?.delivery === "SENT", "a sent email shows as sent");
  await links.submitClubFormViaLink(deliveredToken, slipAnswers);

  // 6. Staff-only fields on the staff form, and the CSV ----------------------------
  const staffAnswers = {
    full_name: "Alex Verify", birth_date: "1985-06-15", gender: "Male", street: "2 Example Road", city: "Exampleville", state: "MO", zip: "64000",
    email: `alex@${emailDomain}`, church: "Verify Forms Church", club: "Verify Forms Club A", health_limitation: "Yes", health_limitation_how: SECRET_HEALTH, conduct_accused: "No",
    reference_1_name: "A", reference_1_address: "B", reference_1_phone: "515-555-0140", reference_2_name: "A", reference_2_address: "B", reference_2_phone: "515-555-0140",
    reference_3_name: "A", reference_3_address: "B", reference_3_phone: "515-555-0140",
    signature: "Alex Verify", signature_date: "2026-10-02", signature_acknowledgment: true,
    office_signature: "Forged office signature",
  };
  const staffLink = await links.createClubFormLink(directorA, { organizationId: clubs.a, templateKey: STAFF_FORM, recipientEmail: `applicant@${emailDomain}` });
  const staffOutbox = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: staffLink.messageId } });
  const staffPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: staffLink.messageId, bodyText: staffOutbox.bodyTextSnapshot, now });
  const staffToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(staffPrepared.bodyText)![1];
  const staffView = await links.resolveClubFormLinkForFill(staffToken);
  assert(!JSON.stringify(staffView).includes("office_signature"), "the office-use section is hidden from the person with the link");
  await links.submitClubFormViaLink(staffToken, staffAnswers);
  const staffRow = await prisma.clubFormSubmission.findFirstOrThrow({ where: { linkId: staffLink.linkId } });
  assert(!JSON.stringify(staffRow).includes("Forged office signature") && !JSON.stringify(staffRow).includes(SECRET_HEALTH), "office-use answers are dropped and health answers are sealed");
  assert(staffRow.subjectName === "Alex Verify", "a non-member form is labeled from its answers");

  const exported = await csv.buildClubFormsCsv(eventAdmin, { templateKey: STAFF_FORM });
  assert(exported.rowCount === 2, "the CSV has both submitted staff forms");
  for (const secret of [SECRET_HEALTH, "1985-06-15", "Health"]) {
    assert(!exported.csv.includes(secret), `the CSV holds no sensitive column or text (${secret})`);
  }
  assert(exported.csv.includes("Alex Verify") && exported.csv.includes("Verify Forms Club A"), "the CSV holds the non-sensitive columns");
  const slipCsv = await csv.buildClubFormsCsv(sysAdmin, { templateKey: SLIP, organizationId: clubs.a });
  assert(!slipCsv.csv.includes(SECRET_PHYSICIAN) && !slipCsv.csv.includes(SECRET_PHONE), "even staff who may read sensitive answers get none in the CSV");

  // A template version that makes a field newly sensitive re-seals existing submissions.
  const marker = "Resealed activity marker";
  const plainFirst = await submissions.saveClubFormSubmission(directorA, {
    organizationId: clubs.a, templateKey: SLIP, answers: { ...slipAnswers, activity: marker }, submit: true,
  });
  assert((await prisma.$queryRaw<Array<{ text: string }>>`SELECT s::text AS text FROM "ClubFormSubmission" s WHERE s.id = ${plainFirst.id}`)[0].text.includes(marker), "before re-sealing, the answer is plain");
  await prisma.$transaction((tx) => reseal.resealClubFormSubmissions(tx, slipRow.id, ["activity"]));
  const afterReseal = (await prisma.$queryRaw<Array<{ text: string }>>`SELECT s::text AS text FROM "ClubFormSubmission" s WHERE s.id = ${plainFirst.id}`)[0].text;
  assert(!afterReseal.includes(marker), "after re-sealing, the answer is in no plain column");
  assert(sealed.openSensitiveAnswers(plainFirst.id, (await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: plainFirst.id } })).sealedSensitiveAnswers!).activity === marker, "the re-sealed answer opens");
  assert(await prisma.clubFormSubmission.count({ where: { id: plainFirst.id, hasSensitiveAnswers: true } }) === 1, "the sensitive flag follows the re-seal");

  // A save that already read the old keys, committing during a re-seal, must not leave plaintext.
  const lockModule = await import("../modules/club-forms/template-lock");
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const raceMarker = "Race activity marker";
  const raceId = randomUUID();
  let raceLocked!: () => void;
  const writerHoldsLock = new Promise<void>((resolve) => { raceLocked = resolve; });
  let releaseWriter!: () => void;
  const writerMayCommit = new Promise<void>((resolve) => { releaseWriter = resolve; });
  const writer = prisma.$transaction(async (tx) => {
    await lockModule.lockClubFormTemplateForWrite(tx, slipRow);
    raceLocked();
    await tx.clubFormSubmission.create({
      data: {
        id: raceId, templateId: slipRow.id, organizationId: clubs.a, clubYear, subjectName: "Race", status: "SUBMITTED",
        answers: { child_name: "Race", activity: raceMarker }, templateVersion: slipRow.version, enteredVia: "ATTENDEE",
        enteredByAccountId: accounts.a, submittedAt: new Date(),
      },
    });
    await writerMayCommit;
  }, { timeout: 30_000 });
  await writerHoldsLock;
  let resealFinished = false;
  const resealing = prisma.$transaction((tx) => reseal.resealClubFormSubmissions(tx, slipRow.id, ["activity"]), { timeout: 30_000 }).then(() => { resealFinished = true; });
  await sleep(1000);
  assert(!resealFinished, "the re-seal waits for a save that holds the template's share lock");
  releaseWriter();
  await writer;
  await resealing;
  const raced = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: raceId } });
  assert(!JSON.stringify(raced.answers).includes(raceMarker), "the save that committed during the re-seal is not left in plaintext");
  assert(sealed.openSensitiveAnswers(raceId, raced.sealedSensitiveAnswers!).activity === raceMarker, "the raced answer was sealed by the re-seal");

  // And a save that starts during a re-seal waits for it, then reads the new keys.
  const slipKeys = slipRow.sensitiveFieldKeys;
  let holdReseal!: () => void;
  const resealMayCommit = new Promise<void>((resolve) => { holdReseal = resolve; });
  let resealLocked!: () => void;
  const resealHoldsLock = new Promise<void>((resolve) => { resealLocked = resolve; });
  const bigReseal = prisma.$transaction(async (tx) => {
    await lockModule.lockClubFormTemplateForReseal(tx, slipRow.id);
    await tx.clubFormTemplate.update({ where: { id: slipRow.id }, data: { sensitiveFieldKeys: [...slipKeys, "activity"] } });
    resealLocked();
    await resealMayCommit;
  }, { timeout: 30_000 });
  await resealHoldsLock;
  let keysRead: string[] | null = null;
  const laterWriter = prisma.$transaction(async (tx) => {
    keysRead = (await lockModule.lockClubFormTemplateForWrite(tx, slipRow)).sensitiveFieldKeys;
  }, { timeout: 30_000 });
  await sleep(1000);
  assert(keysRead === null, "a save started during a re-seal waits for it");
  holdReseal();
  await bigReseal;
  await laterWriter;
  assert((keysRead as string[] | null)?.includes("activity"), "the waiting save reads the new sensitive keys");
  await prisma.clubFormTemplate.update({ where: { id: slipRow.id }, data: { sensitiveFieldKeys: slipKeys } });

  // A save blocked by a held FOR UPDATE gives up after the lock timeout (3 s) with FORM_BUSY, writing nothing,
  // instead of holding a pool connection for the whole re-seal.
  let releaseHeld!: () => void;
  const heldMayCommit = new Promise<void>((resolve) => { releaseHeld = resolve; });
  let heldLocked!: () => void;
  const heldHoldsLock = new Promise<void>((resolve) => { heldLocked = resolve; });
  const holder = prisma.$transaction(async (tx) => {
    await lockModule.lockClubFormTemplateForReseal(tx, slipRow.id);
    heldLocked();
    await heldMayCommit;
  }, { timeout: 60_000 });
  await heldHoldsLock;
  const draftsBefore = await prisma.clubFormSubmission.count({ where: { templateId: slipRow.id } });
  const startedAt = Date.now();
  await expectCode(
    submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: true }),
    "FORM_BUSY",
    "a save blocked by a held FOR UPDATE fails fast",
  );
  const waited = Date.now() - startedAt;
  assert(waited >= 2000 && waited < 8000, `the blocked save gave up at the lock timeout, not after the whole hold (${waited} ms)`);
  assert(await prisma.clubFormSubmission.count({ where: { templateId: slipRow.id } }) === draftsBefore, "the refused save wrote nothing");
  releaseHeld();
  await holder;


  // 12. The club form builder (#712) -----------------------------------------
  const builder = await import("../modules/club-forms/builder");
  const builderState = await import("../components/club-form-builder-state");
  const { allFields } = await import("../modules/club-forms/domain");
  const copy = await builder.createClubFormTemplate({ name: "cf712 Copy", copyFromKey: SLIP }, users.admin);
  assert(copy.key === "cf712_copy" && copy.version === 1, "a copy gets its own key and starts at version 1");
  const copyRow = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: copy.key } });
  assert(copyRow.enabled === false && copyRow.customizedAt !== null, "a copy starts disabled and marked as edited in the app");
  assert(copyRow.sensitiveFieldKeys.join() === slipRow.sensitiveFieldKeys.join(), "a copy keeps the sensitive flags");
  assert(await prisma.clubFormTemplateVersion.count({ where: { templateId: copyRow.id, version: 1 } }) === 1, "version 1 of a new form is recorded");
  await templates.setClubFormTemplateEnabled(copy.key, true, users.admin);
  const oldFill = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: copy.key, answers: slipAnswers, submit: true });
  const draftFill = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: copy.key, answers: slipAnswers, submit: false });

  const builderIdOf = (spec: import("../modules/club-forms/builder-domain").ClubFormDraftSpec, key: string) => allFields(spec.definition).find((field) => field.key === key)!.id;
  const viewOf = async () => builder.getClubFormBuilderView(copy.key);
  const first = await viewOf();
  const relabeled = builderState.updateField(first.published, builderIdOf(first.published, "activity"), { label: "Verify renamed activity" });
  await builder.saveClubFormDraft(copy.key, { draft: relabeled, baseVersion: 1, expectedDraftUpdatedAt: null }, users.admin);
  assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: copy.key } })).version === 1, "a saved draft does not change the live form");
  const afterSave = await viewOf();
  await expectCode(
    builder.saveClubFormDraft(copy.key, { draft: relabeled, baseVersion: 1, expectedDraftUpdatedAt: null }, users.admin),
    "TEMPLATE_CHANGED",
    "a second tab with a stale draft is refused",
  );
  const published = await builder.publishClubFormDraft(copy.key, { baseVersion: 1 }, users.admin);
  assert(published.version === 2, "publishing bumps the version");
  assert(await prisma.clubFormTemplateVersion.count({ where: { templateId: copyRow.id } }) === 2, "both versions are kept");
  const oldView = await submissions.getSubmissionForViewer(directorA, oldFill.id);
  assert(oldView.template.version === 1, "an old submission is shown on its own version");
  assert(!allFields(oldView.template.definition).some((field) => field.label === "Verify renamed activity"), "an old submission shows its own version's questions");
  assert(oldView.answers.physician_name === SECRET_PHYSICIAN, "an old submission's sealed answer still opens for its director");
  const newFill = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: copy.key, answers: slipAnswers, submit: true });
  const newView = await submissions.getSubmissionForViewer(directorA, newFill.id);
  assert(newView.template.version === 2 && allFields(newView.template.definition).some((field) => field.label === "Verify renamed activity"), "a new fill uses the latest version");
  assert(afterSave.draft !== null, "the builder shows the saved draft");

  // The protection rules, against the real tables.
  const v2 = await viewOf();
  const physicianId = builderIdOf(v2.published, "physician_name");
  // An unfinished draft saves with warnings; publish enforces the protection rules under the lock.
  const loosened = await builder.saveClubFormDraft(copy.key, { draft: builderState.setFieldFlag(v2.published, physicianId, "sensitive", false), baseVersion: 2, expectedDraftUpdatedAt: null }, users.admin);
  assert(loosened.warnings.length > 0, "a cleared sensitive flag is flagged when the draft is saved");
  await expectCode(builder.publishClubFormDraft(copy.key, { baseVersion: 2 }, users.admin), "VALIDATION_FAILED", "a published sensitive flag cannot be cleared");
  const removedDraft = await builder.saveClubFormDraft(copy.key, { draft: builderState.removeField(v2.published, physicianId), baseVersion: 2, expectedDraftUpdatedAt: loosened.draftUpdatedAt }, users.admin);
  assert(removedDraft.warnings.some((warning) => warning.key === "removed:physician_name"), "deleting a sensitive field is flagged when the draft is saved");
  await expectCode(builder.publishClubFormDraft(copy.key, { baseVersion: 2 }, users.admin), "VALIDATION_FAILED", "a sensitive field cannot be deleted once forms exist");
  assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: copy.key } })).version === 2, "a refused publish changes nothing");
  await builder.saveClubFormDraft(copy.key, { draft: builderState.setFieldFlag(v2.published, physicianId, "hidden", true), baseVersion: 2, expectedDraftUpdatedAt: removedDraft.draftUpdatedAt }, users.admin);
  assert((await builder.publishClubFormDraft(copy.key, { baseVersion: 2 }, users.admin)).version === 3, "hiding a sensitive field publishes");
  // A draft started before the hide still holds the sealed answer. Editing never returns it, and saving again keeps it.
  const editView = await submissions.getSubmissionForViewer(directorA, draftFill.id, "EDIT");
  assert(editView.answers.physician_name === undefined && !JSON.stringify(editView).includes(SECRET_PHYSICIAN), "editing a draft never returns the answer to a hidden field");
  await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: copy.key, submissionId: draftFill.id, answers: { child_name: "Riley Verify" }, submit: false });
  const keptDraft = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: draftFill.id } });
  assert(keptDraft.sealedSensitiveAnswers !== null && sealed.openSensitiveAnswers(draftFill.id, keptDraft.sealedSensitiveAnswers).physician_name === SECRET_PHYSICIAN, "a sealed answer survives a draft re-save after the field was hidden");
  assert(keptDraft.templateVersion === 3 && !(keptDraft.answers as Record<string, unknown>).physician_name, "the re-saved draft moves to the latest version with no plain copy of the sealed answer");
  const hiddenFill = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: copy.key, answers: slipAnswers, submit: true });
  const hiddenRow = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: hiddenFill.id } });
  assert(hiddenRow.templateVersion === 3, "a fill after hiding is on the new version");
  assert((await submissions.getSubmissionForViewer(directorA, hiddenFill.id)).answers.physician_name === undefined, "a hidden field takes no new answer");
  assert((await submissions.getSubmissionForViewer(directorA, oldFill.id)).answers.physician_name === SECRET_PHYSICIAN, "hiding a field leaves old answers readable on their version");
  assert(!(await submissions.getSubmissionForViewer(area, oldFill.id)).answers.physician_name, "an Area Coordinator still sees the old answer as Restricted");

  // A field made sensitive later has its existing answers sealed by the publish.
  const v3 = await viewOf();
  await builder.saveClubFormDraft(copy.key, { draft: builderState.setFieldFlag(v3.published, builderIdOf(v3.published, "activity"), "sensitive", true), baseVersion: 3, expectedDraftUpdatedAt: null }, users.admin);
  assert((await builder.publishClubFormDraft(copy.key, { baseVersion: 3 }, users.admin)).version === 4, "marking a field sensitive publishes");
  const resealed = await prisma.$queryRaw<Array<{ text: string }>>`SELECT s::text AS text FROM "ClubFormSubmission" s WHERE s.id = ${oldFill.id}`;
  assert(!resealed[0].text.includes("Canoe trip"), "an answer to a newly sensitive field is no longer stored in plain text");
  assert((await submissions.getSubmissionForViewer(directorA, oldFill.id)).answers.activity === "Canoe trip", "the resealed answer still opens for the director");
  const builderCsv = (await csv.buildClubFormsCsv(sysAdmin, { templateKey: copy.key })).csv;
  assert(!builderCsv.includes(SECRET_PHYSICIAN) && !builderCsv.includes("Canoe trip"), "the export of an edited form has no sensitive text from any version");

  const builderAudit = await prisma.auditLog.findMany({ where: { entityId: copyRow.id, entityType: "ClubFormTemplate" }, select: { action: true, actorUserId: true, metadata: true } });
  for (const action of ["CLUB_FORM_TEMPLATE_CREATED", "CLUB_FORM_TEMPLATE_DRAFT_SAVED", "CLUB_FORM_TEMPLATE_PUBLISHED", "CLUB_FORM_TEMPLATE_ENABLED"]) {
    assert(builderAudit.some((row) => row.action === action && row.actorUserId === users.admin), `${action} is audited with the actor`);
  }
  assert(builderAudit.filter((row) => row.action === "CLUB_FORM_TEMPLATE_PUBLISHED").map((row) => (row.metadata as { version: number }).version).sort().join() === "2,3,4", "each publish is audited with its version");
  assert(!JSON.stringify(builderAudit).includes(SECRET_PHYSICIAN) && !JSON.stringify(builderAudit).includes("Verify renamed activity"), "builder audit rows hold no answer or definition text");

  // The sync leaves a template edited in the app alone.
  const original = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
  try {
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { version: 0, name: "Verify customized name", customizedAt: new Date() } });
    const synced = await templates.syncClubFormTemplates(prisma, { continueOnRefusal: true });
    const afterSync = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
    assert(synced.skipped.some((item) => item.key === SLIP), "the sync reports the template it skipped");
    assert(afterSync.name === "Verify customized name" && afterSync.version === 0, "the sync did not overwrite an edited template");
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { customizedAt: null } });
    await templates.syncClubFormTemplates(prisma, { continueOnRefusal: true });
    const restored = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
    assert(restored.name === original.name && restored.version === original.version, "a template never edited keeps updating from the code");

    // A pending draft does not stop a code update: the live form is updated and stays fillable, and the draft goes stale.
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { version: 0, name: "Verify draft name", draft: { placeholder: true }, draftUpdatedAt: new Date(), draftBaseVersion: 0 } });
    const staleRun = await templates.syncClubFormTemplates(prisma, { continueOnRefusal: true });
    assert(staleRun.staleDrafts.some((item) => item.key === SLIP) && !staleRun.skipped.some((item) => item.key === SLIP), "the sync updates a template with a pending draft and reports the draft as stale");
    const staleRow = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
    assert(staleRow.name === original.name && staleRow.version === original.version && staleRow.draft !== null, "the live form was updated and the draft was left in place");
    const stillFillable = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, answers: slipAnswers, submit: false });
    assert(stillFillable.status === "DRAFT", "a form with a stale draft is still fillable");
    assert((await builder.getClubFormBuilderView(SLIP)).draftStale === true, "the builder sees the draft as stale");
    await expectCode(builder.publishClubFormDraft(SLIP, { baseVersion: staleRow.version }, users.admin), "TEMPLATE_CHANGED", "a stale draft cannot be published");
    await builder.discardClubFormDraft(SLIP, users.admin);
    const discarded = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
    assert(discarded.draft === null && discarded.draftBaseVersion === null, "discarding clears a stale draft");

    // A customized template ignores the code's definition, but a key the code added as sensitive is still sealed.
    // The seeded slip no longer lists sensitive keys (2026-11-07), so for this check the seed lists the old ones, as a code seed adding a key would.
    const { clubFormTemplateSeeds: seedsInCode } = await import("../modules/club-forms/definitions");
    const slipSeedInCode = seedsInCode.find((seed) => seed.key === SLIP)! as { sensitiveFieldKeys: string[] };
    const realSeedKeys = slipSeedInCode.sensitiveFieldKeys;
    slipSeedInCode.sensitiveFieldKeys = LEGACY_SLIP_SENSITIVE;
    try {
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { customizedAt: new Date(), sensitiveFieldKeys: original.sensitiveFieldKeys.filter((key) => key !== "physician_name") } });
    const plainStored = await prisma.clubFormSubmission.create({
      data: {
        templateId: original.id, organizationId: clubs.a, clubYear, status: "DRAFT", templateVersion: 1, enteredVia: "ATTENDEE", enteredByAccountId: accounts.a,
        answers: { child_name: "Riley Verify", physician_name: SECRET_PHYSICIAN },
      },
    });
    await templates.syncClubFormTemplates(prisma, { continueOnRefusal: true });
    const sealedNow = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: plainStored.id } });
    assert(!(sealedNow.answers as Record<string, unknown>).physician_name && sealedNow.sealedSensitiveAnswers !== null && sealed.openSensitiveAnswers(plainStored.id, sealedNow.sealedSensitiveAnswers).physician_name === SECRET_PHYSICIAN, "the sync seals a key the code added for a template edited in the app");
    assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } })).sensitiveFieldKeys.includes("physician_name"), "the stored sensitive keys gained the code's key");
    } finally {
      slipSeedInCode.sensitiveFieldKeys = realSeedKeys;
    }
  } finally {
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { name: original.name, version: original.version, customizedAt: original.customizedAt, sensitiveFieldKeys: original.sensitiveFieldKeys, draft: Prisma.DbNull, draftUpdatedAt: null, draftBaseVersion: null } });
  }


  // 12. Who fills it in, and open applications (#1229) ----------------------
  {
    const { clubFormTemplateSeeds } = await import("../modules/club-forms/definitions");
    const openApplications = await import("../modules/club-forms/open-applications");
    const domain = await import("../modules/club-forms/domain");
    const rows = await prisma.clubFormTemplate.findMany({ where: { key: { in: clubFormTemplateSeeds.map((seed) => seed.key) } }, select: { key: true, fillMode: true, fillModeChangedAt: true } });
    assert(rows.length === clubFormTemplateSeeds.length, "every seeded template is stored");
    for (const seed of clubFormTemplateSeeds) {
      const row = rows.find((candidate) => candidate.key === seed.key)!;
      assert(row.fillMode === seed.fillMode && row.fillModeChangedAt === null, `${seed.key}: the sync wrote the default fill mode ${seed.fillMode}`);
      assert(domain.effectiveClubFormFillMode(row.fillMode, row.key) === seed.fillMode, `${seed.key}: the effective fill mode is the default`);
    }
    assert(new Set(clubFormTemplateSeeds.map((seed) => seed.fillMode)).size === 3, "the three fill modes are all in use");

    // Staff changing it sticks, is audited, and survives a sync; a re-run changes nothing.
    await templates.setClubFormTemplateFillMode(CAN_COLLECTING, "FAMILY", users.sysAdmin);
    await templates.syncClubFormTemplates();
    const changed = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: CAN_COLLECTING } });
    assert(changed.fillMode === "FAMILY" && changed.fillModeChangedAt && changed.fillModeChangedByUserId === users.sysAdmin, "a staff-changed fill mode survives the sync, with who and when");
    assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_FILL_MODE_CHANGED", entityId: changed.id, actorUserId: users.sysAdmin } }) === 1, "changing who fills a form in is audited once");
    await prisma.clubFormTemplate.update({ where: { key: CAN_COLLECTING }, data: { fillMode: "CLUB", fillModeChangedAt: null, fillModeChangedByUserId: null } });

    // The open application: off, then on.
    await expectCode(openApplications.resolveOpenApplication("pathfinder_membership_application"), "TEMPLATE_NOT_FOUND", "a form that is not an open application is a 404");
    await expectCode(openApplications.resolveOpenApplication("no_such_form_key"), "TEMPLATE_NOT_FOUND", "an unknown key is a 404");
    const turnedOff = await openApplications.resolveOpenApplication(TLT_APPLICATION);
    assert(turnedOff.status === "OFF", "a turned-off open application says it is not available yet");
    const tltAnswers = {
      full_name: "Jordan Verify", email: `jordan@${emailDomain}`, grade_coming_school_year: "10",
      mailing_address: { line1: "7 Example Road", locality: "Exampleville", region: "IA", postalCode: "50001", country: "US" },
      gender: "Female", club_name: "Verify Forms Club A", years_in_club: 3, club_director_name: "Pat Verify", club_director_email: `pat@${emailDomain}`,
      meal_preference: "Neither", previous_conference_tlt_years: 0, why_conference_tlt: "To serve.", purpose_of_pathfinders: "To grow.", purpose_of_tlt_program: "To lead.",
      accuracy_acknowledgment: true, application_approved_acknowledgment: true,
    };
    const key = (suffix: string) => `${applicationKeyPrefix}${suffix}`;
    const apply = async (organizationId: string, suffix: string, unlistedClubName?: string) => openApplications.submitOpenApplication(TLT_APPLICATION, { organizationId, unlistedClubName, idempotencyKey: key(suffix), answers: tltAnswers });
    await expectCode(apply(clubs.a, "off"), "APPLICATION_OFF", "a turned-off open application refuses a submit");
    await templates.setClubFormTemplateEnabled(TLT_APPLICATION, true, users.admin);
    const open = await openApplications.resolveOpenApplication(TLT_APPLICATION);
    assert(open.status === "OPEN", "a turned-on open application is open");
    if (open.status !== "OPEN") throw new Error("unreachable");
    const listedClub = open.clubs.find((club) => club.id === clubs.a);
    assert(listedClub && Object.keys(listedClub).sort().join() === "id,name", "the club choices are the id and the name only");
    assert(!open.clubs.some((club) => club.id === `${P}_church`), "a church is not a club choice");

    // Many submissions from the one link, each in the chosen club.
    await apply(clubs.a, "one");
    await apply(clubs.a, "two");
    await apply(clubs.b, "three");
    const landed = await prisma.clubFormSubmission.findMany({ where: { idempotencyKey: { startsWith: applicationKeyPrefix } }, select: { organizationId: true, enteredVia: true, linkId: true, status: true, clubYear: true } });
    assert(landed.length === 3 && landed.every((row) => row.enteredVia === "OPEN_APPLICATION" && row.linkId === null && row.status === "SUBMITTED" && row.clubYear === clubYear), "three open applications are saved as submitted, with no link");
    assert(landed.filter((row) => row.organizationId === clubs.a).length === 2 && landed.filter((row) => row.organizationId === clubs.b).length === 1, "each lands in the chosen club");

    // The same key twice: the first result, no second row. Two at once: one row.
    const first = await apply(clubs.a, "one");
    assert(first.replayed === true && await prisma.clubFormSubmission.count({ where: { idempotencyKey: key("one") } }) === 1, "the same idempotency key returns the first result without a second row");
    const raced = await Promise.all([apply(clubs.a, "race"), apply(clubs.a, "race"), apply(clubs.a, "race")]);
    assert(await prisma.clubFormSubmission.count({ where: { idempotencyKey: key("race") } }) === 1 && new Set(raced.map((result) => result.submissionId)).size === 1, "three racing submits with one key make one row");

    // An id that is not an active club is refused and nothing is saved.
    const before = await prisma.clubFormSubmission.count({ where: { idempotencyKey: { startsWith: applicationKeyPrefix } } });
    await expectCode(apply("no-such-club-id", "unknown"), "VALIDATION_FAILED", "an unknown club id is refused");
    await expectCode(apply(`${P}_church`, "church"), "VALIDATION_FAILED", "a church is not a club");
    await prisma.organization.update({ where: { id: clubs.b }, data: { isActive: false } });
    await expectCode(apply(clubs.b, "inactive"), "VALIDATION_FAILED", "an inactive club is refused");
    await prisma.organization.update({ where: { id: clubs.b }, data: { isActive: true } });
    assert(await prisma.clubFormSubmission.count({ where: { idempotencyKey: { startsWith: applicationKeyPrefix } } }) === before, "a refused club saves nothing");

    // "Not listed": no club, the typed name, and staff alone can see it.
    await expectCode(apply("NOT_LISTED", "nameless"), "VALIDATION_FAILED", "Not listed needs a typed name");
    const notListed = await apply("NOT_LISTED", "unlisted", "Verify Valley Pathfinders");
    const unlisted = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: notListed.submissionId } });
    assert(unlisted.organizationId === null && unlisted.unlistedClubName === "Verify Valley Pathfinders", "a Not listed application has no club and the typed name");
    const mine = await submissions.listSubmissionsForViewer(directorA, {});
    assert(mine.filter((row) => row.templateKey === TLT_APPLICATION).length === 3 && !mine.some((row) => row.id === notListed.submissionId), "the director sees the applications to their club, never the Not listed one");
    assert(!(await submissions.listSubmissionsForViewer(area, {})).some((row) => row.id === notListed.submissionId), "an Area Coordinator's list never has the Not listed one");
    const staffRow = (await submissions.listSubmissionsForViewer(sysAdmin, { templateKey: TLT_APPLICATION })).find((row) => row.id === notListed.submissionId);
    assert(staffRow && staffRow.organizationName === "Not listed: Verify Valley Pathfinders" && staffRow.organizationId === null, "conference staff see it, labelled Not listed with the typed name");
    for (const viewer of [directorA, directorB, area]) {
      await expectCode(submissions.getSubmissionForViewer(viewer, notListed.submissionId), "SUBMISSION_NOT_FOUND", "a director or an Area Coordinator can't open a Not listed application");
    }
    await expectCode(submissions.getSubmissionForViewer(area, notListed.submissionId, "VIEW", clubs.a), "SUBMISSION_NOT_FOUND", "not even by naming a club");
    assert((await submissions.getSubmissionForViewer(eventAdmin, notListed.submissionId)).organization.name === "Not listed: Verify Valley Pathfinders", "conference staff open it");
    const exported = await csv.buildClubFormsCsv(sysAdmin, { templateKey: TLT_APPLICATION });
    assert(exported.csv.includes("Not listed: Verify Valley Pathfinders") && exported.csv.includes("Open application"), "the staff CSV names the Not listed club");

    // The audit rows carry no answers or addresses.
    const audit = await prisma.auditLog.findMany({ where: { action: "CLUB_FORM_APPLICATION_SUBMITTED", entityId: notListed.submissionId } });
    assert(audit.length === 1 && !JSON.stringify(audit).includes("Jordan") && !JSON.stringify(audit).includes(emailDomain) && !JSON.stringify(audit).includes("Valley"), "the application's audit row has no answers, address or club name");

    // Staff close the year; the page and the submit say so; reopening restores it.
    await openApplications.setOpenApplicationClosed(TLT_APPLICATION, true, users.sysAdmin);
    assert((await openApplications.resolveOpenApplication(TLT_APPLICATION)).status === "CLOSED", "a closed year says so");
    await expectCode(apply(clubs.a, "closed"), "APPLICATION_CLOSED", "a closed year refuses a submit");
    assert((await openApplications.listClosedOpenApplicationKeys()).has(TLT_APPLICATION), "the admin page lists the closed form");
    await openApplications.setOpenApplicationClosed(TLT_APPLICATION, false, users.sysAdmin);
    await apply(clubs.a, "reopened");
    assert(await prisma.auditLog.count({ where: { action: { in: ["CLUB_FORM_OPEN_LINK_CLOSED", "CLUB_FORM_OPEN_LINK_REOPENED"] }, actorUserId: users.sysAdmin } }) === 2, "closing and reopening are each audited");

    // Staff move it out of open application: its page is a 404 again.
    await templates.setClubFormTemplateFillMode(TLT_APPLICATION, "FAMILY", users.sysAdmin);
    await expectCode(openApplications.resolveOpenApplication(TLT_APPLICATION), "TEMPLATE_NOT_FOUND", "a form moved out of open application is a 404");
    await templates.syncClubFormTemplates();
    assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: TLT_APPLICATION } })).fillMode === "FAMILY", "the sync leaves the staff's choice");
    // A form that is not an open application cannot be filled through the open route.
    await expectCode(apply(clubs.a, "moved"), "TEMPLATE_NOT_FOUND", "the open route refuses a form that is no longer open");
  }

  // The Required setting (#1246): a staff choice the sync never overwrites, audited, with roles kept only for a per-member requirement.
  await templates.setClubFormTemplateRequirement(CAN_COLLECTING, { requirement: "PER_ROLE_MEMBER_YEAR", requiredRoles: ["STAFF", "YOUTH"] }, users.sysAdmin);
  const requiredRow = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: CAN_COLLECTING } });
  assert(requiredRow.requirement === "PER_ROLE_MEMBER_YEAR" && requiredRow.requiredRoles.join(",") === "YOUTH,STAFF", "the Required setting and its roles are saved");
  await templates.syncClubFormTemplates();
  const afterSync = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: CAN_COLLECTING } });
  assert(afterSync.requirement === "PER_ROLE_MEMBER_YEAR" && afterSync.requiredRoles.join(",") === "YOUTH,STAFF", "the sync leaves the Required setting alone");
  assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_REQUIREMENT_CHANGED", entityId: requiredRow.id, actorUserId: users.sysAdmin, createdAt: { gte: reqAuditSince } } }) === 1, "changing Required is audited");
  await templates.setClubFormTemplateRequirement(CAN_COLLECTING, { requirement: "ONCE_PER_CLUB_YEAR", requiredRoles: ["STAFF"] }, users.sysAdmin);
  assert((await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: CAN_COLLECTING } })).requiredRoles.length === 0, "roles are dropped for a once-per-club requirement");
  await prisma.clubFormTemplate.update({ where: { key: CAN_COLLECTING }, data: { requirement: "NOT_REQUIRED", requiredRoles: [], requirementChangedAt: null, requirementChangedByUserId: null } });

  // Club forms and links block deleting a club.
  const deletion = await orgRepository.getOrganizationDeletionCheck(clubs.a);
  assert(deletion.blockers.some((blocker) => /club form/i.test(blocker) && /private link/i.test(blocker)), "the club deletion check counts club forms and links");

  // 13. Emergency and physician answers are plain (owner decision, 2026-11-07; ADR 0005 Addendum G) --------------
  {
    const emergency = await import("../modules/club-forms/unseal-emergency");
    const { clubFormTemplateSeeds: seeds } = await import("../modules/club-forms/definitions");
    const slipSeed = seeds.find((seed) => seed.key === SLIP)!;
    const listSeed = seeds.find((seed) => seed.key === PASSENGERS)!;
    const OLD_PASSENGER_KEYS = Array.from({ length: 20 }, (_, index) => `passenger_${index + 1}_emergency_contact`);
    const PASSENGER_CONTACT = "Pat Verify (515) 555-0123";
    const rawRows = async (ids: string[]) => prisma.$queryRaw<Array<{ id: string; text: string }>>`SELECT s.id, s::text AS text FROM "ClubFormSubmission" s WHERE s.id IN (${Prisma.join(ids)}) ORDER BY s.id`;

    // The state before the decision: the slip is a copy edited in the app that seals the five keys and one more
    // (so a sealed answer remains afterwards), the passenger list is the old version 1 that seals the contacts.
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { customizedAt: new Date(), sensitiveFieldKeys: [...LEGACY_SLIP_SENSITIVE, "activity"] } });
    await prisma.clubFormTemplate.update({ where: { key: PASSENGERS }, data: { sensitiveFieldKeys: OLD_PASSENGER_KEYS } });
    const onlyEmergency = await submissions.saveClubFormSubmission(directorA, { organizationId: clubs.a, templateKey: SLIP, answers: { ...slipAnswers, activity: "Hike" }, submit: true });
    const roster = await submissions.saveClubFormSubmission(directorA, {
      organizationId: clubs.a, templateKey: PASSENGERS, answers: { contact_name: "Dana Verify", contact_cell: "515-555-0120", driver_name: "Drew Verify", driver_cell: "515-555-0121", passenger_1_name: "Riley Verify", passenger_1_emergency_contact: PASSENGER_CONTACT }, submit: true,
    });
    const before = await rawRows([onlyEmergency.id, roster.id, birthForm.id]);
    assert(before.every((row) => !row.text.includes(SECRET_PHYSICIAN) && !row.text.includes(PASSENGER_CONTACT)), "before the change the emergency answers are sealed");
    await prisma.clubFormTemplate.update({ where: { key: PASSENGERS }, data: { version: listSeed.version - 1 } });

    // The script refuses while a template still lists the keys, and the dry run changes nothing.
    const early = await emergency.unsealEmergencyAnswers(prisma);
    assert(early.templates.find((item) => item.templateKey === SLIP)?.status === "NOT_SYNCED", "the script waits for the sync on a template that still seals the keys");
    const syncResult = await templates.syncClubFormTemplates(prisma, { continueOnRefusal: true });
    assert(syncResult.refused.length === 0, "the sync applies the change without refusing");
    const slipAfterSync = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: SLIP } });
    assert(slipAfterSync.sensitiveFieldKeys.join() === "activity", "a copy edited in the app loses exactly the emergency keys and keeps the others");
    const listAfterSync = await prisma.clubFormTemplate.findUniqueOrThrow({ where: { key: PASSENGERS } });
    assert(listAfterSync.version === listSeed.version && listAfterSync.sensitiveFieldKeys.length === 0, "the passenger list is at its new version with no sensitive keys");
    assert(JSON.stringify(await rawRows([onlyEmergency.id, roster.id, birthForm.id])) === JSON.stringify(before), "the sync moved no answer");

    // Between the sync and the script an Area Coordinator sees Restricted for the still-sealed answers, not a blank.
    const waiting = await submissions.getSubmissionForViewer(area, onlyEmergency.id);
    assert(waiting.restrictedKeys.includes("physician_name") && !("physician_name" in waiting.answers), "before the script runs, a viewer who cannot open the sealed value sees Restricted for the emergency answers");
    await expectCode(emergency.unsealEmergencyAnswers(prisma, { execute: true }), "INVALID_TEMPLATE", "an executed run needs an actor");

    const dry = await emergency.unsealEmergencyAnswers(prisma);
    const dryRows = dry.templates.filter((item) => [SLIP, PASSENGERS].includes(item.templateKey));
    assert(dryRows.every((item) => item.status === "DRY_RUN") && dryRows.every((item) => item.submissionsMoved >= 1), "the dry run reports what it would move");
    assert(JSON.stringify(await rawRows([onlyEmergency.id, roster.id, birthForm.id])) === JSON.stringify(before), "the dry run changes nothing");
    assert(await prisma.auditLog.count({ where: { action: "CLUB_FORM_EMERGENCY_ANSWERS_UNSEALED", entityId: { in: [slipAfterSync.id, listAfterSync.id] }, createdAt: { gte: reqAuditSince } } }) === 0, "the dry run writes no audit row");

    const done = await emergency.unsealEmergencyAnswers(prisma, { execute: true, actorUserId: users.sysAdmin });
    assert(done.templates.filter((item) => [SLIP, PASSENGERS].includes(item.templateKey)).every((item) => item.status === "DONE"), "the run completes");
    const movedSlip = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: onlyEmergency.id } });
    const slipAnswersNow = movedSlip.answers as Record<string, unknown>;
    assert(slipAnswersNow.physician_name === SECRET_PHYSICIAN && slipAnswersNow.emergency_contact_phone === SECRET_PHONE, "the slip's answers are now plain");
    assert(movedSlip.hasSensitiveAnswers && movedSlip.sealedSensitiveAnswers !== null && JSON.stringify(sealed.openSensitiveAnswers(movedSlip.id, movedSlip.sealedSensitiveAnswers)) === JSON.stringify({ activity: "Hike" }), "only the other sealed answer stays sealed");
    const movedList = await prisma.clubFormSubmission.findUniqueOrThrow({ where: { id: roster.id } });
    assert((movedList.answers as Record<string, unknown>).passenger_1_emergency_contact === PASSENGER_CONTACT && movedList.sealedSensitiveAnswers === null && !movedList.hasSensitiveAnswers, "the passenger contact is plain and the emptied sealed value is dropped");
    const staffRowAfter = (await rawRows([birthForm.id]))[0];
    assert(staffRowAfter.text === before.find((row) => row.id === birthForm.id)!.text, "another form's sealed answers are untouched");
    const unsealAudit = await prisma.auditLog.findMany({ where: { action: "CLUB_FORM_EMERGENCY_ANSWERS_UNSEALED", entityId: { in: [slipAfterSync.id, listAfterSync.id] }, createdAt: { gte: reqAuditSince } } });
    assert(unsealAudit.length === 2 && JSON.stringify(unsealAudit).indexOf(SECRET_PHYSICIAN) < 0 && JSON.stringify(unsealAudit).indexOf(PASSENGER_CONTACT) < 0, "each template is audited once, with counts and no answer");
    assert(unsealAudit.every((entry) => entry.actorUserId === users.sysAdmin), "the audit rows name the user who ran it");

    const afterRun = await rawRows([onlyEmergency.id, roster.id, birthForm.id]);
    const again = await emergency.unsealEmergencyAnswers(prisma, { execute: true, actorUserId: users.sysAdmin });
    assert(again.templates.every((item) => item.submissionsMoved === 0) && JSON.stringify(await rawRows([onlyEmergency.id, roster.id, birthForm.id])) === JSON.stringify(afterRun), "a second run changes nothing");

    // Everyone who can see the form sees the answers; the other sealed answer stays Restricted; the CSV has the columns.
    const areaPlain = await submissions.getSubmissionForViewer(area, onlyEmergency.id);
    assert(areaPlain.answers.physician_name === SECRET_PHYSICIAN && areaPlain.answers.emergency_contact_phone === SECRET_PHONE, "an Area Coordinator now reads the physician and emergency answers");
    assert(areaPlain.restrictedKeys.join() === "activity" && !("activity" in areaPlain.answers), "the other sealed answer is still Restricted for an Area Coordinator");
    const areaList = await submissions.getSubmissionForViewer(area, roster.id);
    assert(areaList.answers.passenger_1_emergency_contact === PASSENGER_CONTACT && areaList.restrictedKeys.length === 0, "an Area Coordinator reads the passenger emergency contact");
    const planCsv = await csv.buildClubFormsCsv(eventAdmin, { templateKey: PASSENGERS });
    assert(planCsv.csv.includes(PASSENGER_CONTACT) && planCsv.csv.includes("Passenger 1 emergency contact"), "the CSV carries the passenger emergency contacts");
    const slipExport = await csv.buildClubFormsCsv(eventAdmin, { templateKey: SLIP });
    assert(slipExport.csv.includes(SECRET_PHYSICIAN) && slipExport.csv.includes("Physician's name") && !slipExport.csv.includes("Hike"), "the slip CSV carries the physician and emergency answers but not the sealed activity");

    // Put the shared rows back as the sync leaves them.
    await prisma.clubFormTemplate.update({ where: { key: SLIP }, data: { customizedAt: null, sensitiveFieldKeys: slipSeed.sensitiveFieldKeys } });
  }

  // 12. Outing permission slips (#1672) --------------------------------------
  {
    const outings = await import("../modules/club-forms/outings");
    const outingInput = {
      details: { activity: "Verify canoe trip", startDate: "2026-11-21", endDate: "", departureTime: "08:30", returnTime: "16:45", transportation: "Church van", cost: "$15", whatToBring: "Lunch", note: "" },
      questions: [
        { label: "Can your child swim?", type: "YES_NO", required: true, options: [] },
        { label: "T-shirt size", type: "CHOICE", required: false, options: ["Small", "Medium", "Large"] },
      ],
    };
    await templates.setClubFormTemplateEnabled(SLIP, false, users.admin);
    await expectCode(outings.createOuting(directorA, clubs.a, outingInput), "SLIP_TEMPLATE_OFF", "an outing can't be created while the slip is off");
    assert((await outings.getOutingSlipAvailability()).enabled === false, "the director's page can tell the slip is off");
    await templates.setClubFormTemplateEnabled(SLIP, true, users.admin);
    await expectCode(outings.createOuting(directorA, clubs.a, { ...outingInput, questions: [{ label: "Child's birth date", type: "TEXT", required: false, options: [] }] }), "VALIDATION_FAILED", "a birth-date question is refused");
    await expectCode(outings.createOuting(directorA, clubs.a, { ...outingInput, questions: [{ label: "Any medical conditions?", type: "YES_NO", required: false, options: [] }] }), "VALIDATION_FAILED", "a medical question is refused");
    assert(await prisma.clubFormOuting.count({ where: { organizationId: clubs.a } }) === 0, "a refused outing writes nothing");

    const created = await outings.createOuting(directorA, clubs.a, outingInput);
    const outingRow = await prisma.clubFormOuting.findUniqueOrThrow({ where: { id: created.outingId } });
    assert(outingRow.organizationId === clubs.a && outingRow.status === "OPEN" && outingRow.clubYear === clubYear, "the outing belongs to the club and year");
    await expectCode(outings.createOuting(directorB, clubs.a, outingInput), "FORBIDDEN", "another club's director can't create one for this club");
    await expectCode(outings.getOutingTracking(directorB, clubs.b, created.outingId), "OUTING_NOT_FOUND", "another club's outing id is not found");
    for (const viewer of [area, sysAdmin, eventAdmin]) {
      await expectCode(outings.getOutingTracking(viewer, clubs.a, created.outingId), "FORBIDDEN", "only the club's director and deputy manage an outing");
      await expectCode(outings.sendOuting(viewer, clubs.a, created.outingId, { memberIds: [rileyRow.id] }), "FORBIDDEN", "only the club's director and deputy send an outing");
    }

    // A member with no parent email is reported, not sent; with one, the family gets its own link.
    const none = await outings.sendOuting(directorA, clubs.a, created.outingId, { memberIds: [rileyRow.id] });
    assert(none.sent === 0 && none.results[0].outcome === "NO_PARENT_EMAIL", "a member with no parent email on the roster is skipped");
    await prisma.clubRosterGuardian.create({ data: { rosterMemberId: rileyRow.id, position: 1, name: "Pat Verify", relationship: "Parent", email: `Outing.Parent@${emailDomain}` } });
    const sent = await outings.sendOuting(directorA, clubs.a, created.outingId, { memberIds: [rileyRow.id, otherClubRow.id] });
    assert(sent.sent === 1 && sent.results.find((row) => row.memberId === otherClubRow.id)?.outcome === "NOT_FOUND", "the other club's member is not found");
    // Parent first, then an emergency contact (#2058): who can be sent a slip, as a yes or no per member. Read-only, and cleaned up here.
    const choiceSpecs = [
      { key: "pa", name: "ParentOnly", parent: `Parent.Only@${emailDomain}`, emergency: null },
      { key: "pb", name: "EmergencyOnly", parent: null, emergency: `Emergency.Only@${emailDomain}` },
      { key: "pc", name: "NeitherOne", parent: "not an email", emergency: "" },
    ];
    for (const spec of choiceSpecs) {
      await prisma.person.create({ data: { id: `${P}_${spec.key}`, firstName: spec.name, lastName: "Verify" } });
      const row = await prisma.clubRosterMember.create({ data: { organizationId: clubs.a, clubYear, personId: `${P}_${spec.key}`, attendeeType: "YOUTH", role: "Pathfinder", source: "DIRECTOR" } });
      if (spec.parent) await prisma.clubRosterParent.create({ data: { rosterMemberId: row.id, position: 1, name: "Parent Verify", email: spec.parent } });
      if (spec.emergency) await prisma.clubRosterGuardian.create({ data: { rosterMemberId: row.id, position: 1, name: "Emergency Verify", email: spec.emergency } });
    }
    const choices = await outings.listOutingRosterChoices(directorA, clubs.a, created.outingId);
    const hasEmail = (name: string) => choices.find((choice) => choice.name.includes(name))?.hasParentEmail;
    assert(hasEmail("ParentOnly") === true && hasEmail("EmergencyOnly") === true && hasEmail("NeitherOne") === false, "a parent email or an emergency contact email makes a member sendable, and neither does not");
    await prisma.clubRosterMember.deleteMany({ where: { organizationId: clubs.a, personId: { in: choiceSpecs.map((spec) => `${P}_${spec.key}`) } } });
    await prisma.person.deleteMany({ where: { id: { in: choiceSpecs.map((spec) => `${P}_${spec.key}`) } } });
    const outingLink = await prisma.clubFormLink.findFirstOrThrow({ where: { outingId: created.outingId } });
    assert(outingLink.organizationId === clubs.a && outingLink.rosterMemberId === rileyRow.id && outingLink.recipientEmail === `outing.parent@${emailDomain}`, "the link is the family's own, to the roster's parent email");
    assert((await outings.sendOuting(directorA, clubs.a, created.outingId, { memberIds: [rileyRow.id] })).results[0].outcome === "ALREADY_SENT", "a live link is not sent twice without Resend");
    assert(!(await links.listClubFormLinks(directorA, clubs.a)).some((row) => row.id === outingLink.id), "an outing's links are not in the ordinary private links list");

    const outingMessage = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: outingLink.messageId! } });
    assert(outingMessage.recipientEmail === `outing.parent@${emailDomain}` && outingMessage.bodyTextSnapshot.includes("Verify canoe trip"), "one email goes to the one family and names the outing");
    const outingPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: outingLink.messageId!, bodyText: outingMessage.bodyTextSnapshot, now });
    const outingToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(outingPrepared.bodyText)![1];

    // The parent's page: the details are read-only text, the slip's own sections are untouched, the club's questions are asked.
    const parentView = await links.resolveClubFormLinkForFill(outingToken);
    assert(parentView.outing?.detailRows.some((row) => row.value === "Verify canoe trip") === true, "the parent sees the outing's details");
    const parentKeys = parentView.form.definition.sections.flatMap((section) => section.fields.map((field) => field.key));
    assert(!["activity", "activity_date", "ride_with"].some((key) => parentKeys.includes(key)), "the parent has no field to type the three details");
    assert(parentKeys.includes("outing_q_1") && parentKeys.includes("outing_q_2") && parentKeys.includes("emergency_contact_phone") && parentKeys.includes("parent_signature"), "the club's questions and the slip's required fields are asked");
    const parentAnswers: Record<string, unknown> = { ...slipAnswers };
    for (const key of ["activity", "activity_date", "ride_with", "physician_name"]) delete parentAnswers[key];
    await expectCode(links.submitClubFormViaLink(outingToken, { ...parentAnswers, emergency_contact_phone: "" }), "VALIDATION_FAILED", "the slip's required sections are still required");
    await expectCode(links.submitClubFormViaLink(outingToken, { ...parentAnswers, outing_q_2: "Medium" }), "VALIDATION_FAILED", "the club's required question is still required");
    await links.submitClubFormViaLink(outingToken, { ...parentAnswers, outing_q_1: "Yes", outing_q_2: "Medium", activity: "Something else", ride_with: "A stranger" });
    const outingSubmission = await prisma.clubFormSubmission.findFirstOrThrow({ where: { linkId: outingLink.id } });
    const storedAnswers = outingSubmission.answers as Record<string, unknown>;
    assert(storedAnswers.activity === "Verify canoe trip" && storedAnswers.activity_date === "2026-11-21" && storedAnswers.ride_with === "Church van", "the three details are the outing's, not the parent's");
    assert(storedAnswers.outing_q_1 === "Yes" && storedAnswers.outing_q_2 === "Medium", "the club's answers are kept");

    // Who has signed, what an Area Coordinator and the director read, and resend after a signature.
    const tracking = await outings.getOutingTracking(directorA, clubs.a, created.outingId);
    assert(tracking.counts.SIGNED === 1 && tracking.members[0].state === "SIGNED" && tracking.members[0].submissionId === outingSubmission.id, "the tracking list shows the family as signed");
    assert(!JSON.stringify(tracking).includes(emailDomain), "the tracking data holds no email address");
    assert((await outings.sendOuting(directorA, clubs.a, created.outingId, { memberIds: [rileyRow.id], resend: true })).results[0].outcome === "ALREADY_SIGNED", "a signed family is never sent again");
    const areaView = await submissions.getSubmissionForViewer(area, outingSubmission.id);
    assert(areaView.template.definition.sections.some((section) => section.id === "sec_outing_questions") && areaView.answers.outing_q_1 === "Yes", "an Area Coordinator reads the signed slip with the club's questions");
    assert((await outings.listOutings(directorA, clubs.a)).find((row) => row.id === created.outingId)?.counts.SIGNED === 1, "the Forms tab list counts the signed slip");

    // Copy, then close: a close withdraws every link still open, and signed slips stay.
    const copy = await outings.getOutingForCopy(directorA, clubs.a, created.outingId);
    assert(copy.details.startDate === "" && copy.questions.length === 2, "a copy keeps the details and questions and leaves the dates empty");
    const second = await outings.createOuting(directorA, clubs.a, { ...outingInput, details: { ...outingInput.details, activity: "Verify campout" } });
    const secondSent = await outings.sendOuting(directorA, clubs.a, second.outingId, { memberIds: [rileyRow.id] });
    assert(secondSent.sent === 1, "a second outing can be sent to the same member");
    const secondLink = await prisma.clubFormLink.findFirstOrThrow({ where: { outingId: second.outingId } });
    const secondMessage = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: secondLink.messageId! } });
    const secondPrepared = await linkEmail.prepareClubFormLinkBodyForDelivery({ messageId: secondLink.messageId!, bodyText: secondMessage.bodyTextSnapshot, now });
    const secondToken = /\/club-forms\/([A-Za-z0-9_-]+)/.exec(secondPrepared.bodyText)![1];
    assert((await outings.closeOuting(directorA, clubs.a, second.outingId)).closedLinks === 1, "closing withdraws the open link");
    await expectCode(links.resolveClubFormLinkForFill(secondToken), "LINK_UNAVAILABLE", "a closed outing's link can't be opened");
    await expectCode(links.submitClubFormViaLink(secondToken, { ...parentAnswers, outing_q_1: "Yes" }), "LINK_UNAVAILABLE", "a closed outing's link can't be submitted");
    await expectCode(outings.sendOuting(directorA, clubs.a, second.outingId, { memberIds: [rileyRow.id] }), "OUTING_CLOSED", "a closed outing sends nothing");
    assert(await prisma.clubFormSubmission.count({ where: { linkId: outingLink.id } }) === 1, "the signed slip stays after other outings close");
  }

  console.log("Club forms verification passed.");
}

main()
  .then(async () => {
    await cleanup();
    await prisma.$disconnect();
  })
  .catch(async (error) => {
    console.error(error);
    await cleanup().catch(() => undefined);
    await prisma.$disconnect();
    process.exit(1);
  });
