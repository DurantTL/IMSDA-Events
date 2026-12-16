import "server-only";

import { isActiveClubsAdministrator } from "@/modules/access/admin-roles";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { ClubFormError } from "@/modules/club-forms/errors";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { madeFormsLeaderOnly } from "@/modules/club-made-forms/access";
import { parseMadeFormInput, readStoredMadeForm, type MadeFormInput } from "@/modules/club-made-forms/domain";

/**
 * The conference's sample club-made forms (#2099). System administrators and Clubs Administrators manage them; every club's director and deputy
 * can start a draft from an active one (`startMadeFormFromSample` in copy.ts). A sample has no link to any club, and
 * the same validation as a club's own form applies on save. Audit rows hold ids and counts only.
 */

const NOT_FOUND = () => new ClubFormError("MADE_FORM_SAMPLE_NOT_FOUND", "That sample could not be found.");

export type SampleAdmin = { id: string; globalRole?: string | null };

/** Checked again inside every management function: a system administrator or an active Clubs Administrator (Caleb, 2026-12-15). */
async function sampleAdministratorOnly(admin: SampleAdmin) {
  if (admin.globalRole !== "SYSTEM_ADMIN" && !(await isActiveClubsAdministrator(admin.id))) {
    throw new ClubFormError("FORBIDDEN", "Clubs Administrator or system administrator access is required to manage sample forms.");
  }
  return admin;
}

const sampleSelect = { id: true, name: true, note: true, questions: true, isActive: true, sortOrder: true, updatedAt: true } as const;

/** What a club's director sees: active samples only, in order, with a question count. */
export async function listActiveMadeFormSamples(viewer: ClubFormsViewer, organizationId: string) {
  madeFormsLeaderOnly(viewer, organizationId);
  const rows = await getPrisma().clubMadeFormSample.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], take: 50, select: sampleSelect });
  return rows.flatMap((row) => {
    const form = readStoredMadeForm(row);
    return form ? [{ id: row.id, name: form.name, note: form.note, questionCount: form.questions.length }] : [];
  });
}

export async function listMadeFormSamplesForAdmin(admin: SampleAdmin) {
  await sampleAdministratorOnly(admin);
  const rows = await getPrisma().clubMadeFormSample.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], take: 100, select: sampleSelect });
  return rows.map((row) => {
    const form = readStoredMadeForm(row);
    return { id: row.id, name: row.name, isActive: row.isActive, questionCount: form?.questions.length ?? 0, usable: form !== null, updatedAt: row.updatedAt.toISOString() };
  });
}

export type MadeFormSampleRow = Awaited<ReturnType<typeof listMadeFormSamplesForAdmin>>[number];

export async function getMadeFormSampleForEdit(admin: SampleAdmin, sampleId: string): Promise<{ id: string; isActive: boolean; form: MadeFormInput | null; name: string }> {
  await sampleAdministratorOnly(admin);
  const row = await getPrisma().clubMadeFormSample.findUnique({ where: { id: sampleId }, select: sampleSelect });
  if (!row) throw NOT_FOUND();
  return { id: row.id, isActive: row.isActive, name: row.name, form: readStoredMadeForm(row) };
}

export async function createMadeFormSample(admin: SampleAdmin, rawInput: unknown) {
  await sampleAdministratorOnly(admin);
  const input = parseMadeFormInput(rawInput);
  return getPrisma().$transaction(async (tx) => {
    const last = await tx.clubMadeFormSample.aggregate({ _max: { sortOrder: true } });
    const sample = await tx.clubMadeFormSample.create({
      data: { name: input.name, note: input.note, questions: input.questions, sortOrder: (last._max.sortOrder ?? 0) + 10, updatedByUserId: admin.id },
      select: { id: true },
    });
    await writeAuditLog({
      actorUserId: admin.id,
      action: "CLUB_MADE_FORM_SAMPLE_CREATED",
      entityType: "ClubMadeFormSample",
      entityId: sample.id,
      summary: "Added a sample club-made form.",
      metadata: { questionCount: input.questions.length },
    }, tx);
    return { sampleId: sample.id };
  });
}

export async function updateMadeFormSample(admin: SampleAdmin, sampleId: string, rawInput: unknown) {
  await sampleAdministratorOnly(admin);
  const input = parseMadeFormInput(rawInput);
  return getPrisma().$transaction(async (tx) => {
    const updated = await tx.clubMadeFormSample.updateMany({ where: { id: sampleId }, data: { name: input.name, note: input.note, questions: input.questions, updatedByUserId: admin.id } });
    if (updated.count === 0) throw NOT_FOUND();
    await writeAuditLog({
      actorUserId: admin.id,
      action: "CLUB_MADE_FORM_SAMPLE_UPDATED",
      entityType: "ClubMadeFormSample",
      entityId: sampleId,
      summary: "Saved a sample club-made form.",
      metadata: { questionCount: input.questions.length },
    }, tx);
    return { sampleId };
  });
}

/** Hides a sample from clubs, or shows it again. Drafts already started from it are not touched. */
export async function setMadeFormSampleActive(admin: SampleAdmin, sampleId: string, isActive: boolean) {
  await sampleAdministratorOnly(admin);
  return getPrisma().$transaction(async (tx) => {
    const updated = await tx.clubMadeFormSample.updateMany({ where: { id: sampleId }, data: { isActive, updatedByUserId: admin.id } });
    if (updated.count === 0) throw NOT_FOUND();
    await writeAuditLog({
      actorUserId: admin.id,
      action: isActive ? "CLUB_MADE_FORM_SAMPLE_SHOWN" : "CLUB_MADE_FORM_SAMPLE_HIDDEN",
      entityType: "ClubMadeFormSample",
      entityId: sampleId,
      summary: isActive ? "Showed a sample club-made form to clubs." : "Hid a sample club-made form from clubs.",
      metadata: {},
    }, tx);
    return { isActive };
  });
}

/** Deletes a sample. Forms clubs started from it are their own rows and stay. */
export async function deleteMadeFormSample(admin: SampleAdmin, sampleId: string) {
  await sampleAdministratorOnly(admin);
  return getPrisma().$transaction(async (tx) => {
    const deleted = await tx.clubMadeFormSample.deleteMany({ where: { id: sampleId } });
    if (deleted.count === 0) throw NOT_FOUND();
    await writeAuditLog({
      actorUserId: admin.id,
      action: "CLUB_MADE_FORM_SAMPLE_DELETED",
      entityType: "ClubMadeFormSample",
      entityId: sampleId,
      summary: "Deleted a sample club-made form.",
      metadata: {},
    }, tx);
    return { sampleId };
  });
}
