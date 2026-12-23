import type { Metadata } from "next";
import { AccountPageBanner } from "@/components/account-page-banner";
import { ClubChatGroupList } from "@/components/club-chat-group-list";
import styles from "@/components/club-chat.module.css";
import { listChatGroups } from "@/modules/club-chat/repository";
import { chatPageAccountId, orNotFound } from "./access";

export const metadata: Metadata = { title: "Club groups", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** The signed-in adult's club groups (docs/CLUB-GROUP-CHAT.md). Not found unless switched on and eligible. */
export default async function ClubGroupsPage() {
  const groups = await orNotFound(listChatGroups(await chatPageAccountId()));
  return (
    <>
      <AccountPageBanner title="Club groups">
        <p>Conversations for adult club leaders and staff.</p>
      </AccountPageBanner>
      <div className="account-page-body">
        <div className={styles.layout}>
          {groups.length === 0 ? <p className={styles.card}>You are not in a group. Conference staff add members.</p> : <ClubChatGroupList groups={groups} />}
        </div>
      </div>
    </>
  );
}
