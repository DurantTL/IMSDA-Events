import { z } from "zod";
import { CLUB_FORM_FILL_MODES } from "@/modules/club-forms/definitions";
import { CLUB_FORM_REQUIREMENTS, REQUIRED_ROLE_TYPES } from "@/modules/club-forms/required-domain";
import { CLUB_FORM_LINK_MAX_DAYS, CLUB_FORM_LINK_MIN_DAYS, DELETION_REASON_MAX, DELETION_REASON_MIN } from "@/modules/club-forms/domain";
import { rosterMemberInputSchema } from "@/modules/club-rosters/schemas";

/** Answers are validated against the template's own definition; here they only need to be an object. */
const answers = z.record(z.string().max(80), z.unknown());

export const saveSubmissionSchema = z.object({
  templateKey: z.string().trim().min(1).max(80),
  submissionId: z.string().trim().min(1).max(80).optional(),
  rosterMemberId: z.string().trim().min(1).max(80).nullable().optional(),
  subjectName: z.string().trim().max(120).optional(),
  answers,
  submit: z.boolean(),
  removeFileIds: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
}).strict();

export const createLinkSchema = z.object({
  templateKey: z.string().trim().min(1).max(80),
  recipientEmail: z.email("Enter a valid email address.").max(160),
  subjectName: z.string().trim().max(120).optional(),
  rosterMemberId: z.string().trim().min(1).max(80).nullable().optional(),
  expiresInDays: z.number().int().min(CLUB_FORM_LINK_MIN_DAYS).max(CLUB_FORM_LINK_MAX_DAYS).optional(),
}).strict();

export const publicSubmitSchema = z.object({ answers }).strict();

/** The addresses are judged by `setClubFormAlertRecipients` against the stored list (#1193), so an old saved one is not held against a save. */
export const templateAlertRecipientsSchema = z.object({ emails: z.array(z.string().max(200)).max(50) }).strict();

export const templateEnabledSchema = z.object({ enabled: z.boolean() }).strict();

/**
 * Confirming "Add to roster" (#721). ADD carries the details the director
 * checked, validated by the roster's own schema (so its rules apply unchanged);
 * LINK names an existing member of the club. There is no club year: only the current one can be added to. Nothing else can ride along: the
 * schemas are strict, so no answer or health value has a field to travel in.
 */
export const rosterAddSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ADD"),
    member: rosterMemberInputSchema,
  }).strict(),
  z.object({
    action: z.literal("LINK"),
    memberId: z.string().trim().min(1).max(80),
  }).strict(),
]);

/** System administrators choose who fills a form in (#1229). */
export const templateFillModeSchema = z.object({ fillMode: z.enum(CLUB_FORM_FILL_MODES) }).strict();

/** System administrators and Clubs Administrators set whether a form is required (#1246). A per-member form needs at least one role. */
export const templateRequirementSchema = z.object({
  requirement: z.enum(CLUB_FORM_REQUIREMENTS),
  requiredRoles: z.array(z.enum(REQUIRED_ROLE_TYPES)).max(REQUIRED_ROLE_TYPES.length).default([]),
}).strict().refine((value) => value.requirement !== "PER_ROLE_MEMBER_YEAR" || value.requiredRoles.length > 0, {
  message: "Choose at least one role.",
  path: ["requiredRoles"],
});

/** System administrators close or reopen an open application for the current club year (#1229). */
export const openLinkClosedSchema = z.object({ closed: z.boolean() }).strict();

/** A director's reason for asking to delete a form with health answers. No answer belongs in it; it is shown to the Clubs Administrator. */
export const deletionRequestSchema = z.object({
  reason: z.string().trim().min(DELETION_REASON_MIN, `Give a reason of at least ${DELETION_REASON_MIN} characters.`).max(DELETION_REASON_MAX, `Keep the reason under ${DELETION_REASON_MAX} characters.`),
}).strict();

/** The Clubs Administrator's note when approving (optional) or declining (needed, so the director is told why). */
export const deletionDecisionSchema = z.object({ note: z.string().trim().max(DELETION_REASON_MAX, `Keep the note under ${DELETION_REASON_MAX} characters.`).default("") }).strict();
/** Declining also says whether the dialog said the note is emailed. A page opened before it did never sends this. */
export const deletionDeclineSchema = deletionDecisionSchema.extend({ emailReason: z.boolean().optional() }).strict();
