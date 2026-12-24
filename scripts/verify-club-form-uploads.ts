/**
 * Proves files on conference club forms (#2361) against a real PostgreSQL database and a temporary asset folder:
 * a file is stored only with its form, a refused submit leaves no file or row, only the club's director and a system
 * administrator can list or open it, and deleting the form, ending the club year and anonymizing the person remove
 * both the row and the stored file. Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:club-form-uploads
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";

loadEnvConfig(process.cwd());
process.env.SECRET_ENCRYPTION_KEY ||= "verify-club-forms-synthetic-key-not-a-secret";

const prisma = new PrismaClient();
const P = "cfu2361";
const CLUB = `${P}_club`;
const ADMIN = `${P}_admin`;
const ACCOUNT = `${P}_account`;
const PERSON = `${P}_person`;
const MEMBER = `${P}_member`;
const OTHER_CLUB = `${P}_club2`;
const TEMPLATE_KEY = "cfu2361_travel_paperwork";
const PDF = new TextEncoder().encode("%PDF-1.4\nsynthetic\n");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}
async function expectCode(promise: Promise<unknown>, code: string, message: string) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  assert((error as { code?: string } | null)?.code === code, `${message}: expected ${code}, got ${String(error)}`);
}

async function cleanup() {
  await prisma.healthSnapshotHold.deleteMany({ where: { personId: PERSON } });
  await prisma.clubFormUpload.deleteMany({ where: { organizationId: OTHER_CLUB } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: OTHER_CLUB } });
  await prisma.organization.deleteMany({ where: { id: OTHER_CLUB } });
  await prisma.clubFormUpload.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormLink.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormTemplate.deleteMany({ where: { key: TEMPLATE_KEY } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: ADMIN }, { entityType: "ClubFormUpload" }] } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: CLUB } });
  await prisma.person.deleteMany({ where: { id: { in: [PERSON, `${P}_person2`] } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: ACCOUNT } });
  await prisma.user.deleteMany({ where: { id: ADMIN } });
  await prisma.organization.deleteMany({ where: { id: CLUB } });
}

async function main() {
  const assetDir = await mkdtemp(path.join(tmpdir(), "cfu2361-"));
  process.env.ASSET_STORAGE_DIR = assetDir;
  const submissions = await import("../modules/club-forms/submissions");
  const links = await import("../modules/club-forms/links");
  const files = await import("../modules/club-forms/files");
  const { hashOpaqueToken } = await import("../modules/access/tokens");
  const { clubYearFor } = await import("../modules/club-rosters/domain");
  type Viewer = import("../modules/club-forms/domain").ClubFormsViewer;

  const storedFiles = () => readdir(path.join(assetDir, "club-form-uploads", CLUB)).then((list) => list.length, () => 0);
  const rows = () => prisma.clubFormUpload.count({ where: { organizationId: CLUB } });
  const director: Viewer = { kind: "CLUB_LEADER", organizationId: CLUB, actor: { kind: "ATTENDEE", accountId: ACCOUNT } };
  const eventAdmin: Viewer = { kind: "STAFF", userId: ADMIN, systemAdmin: false, clubsAdministrator: false, sensitiveAnswers: true };
  const systemAdmin: Viewer = { kind: "STAFF", userId: ADMIN, systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
  const upload = { fieldKey: "signed_form", bytes: PDF, claimedType: "application/pdf", fileName: "signed form.pdf" };

  await cleanup();
  try {
    await prisma.organization.create({ data: { id: CLUB, name: "Verify Uploads Club", normalizedName: `${P} verify uploads club`, type: "CLUB" } });
    await prisma.user.create({ data: { id: ADMIN, email: `${ADMIN}@uploads.example.test`, displayName: "Verify Admin" } });
    await prisma.attendeeAccount.create({ data: { id: ACCOUNT, email: `${ACCOUNT}@uploads.example.test`, displayName: "Verify Director" } });
    await prisma.person.create({ data: { id: PERSON, firstName: "Riley", lastName: "Verify" } });
    await prisma.clubRosterMember.create({ data: { id: MEMBER, organizationId: CLUB, personId: PERSON, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH", source: "DIRECTOR" } });
    const template = await prisma.clubFormTemplate.create({
      data: {
        key: TEMPLATE_KEY, name: "Travel paperwork", description: "", version: 1, enabled: true, customizedAt: new Date(), fillMode: "CLUB",
        definition: { title: "Travel paperwork", description: "", confirmationMessage: "Thank you.", sections: [{ id: "section_main", title: "Details", description: "", fields: [
          { id: "field_name", key: "full_name", label: "Full name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
          { id: "field_birth", key: "birth_date", label: "Birth date", helpText: "", type: "DATE", scope: "REGISTRATION", required: false, options: [] },
          { id: "field_file", key: "signed_form", label: "Signed travel letter", helpText: "", type: "FILE", scope: "REGISTRATION", required: false, options: [] },
        ] }] },
        sectionNotes: {}, sensitiveFieldKeys: [], birthDateFieldKeys: ["birth_date"], staffOnlyFieldKeys: [],
        rosterMapping: { enabled: true, rosterType: "YOUTH", fields: { fullName: "full_name", birthDate: "birth_date" }, guardians: [] },
      },
    });
    const save = (input: { submissionId?: string; answers?: Record<string, unknown>; submit: boolean; removeFileIds?: string[] }, withFiles = [upload]) => submissions.saveClubFormSubmission(
      director,
      { organizationId: CLUB, templateKey: TEMPLATE_KEY, rosterMemberId: MEMBER, answers: { full_name: "Riley Verify" }, ...input },
      new Date(),
      withFiles,
    );

    await expectCode(save({ submit: true, answers: {} }), "VALIDATION_FAILED", "a missing answer refuses the submit");
    assert(await rows() === 0 && await storedFiles() === 0, "a refused submit leaves no row or file");

    const draft = await save({ submit: false });
    assert(await rows() === 1 && await storedFiles() === 1, "the draft keeps its file");
    await expectCode(save({ submissionId: draft.id, submit: false }, [upload, upload, upload]), "VALIDATION_FAILED", "a fourth file is refused");
    assert(await rows() === 1 && await storedFiles() === 1, "the refused save left nothing");

    const own = await submissions.getSubmissionForViewer(director, draft.id);
    assert(own.files.length === 1 && !own.filesRestricted, "the director sees the file");
    await save({ submissionId: draft.id, submit: true, removeFileIds: [own.files[0]!.id] });
    assert(await rows() === 1 && await storedFiles() === 1, "the removed file is deleted and the new one kept");

    const staffView = await submissions.getSubmissionForViewer(eventAdmin, draft.id);
    assert(staffView.files.length === 0 && staffView.filesRestricted, "an Event Admin sees Restricted, not the file");
    const adminView = await submissions.getSubmissionForViewer(systemAdmin, draft.id);
    const fileId = adminView.files[0]!.id;
    await expectCode(files.issueClubFormFileAccess(eventAdmin, fileId), "FORBIDDEN", "an Event Admin can't get a link");
    const { token } = await files.issueClubFormFileAccess(director, fileId);
    const response = await files.readClubFormFile(director, fileId, token);
    assert(response.status === 200 && response.headers.get("content-disposition")?.startsWith("attachment"), "the director downloads it as an attachment");
    await expectCode(files.issueClubFormFileAccess({ ...director, organizationId: `${P}_other` } as Viewer, fileId), "FILE_NOT_FOUND", "another club finds nothing");

    await links.deleteClubFormSubmission(director, CLUB, draft.id);
    assert(await rows() === 0 && await storedFiles() === 0, "deleting the form deletes its file");

    // A private link: the file is saved with the submission, and a second use of the link leaves nothing behind.
    const linkToken = "v".repeat(40);
    await prisma.clubFormLink.create({ data: { templateId: template.id, organizationId: CLUB, clubYear: clubYearFor(new Date()), recipientEmail: "family@uploads.example.test", expiresAt: new Date(Date.now() + 86_400_000), tokenHash: hashOpaqueToken(linkToken), createdByAccountId: ACCOUNT } });
    await links.submitClubFormViaLink(linkToken, { full_name: "Riley Verify" }, new Date(), [upload]);
    await expectCode(links.submitClubFormViaLink(linkToken, { full_name: "Riley Verify" }, new Date(), [upload]), "LINK_UNAVAILABLE", "a used link is refused");
    assert(await rows() === 1 && await storedFiles() === 1, "one file for one submission");

    assert((await files.deleteExpiredClubFormFiles()).deleted === 0, "this year's file is kept");
    const nextYear = new Date(Date.UTC(new Date().getUTCFullYear() + 2, 0, 1));
    assert((await files.deleteExpiredClubFormFiles(nextYear)).deleted === 1, "the sweep deletes a file after its club year");
    assert(await rows() === 0 && await storedFiles() === 0, "nothing is left after the sweep");

    await save({ submit: true });
    const anonymize = (id: string, on = true) => prisma.person.update({ where: { id }, data: { anonymizedAt: on ? new Date() : null } });
    await anonymize(PERSON);
    const removed = await files.removeClubFormFilesForPerson(PERSON, ADMIN);
    assert(removed?.deleted === 1 && await rows() === 0 && await storedFiles() === 0, "anonymizing the person deletes the files on their forms");
    await anonymize(PERSON, false);

    // Who fills it in is read from the stored choice, on the private link and on the edit page.
    const openLink = async (token: string) => prisma.clubFormLink.create({ data: { templateId: template.id, organizationId: CLUB, clubYear: clubYearFor(new Date()), recipientEmail: "family@uploads.example.test", expiresAt: new Date(Date.now() + 86_400_000), tokenHash: hashOpaqueToken(token), createdByAccountId: ACCOUNT } });
    const editDraft = await save({ submit: false }, []);
    for (const [fillMode, takes] of [["OPEN_APPLICATION", false], ["CLUB", true]] as const) {
      await prisma.clubFormTemplate.update({ where: { id: template.id }, data: { fillMode } });
      const shown = await submissions.getSubmissionForViewer(director, editDraft.id, "EDIT");
      assert(shown.template.fillMode === fillMode, "the edit page gets the stored choice");
      const definition = await files.fileFillDefinition(director, CLUB, shown.template, shown.template.definition);
      assert(definition.sections.some((section) => section.fields.some((field) => field.type === "FILE")) === takes, `the edit page asks for a file only when the form takes one (${fillMode})`);
      const token = fillMode.padEnd(40, "x");
      await openLink(token);
      const submit = links.submitClubFormViaLink(token, { full_name: "Riley Verify" }, new Date(), [upload]);
      if (takes) await submit;
      else await expectCode(submit, "VALIDATION_FAILED", "the link refuses files for an open application");
    }
    await prisma.clubFormUpload.deleteMany({ where: { organizationId: CLUB } });
    await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });

    // A legal hold on the person keeps their form and files, with no sensitive answers on the form.
    const nextYears = new Date(Date.UTC(new Date().getUTCFullYear() + 2, 0, 1));
    const held = await save({ submit: false });
    const heldFile = (await submissions.getSubmissionForViewer(director, held.id)).files[0]!.id;
    const hold = await prisma.healthSnapshotHold.create({ data: { scope: "PERSON", personId: PERSON, reason: "Synthetic check" } });
    await expectCode(save({ submissionId: held.id, submit: false, removeFileIds: [heldFile] }, []), "UNDER_LEGAL_HOLD", "a held file can't be removed from a draft");
    await expectCode(links.deleteClubFormSubmission(director, CLUB, held.id), "UNDER_LEGAL_HOLD", "a held form can't be deleted");
    await anonymize(PERSON);
    assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.keptOnHold === 1, "anonymization keeps a held file");
    await anonymize(PERSON, false);
    const unrelated = await submissions.saveClubFormSubmission(director, { organizationId: CLUB, templateKey: TEMPLATE_KEY, answers: { full_name: "Sam Verify" }, submit: false });
    await prisma.clubFormUpload.create({ data: { organizationId: CLUB, clubYear: "2000-2001", fieldKey: "signed_form", displayName: "old.pdf", contentType: "application/pdf", byteSize: 1, checksum: "x", storageKey: `club-form-uploads/${CLUB}/unheld.pdf`, submissionId: unrelated.id } });
    await prisma.clubFormUpload.updateMany({ where: { id: heldFile }, data: { id: `0_${P}_held` } });
    assert((await files.deleteExpiredClubFormFiles(nextYears, 1)).deleted === 1, "held files never fill up the sweep's batch");
    await prisma.clubFormUpload.updateMany({ where: { organizationId: CLUB }, data: { submissionId: null } });
    assert((await files.purgeOrphanedClubFormFiles()).deleted === 0 && await rows() === 1, "a held file without a form is kept");
    await prisma.healthSnapshotHold.update({ where: { id: hold.id }, data: { liftedAt: new Date() } });
    assert((await files.purgeOrphanedClubFormFiles()).deleted === 1 && await rows() === 0, "it goes once the hold is lifted");
    await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });

    // Added to the roster after upload, then removed or transferred: the files still know the person.
    const rosterAdd = await import("../modules/club-forms/roster-add");
    const rosters = await import("../modules/club-rosters/repository");
    await prisma.organization.create({ data: { id: OTHER_CLUB, name: "Verify Uploads Club Two", normalizedName: `${P} verify uploads club two`, type: "CLUB" } });
    await prisma.clubRosterMember.create({ data: { id: `${MEMBER}_other`, organizationId: OTHER_CLUB, personId: PERSON, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH", source: "DIRECTOR" } });
    await prisma.clubRosterMember.delete({ where: { id: MEMBER } });
    for (const how of ["removed", "transferred"] as const) {
      const memberId = `${MEMBER}_${how}`;
      await prisma.clubRosterMember.create({ data: { id: memberId, organizationId: CLUB, personId: PERSON, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH", source: "DIRECTOR" } });
      const form = await submissions.saveClubFormSubmission(director, { organizationId: CLUB, templateKey: TEMPLATE_KEY, answers: { full_name: "Riley Verify" }, submit: true }, new Date(), [upload]);
      await rosterAdd.confirmAddToRoster(director, { action: "LINK", organizationId: CLUB, submissionId: form.id, memberId });
      assert((await prisma.clubFormUpload.findFirstOrThrow({ where: { submissionId: form.id } })).personIds.includes(PERSON), "adding to the roster stores the person on the file");
      // A transfer erases the sending row with the same call.
      if (how === "removed") await rosters.removeRosterMember(CLUB, memberId, { accountId: ACCOUNT });
      else await prisma.$transaction((tx) => rosters.eraseRosterRow(tx, memberId, new Date()));
      assert((await prisma.clubRosterMember.findUniqueOrThrow({ where: { id: memberId } })).personId === null, `the ${how} row no longer names the person`);
      const block = await prisma.healthSnapshotHold.create({ data: { scope: "PERSON", personId: PERSON, reason: "Synthetic check" } });
      await expectCode(links.deleteClubFormSubmission(director, CLUB, form.id), "UNDER_LEGAL_HOLD", `a hold still covers a ${how} member's form`);
      await anonymize(PERSON);
      assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.keptOnHold === 1, `a hold still keeps a ${how} member's file`);
      await prisma.healthSnapshotHold.delete({ where: { id: block.id } });
      assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.deleted === 1 && await rows() === 0, `anonymization finds a ${how} member's file`);
      await anonymize(PERSON, false);
      await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });
    }

    // A draft saved for one person by mistake and then moved to another: the file is the second person's.
    const SECOND = `${P}_person2`;
    await prisma.person.create({ data: { id: SECOND, firstName: "Sam", lastName: "Verify" } });
    for (const [id, personId] of [[`${MEMBER}_first`, PERSON], [`${MEMBER}_second`, SECOND]] as const) {
      await prisma.clubRosterMember.create({ data: { id, organizationId: CLUB, personId, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH", source: "DIRECTOR" } });
    }
    const forMember = (rosterMemberId: string, submissionId?: string, withFiles = [upload]) => submissions.saveClubFormSubmission(director, { organizationId: CLUB, templateKey: TEMPLATE_KEY, submissionId, rosterMemberId, answers: { full_name: "Verify" }, submit: false }, new Date(), withFiles);
    const moved = await forMember(`${MEMBER}_first`);
    await forMember(`${MEMBER}_second`, moved.id, []);
    const idsOf = async () => (await prisma.clubFormUpload.findFirstOrThrow({ where: { submissionId: moved.id } })).personIds.sort();
    assert((await idsOf()).join() === [PERSON, SECOND].sort().join(), "both people are on the file");
    await anonymize(PERSON);
    assert((await files.deleteExpiredClubFormFiles()).deleted === 0 && await rows() === 1, "the sweep keeps the second person's file");
    assert((await idsOf()).join() === SECOND, "the anonymized person's id comes off");
    assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.deleted === 0, "removal keeps it too");
    // Both ids again, and the form's link cleared as a roster removal does.
    await prisma.clubFormUpload.updateMany({ where: { submissionId: moved.id }, data: { personIds: [PERSON, SECOND] } });
    await prisma.clubRosterMember.update({ where: { id: `${MEMBER}_second` }, data: { personId: null } });
    assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.deleted === 0 && (await files.deleteExpiredClubFormFiles()).deleted === 0 && await rows() === 1, "a file with someone not anonymized is never deleted");
    await anonymize(SECOND);
    assert((await files.removeClubFormFilesForPerson(SECOND, ADMIN))?.deleted === 1 && await rows() === 0, "it goes once everyone on it is anonymized");

    // An id whose Person record has been deleted does not keep an anonymized person's file.
    await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });
    await anonymize(PERSON, false);
    await prisma.clubRosterMember.deleteMany({ where: { organizationId: CLUB } });
    await prisma.clubRosterMember.create({ data: { id: MEMBER, organizationId: CLUB, personId: PERSON, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH", source: "DIRECTOR" } });
    await save({ submit: true });
    await prisma.clubFormUpload.updateMany({ where: { organizationId: CLUB }, data: { personIds: [PERSON, `${P}_deleted_person`] } });
    await anonymize(PERSON);
    assert((await files.removeClubFormFilesForPerson(PERSON, ADMIN))?.deleted === 1 && await rows() === 0, "a deleted person's id does not keep the file");

    console.log("Club form uploads: all checks passed.");
  } finally {
    await cleanup();
    await prisma.$disconnect();
    await rm(assetDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
