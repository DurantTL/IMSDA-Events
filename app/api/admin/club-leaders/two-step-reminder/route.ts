import { after } from "next/server";
import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubImportApiError } from "@/modules/club-imports/api-errors";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { CLUB_ROLE_VALUES } from "@/modules/system-admin/people-directory-model";
import { sendTwoStepReminders, TwoStepReminderError } from "@/modules/system-admin/two-step-reminders";

const reminderSchema = z.object({
  accountId: z.string().trim().min(1).max(40).optional(),
  clubId: z.string().trim().min(1).max(40).nullish(),
  role: z.enum(CLUB_ROLE_VALUES).nullish(),
}).strict();

/** An administrator presses "Email reminder" on Club leaders: the only way this reminder is sent. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const input = reminderSchema.parse(await request.json());
    const { sent, alreadyReminded, messageIds } = await sendTwoStepReminders(
      { accountId: input.accountId, clubId: input.clubId ?? null, role: input.role ?? null },
      actor.id,
    );
    if (messageIds.length > 0) {
      after(async () => {
        try {
          await processAccountEmailQueue({ messageIds, limit: messageIds.length });
        } catch (error) {
          logError("Two-step reminders were queued but not delivered after the response.", error, { count: messageIds.length });
        }
      });
    }
    return Response.json({ sent, alreadyReminded });
  } catch (error) {
    if (error instanceof TwoStepReminderError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.code === "EMAIL_NOT_CONFIGURED" ? 503 : 409 });
    }
    return clubImportApiError(error, "Sending two-step reminders");
  }
}

export const POST = withRequestContext(postHandler);
