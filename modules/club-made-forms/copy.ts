import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { viewerAuditFields, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { madeFormsLeaderOnly, type MadeFormsViewer } from "@/modules/club-made-forms/access";
import { parseMadeFormInput, readStoredMadeForm, type MadeFormInput } from "@/modules/club-made-forms/domain";

/**
 * Copy a club-made form, and start one from a conference sample (#2099). Both make a new DRAFT that belongs to the club
 * alone: the name, note and questions are copied as they are today, and nothing else (no links, replies or alert
 * addresses). Editing the source or the sample afterwards never changes the copy. Same viewer rules as every other
 * club-made form function: the club's own director or deputy on their own account.
 */

export const MADE_FORM_NAME_MAX = 80;
export const MADE_FORM_COPY_PREFIX = "Copy of ";

/** "Copy of <name>", cut to the name limit. */
export function madeFormCopyName(name: string) {
  return `${MADE_FORM_COPY_PREFIX}${name}`.slice(0, MADE_FORM_NAME_MAX).trim();
}

const NOT_COPYABLE = "This form can't be copied because it no longer meets the rules for club-made forms. Build a new form instead.";

async function activeClub(organizationId: string) {
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");
}

/** Re-checks a stored form against today's rules; a stored form that no longer passes is refused with a plain message. */
function revalidate(raw: unknown): MadeFormInput {
  try {
    return parseMadeFormInput(raw);
  } catch (error) {
    if (error instanceof ClubFormError && error.code === "VALIDATION_FAILED") throw new ClubFormError("MADE_FORM_NOT_COPYABLE", NOT_COPYABLE);
    throw error;
  }
}

async function createDraft(
  leader: MadeFormsViewer,
  organizationId: string,
  input: MadeFormInput,
  audit: { action: string; summary: string; metadata: Record<string, string | number> },
  now: Date,
) {
  return getPrisma().$transaction(async (tx) => {
    const form = await tx.clubMadeForm.create({
      data: { organizationId, clubYear: clubYearFor(now), name: input.name, note: input.note, questions: input.questions, ...(input.fee ? { fee: input.fee } : {}), createdByAccountId: leader.actor.accountId },
      select: { id: true },
    });
    const who = viewerAuditFields(leader);
    // Ids and counts only: no question text, name or address.
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: audit.action,
      entityType: "ClubMadeForm",
      entityId: form.id,
      summary: audit.summary,
      metadata: { ...who.metadata, organizationId, questionCount: input.questions.length, ...audit.metadata },
    }, tx);
    return { formId: form.id };
  });
}

/** Copies one of the club's own forms (any status, any club year) into a new draft. Another club's form is "not found". */
export async function copyMadeForm(viewer: ClubFormsViewer, organizationId: string, formId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  await activeClub(organizationId);
  // The club is part of the lookup, so another club's form is never found.
  const row = await getPrisma().clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { name: true, note: true, questions: true, fee: true } });
  const stored = row ? readStoredMadeForm(row) : null;
  if (!row) throw new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found.");
  if (!stored) throw new ClubFormError("MADE_FORM_NOT_COPYABLE", NOT_COPYABLE);
  const input = revalidate({ name: madeFormCopyName(stored.name), note: stored.note, questions: stored.questions, fee: stored.fee });
  return createDraft(leader, organizationId, input, {
    action: "CLUB_MADE_FORM_COPIED",
    summary: "Copied a club-made form into a new draft.",
    metadata: { sourceFormId: formId },
  }, now);
}

/** Starts a new draft from an active conference sample. A hidden or missing sample is "not found". */
export async function startMadeFormFromSample(viewer: ClubFormsViewer, organizationId: string, sampleId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  await activeClub(organizationId);
  const sample = await getPrisma().clubMadeFormSample.findFirst({ where: { id: sampleId, isActive: true }, select: { name: true, note: true, questions: true } });
  if (!sample) throw new ClubFormError("MADE_FORM_SAMPLE_NOT_FOUND", "That sample could not be found.");
  const input = revalidate({ name: sample.name, note: sample.note, questions: sample.questions });
  return createDraft(leader, organizationId, input, {
    action: "CLUB_MADE_FORM_STARTED_FROM_SAMPLE",
    summary: "Started a club-made form from a conference sample.",
    metadata: { sampleId },
  }, now);
}
