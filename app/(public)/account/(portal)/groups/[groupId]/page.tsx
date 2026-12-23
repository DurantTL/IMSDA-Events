import type { Metadata } from "next";
import Link from "next/link";
import { AccountPageBanner } from "@/components/account-page-banner";
import { ClubChatConversation } from "@/components/club-chat-conversation";
import { ClubChatGroupList } from "@/components/club-chat-group-list";
import styles from "@/components/club-chat.module.css";
import { getChatConversation, listChatGroups } from "@/modules/club-chat/repository";
import { chatPageAccountId, orNotFound } from "../access";

export const metadata: Metadata = { title: "Club group", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** One club group's conversation. Members only; everyone else gets "not found". */
export default async function ClubGroupPage({ params }: { params: Promise<{ groupId: string }> }) {
  const [{ groupId }, accountId] = await Promise.all([params, chatPageAccountId()]);
  const conversation = await orNotFound(getChatConversation(accountId, groupId));
  const groups = await orNotFound(listChatGroups(accountId));
  return (
    <>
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
