import { notFound } from "next/navigation";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { ClubChatError } from "@/modules/club-chat/errors";
import { mayEnterClubChatAsTeen } from "@/modules/club-chat/teens";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

/** The signed-in account id for the club group pages. Anyone else gets "not found". */
export async function chatPageAccountId() {
  await requireAttendeeSignInStep();
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee" || (!mayUseSocialFeatures(account) && !(await mayEnterClubChatAsTeen(account)))) notFound();
  return account.id;
}

/** Turns "not for you" from the club groups rules into the page's 404. */
export async function orNotFound<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ClubChatError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
}
