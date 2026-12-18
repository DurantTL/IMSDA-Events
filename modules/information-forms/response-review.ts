import "server-only";

import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import type { InformationFormTarget } from "@/modules/information-forms/domain";
import { InformationFormError } from "@/modules/information-forms/errors";
import { assertFormInTarget } from "@/modules/information-forms/responses";
import { newResponsesWhere, normalizeResponseNote, RESPONSE_NOTE_MAX_LENGTH } from "@/modules/information-forms/response-filters";

/**
 * Staff follow-up on a response (#2242): a handled tick and a short note. The body may carry either or both; the note
 * is plain text (the page escapes it) and its length is counted after it is tidied.
 */
export const responseReviewSchema = z.object({
  handled: z.boolean().optional(),
  note: z.string().max(RESPONSE_NOTE_MAX_LENGTH * 2, `The note can be at most ${RESPONSE_NOTE_MAX_LENGTH} characters.`).optional(),
}).strict().refine((body) => body.handled !== undefined || body.note !== undefined, { message: "Send handled, a note, or both." });

/**
 * Sets the handled tick and/or the note of one response of this form. The caller has already authorized the staff member
 * for this form's scope; a response of another form or scope is "not found". Ticking an already handled response keeps who
 * ticked it first; unticking clears both. Only ids and flags reach the audit log, never the note or any answer.
 */
export async function updateInformationFormResponseReview(target: InformationFormTarget, formId: string, responseId: string, actorUserId: string, body: unknown, now = new Date()) {
  const input = responseReviewSchema.parse(body);
  const note = input.note === undefined ? undefined : normalizeResponseNote(input.note);
  if (note !== undefined && note.length > RESPONSE_NOTE_MAX_LENGTH) throw new InformationFormError("INVALID_REQUEST", `The note can be at most ${RESPONSE_NOTE_MAX_LENGTH} characters.`);
  const prisma = getPrisma();
  await assertFormInTarget(target, formId);
  const response = await prisma.informationFormResponse.findFirst({ where: { id: responseId, formId }, select: { id: true, review: { select: { handledAt: true, note: true } } } });
  if (!response) throw new InformationFormError("RESPONSE_NOT_FOUND", "That response was not found.");
  const before = response.review;
  const data: { handledAt?: Date | null; handledByUserId?: string | null; note?: string; noteUpdatedAt?: Date; noteUpdatedByUserId?: string } = {};
  if (input.handled === true && !before?.handledAt) Object.assign(data, { handledAt: now, handledByUserId: actorUserId });
  if (input.handled === false && before?.handledAt) Object.assign(data, { handledAt: null, handledByUserId: null });
  const noteChanged = note !== undefined && note !== (before?.note ?? "");
  if (noteChanged) Object.assign(data, { note, noteUpdatedAt: now, noteUpdatedByUserId: actorUserId });
  const handledChanged = "handledAt" in data;
  if (!handledChanged && !noteChanged) return { changed: false };
  const write = () => prisma.informationFormResponseReview.upsert({ where: { responseId }, create: { responseId, ...data }, update: data });
  // Two people saving the first review of one response at once: the loser retries as an update.
  await write().catch((error: unknown) => {
    if (typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002") return write();
    throw error;
  });
  await writeAuditLog({
    ...(target.scope === "EVENT" ? { eventId: target.eventId } : {}),
    actorUserId, action: "INFORMATION_FORM_RESPONSE_REVIEWED", entityType: "InformationFormResponse", entityId: responseId,
    summary: "Updated the follow-up on a form response.",
    metadata: {
      formId, responseId, scope: target.scope,
      ...(handledChanged ? { handled: data.handledAt !== null } : {}),
      ...(noteChanged ? { noteChanged: true, noteCleared: note === "" } : {}),
      productionWrite: false,
    },
  });
  return { changed: true };
}

/**
 * How many responses of each form came in since this staff member last opened its responses (#2242). A form they have
 * never opened counts all its responses. Counts only; no answer is read.
 */
export async function countNewResponses(userId: string, formIds: readonly string[]): Promise<Map<string, number>> {
  if (formIds.length === 0) return new Map();
  const prisma = getPrisma();
  const views = await prisma.informationFormResponseView.findMany({ where: { userId, formId: { in: [...formIds] } }, select: { formId: true, lastViewedAt: true } });
  const viewedAt = new Map(views.map((view) => [view.formId, view.lastViewedAt]));
  const counts = await Promise.all(formIds.map((formId) => prisma.informationFormResponse.count({ where: newResponsesWhere(formId, viewedAt.get(formId) ?? null) })));
  return new Map(formIds.map((formId, index) => [formId, counts[index]!]));
}

/** Records that this staff member opened the form's responses now. Call it after the new count has been worked out. */
export async function recordResponsesViewed(formId: string, userId: string, now = new Date()) {
  await getPrisma().informationFormResponseView.upsert({
    where: { formId_userId: { formId, userId } },
    create: { formId, userId, lastViewedAt: now },
    update: { lastViewedAt: now },
  });
}
