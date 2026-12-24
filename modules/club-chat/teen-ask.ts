import "server-only";

import { after } from "next/server";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { ClubChatError } from "@/modules/club-chat/errors";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { checkYouthParentEmailRateLimit, checkYouthResendRateLimit } from "@/modules/rate-limit/service";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { queueYouthParentEmail } from "@/modules/youth-accounts/email";

/**
 * A teen asking their parent about club chat: the parent gets a fresh private link (the earlier one stops working), on
 * the same page as the account approval.
 */
export async function askParentForClubChat(accountId: string, request: Request) {
  const prisma = getPrisma();
  const row = await prisma.youthAccount.findUnique({
    where: { accountId },
    select: {
      id: true, organizationId: true, parentEmail: true,
      person: { select: { firstName: true, lastName: true } },
      organization: { select: { name: true } },
      account: { select: { displayName: true } },
    },
  });
  if (!row?.parentEmail) throw new ClubChatError("CONFLICT", "There is no parent address on this account.");
  const tooMany = () => new ClubChatError("CONFLICT", "Your parent has been emailed a lot lately. Try again tomorrow.");
  if (!(await checkYouthResendRateLimit(request, accountId)).allowed) throw tooMany();
  if (!(await checkYouthParentEmailRateLimit(canonicalEmail(row.parentEmail))).allowed) throw tooMany();
  const parentEmail = row.parentEmail;
  const messageId = await prisma.$transaction(async (tx) => {
    await writeAuditLog({
      action: "CLUB_CHAT_PARENT_ASKED",
      entityType: "YouthAccount",
      entityId: row.id,
      summary: "Asked the parent about club chat.",
      metadata: { actorAttendeeAccountId: accountId },
    }, tx);
    const queued = await queueYouthParentEmail(tx, {
      youthAccountId: row.id,
      parentEmail,
      youthName: row.person ? formatPersonName(row.person) : row.account.displayName,
      clubName: row.organization?.name ?? "their club",
      purpose: "club-chat",
    });
    // Nothing is recorded, and nothing is called sent, when no email could be queued.
    if (!queued) throw new ClubChatError("CONFLICT", "The email could not be sent. Tell your parent or your club director.");
    return queued;
  });
  try {
    after(() => deliverClubFormSubmittedEmails([messageId]));
  } catch {
    // Outside a request the scheduled sweep sends it.
  }
}
