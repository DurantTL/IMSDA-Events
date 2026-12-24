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
  await prisma.clubFormUpload.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormSubmission.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormLink.deleteMany({ where: { organizationId: CLUB } });
  await prisma.clubFormTemplate.deleteMany({ where: { key: TEMPLATE_KEY } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: ADMIN }, { entityType: "ClubFormUpload" }] } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: CLUB } });
  await prisma.person.deleteMany({ where: { id: PERSON } });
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
          { id: "field_file", key: "signed_form", label: "Signed travel letter", helpText: "", type: "FILE", scope: "REGISTRATION", required: false, options: [] },
        ] }] },
        sectionNotes: {}, sensitiveFieldKeys: [], birthDateFieldKeys: [], staffOnlyFieldKeys: [],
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
    const removed = await files.removeClubFormFilesForPerson(PERSON, ADMIN);
    assert(removed?.deleted === 1 && await rows() === 0 && await storedFiles() === 0, "anonymizing the person deletes the files on their forms");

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
