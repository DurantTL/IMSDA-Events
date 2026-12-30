import "server-only";

import { ZodError, z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSecondStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { HonorInstructorError } from "@/modules/honors/instructor-repository";
import { BULK_MARK_ACTIONS } from "@/modules/honors/instructor-domain";
import { classChangeEmailChoices } from "@/modules/honors/class-change-domain";
import { YOUTH_SOCIAL_MESSAGE, mayUseSocialFeatures } from "@/modules/youth-accounts/social";

/**
 * The signed-in instructor, and only the person themselves: a staff member
 * switched into an attendee view (`via: "staff"`) never reads or marks a roster
 * as an instructor. Every instructor route starts here, and every query after
 * it starts from this account id: there is no account or class id in a request
 * body that could widen it.
 */
export async function requireInstructorAccount() {
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee") {
    throw new AccessDeniedError("Sign in with your own account to see your classes.", 401, "AUTHENTICATION_REQUIRED");
  }
  if (!mayUseSocialFeatures(account)) throw new AccessDeniedError(YOUTH_SOCIAL_MESSAGE, 403, "PERMISSION_DENIED");
  // Rosters hold young people's names: the same second step club roles pass applies here (#833).
  if (await attendeeSecondStepPending()) {
    throw new AccessDeniedError("Finish two-step sign-in to see your classes.", 403, "PERMISSION_DENIED");
  }
  return account;
}

export const instructorMarkSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(BULK_MARK_ACTIONS) }).strict(),
  z.object({
    action: z.literal("SET"),
    enrollmentId: z.string().min(1).max(100),
    attended: z.boolean().optional(),
    completed: z.boolean().optional(),
  }).strict().refine((value) => value.attended !== undefined || value.completed !== undefined, { message: "Choose attended or completed." }),
]);

const trackSelection = z.array(z.string().min(1).max(200)).max(50);
const hasSomethingToTeach = (value: { offeringIds: string[]; tracks?: string[] }) => value.offeringIds.length + (value.tracks?.length ?? 0) > 0;

const instructorEmail = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);

export const instructorInviteAllSchema = z.object({ instructorIds: z.array(z.string().min(1).max(100)).min(1).max(500) }).strict();

export const instructorEmailSchema = z.object({ email: instructorEmail }).strict();

export const instructorInviteSchema = z.object({
  rosterMemberId: z.string().min(1).max(100).optional(),
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  email: z.union([z.literal(""), instructorEmail]).optional(),
  withoutInvite: z.boolean().optional(),
  offeringIds: z.array(z.string().min(1).max(100)).max(50),
  tracks: trackSelection.optional(),
}).strict()
  .refine(hasSomethingToTeach, { message: "Choose at least one class or track." })
  .refine((value) => value.rosterMemberId || (value.firstName && value.lastName), { message: "Enter the instructor's first and last name." });

export const instructorClassEmailsSchema = z.object({ classChangeEmails: z.enum(classChangeEmailChoices) }).strict();

export const instructorClassesSchema = z.object({ offeringIds: z.array(z.string().min(1).max(100)).max(50), tracks: trackSelection.optional() })
  .strict()
  // Without `tracks` the stored ones are kept; the repository checks that something is left.
  .refine((value) => value.tracks === undefined ? value.offeringIds.length > 0 : hasSomethingToTeach(value), { message: "Choose at least one class or track." });

export function instructorApiError(error: unknown, action: string) {
  if (error instanceof ZodError) {
    return Response.json({ error: "INVALID_INSTRUCTOR_REQUEST", message: error.issues[0]?.message ?? "Check the details and try again." }, { status: 400 });
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof HonorInstructorError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  // Never log a body or a roster: they hold names of young people.
  logError(`${action} failed`, error);
  return Response.json({ error: "HONOR_INSTRUCTOR_FAILED", message: `${action} could not be completed.` }, { status: 500 });
}
