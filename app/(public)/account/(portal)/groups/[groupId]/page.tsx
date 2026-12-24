import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { ClubChatAlertsKeepAlive } from "@/components/club-chat-alerts";
import { ClubChatConversation } from "@/components/club-chat-conversation";
import { ClubChatGroupList } from "@/components/club-chat-group-list";
import styles from "@/components/club-chat.module.css";
import { ClubChatError } from "@/modules/club-chat/errors";
import { isClubChatPushEnabled } from "@/modules/club-chat/push-settings";
import { getChatConversation, listChatGroups } from "@/modules/club-chat/repository";
import { chatPageAccountId, orNotFound } from "../access";

export const metadata: Metadata = { title: "Club group", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** One club group's conversation. Members only; everyone else gets "not found". */
export default async function ClubGroupPage({ params }: { params: Promise<{ groupId: string }> }) {
  const [{ groupId }, accountId] = await Promise.all([params, chatPageAccountId()]);
  // A member who has yet to accept the current agreement does that on the Groups page.
  const conversation = await orNotFound(getChatConversation(accountId, groupId).catch((error: unknown) => {
    if (error instanceof ClubChatError && error.code === "AGREEMENT") redirect("/account/groups");
    throw error;
  }));
  const groups = await orNotFound(listChatGroups(accountId));
  const alerts = await isClubChatPushEnabled();
  return (
    <>
      {alerts && <ClubChatAlertsKeepAlive />}
      <AccountPageBanner title="Club groups">
        <p><Link className={styles.allGroups} href="/account/groups">All groups</Link></p>
      </AccountPageBanner>
      <div className="account-page-body">
        <div className={`${styles.layout} ${styles.withSide}`}>
          <nav className={styles.side} aria-label="Your groups">
            <ClubChatGroupList groups={groups} currentId={groupId} />
          </nav>
          <ClubChatConversation key={groupId} groupId={groupId} initial={conversation} />
        </div>
      </div>
    </>
  );
}
