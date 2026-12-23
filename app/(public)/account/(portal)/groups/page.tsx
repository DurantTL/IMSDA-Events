import type { Metadata } from "next";
import { AccountPageBanner } from "@/components/account-page-banner";
import { ClubChatGroupList } from "@/components/club-chat-group-list";
import { ClubChatJoin } from "@/components/club-chat-join";
import styles from "@/components/club-chat.module.css";
import { getClubChatHome } from "@/modules/club-chat/requests";
import { chatPageAccountId, orNotFound } from "./access";

export const metadata: Metadata = { title: "Club groups", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** The signed-in adult's club groups (docs/CLUB-GROUP-CHAT.md). Not found when there is nothing for this account. */
export default async function ClubGroupsPage() {
  const home = await orNotFound(getClubChatHome(await chatPageAccountId()));
  return (
    <>
      <AccountPageBanner title="Club groups">
        <p>Conversations for adult club leaders and staff.</p>
      </AccountPageBanner>
      <div className="account-page-body">
        <div className={styles.layout}>
          {home.groups.length > 0 && <ClubChatGroupList groups={home.groups} />}
          <ClubChatJoin key={`${home.agreement.version} ${home.accepted}`} home={home} />
        </div>
      </div>
    </>
  );
}
