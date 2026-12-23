"use client";

import { useContext } from "react";
import { SharedWordsContext } from "@/components/i18n/shared-words";

/** One wording everywhere an account is offered: what an account does today, and that none is ever needed to register. */
export const ACCOUNT_COMING_SOON_TEXT =
  "An account lets you see your registrations in one place and save your usual details to prefill new ones. You don't need an account to register for an event: your confirmation code works, and you can ask for a new private link at any time.";

/** English everywhere except a translated page (#2057). */
export function AccountComingSoonNotice() {
  const words = useContext(SharedWordsContext);
  return <p className="inline-notice account-coming-soon-notice">{words?.comingSoon ?? ACCOUNT_COMING_SOON_TEXT}</p>;
}
