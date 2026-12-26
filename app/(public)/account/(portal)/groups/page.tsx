import type { Metadata } from "next";
import { AccountPageBanner } from "@/components/account-page-banner";
import { ClubChatAlerts } from "@/components/club-chat-alerts";
import { ClubChatGroupList } from "@/components/club-chat-group-list";
import { ClubChatJoin } from "@/components/club-chat-join";
import styles from "@/components/club-chat.module.css";
import { listPushChoices } from "@/modules/club-chat/push";
import { clubChatPushPublicKey } from "@/modules/club-chat/push-settings";
import { getClubChatHome } from "@/modules/club-chat/requests";
import { chatPageAccountId, orNotFound } from "./access";

export const metadata: Metadata = { title: "Club groups", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** The signed-in member's club groups (docs/CLUB-GROUP-CHAT.md). Not found when there is nothing for this account. */
export default async function ClubGroupsPage() {
  const accountId = await chatPageAccountId();
  const home = await orNotFound(getClubChatHome(accountId));
  // Listed groups are ones this account can use now, with the agreement accepted.
  const publicKey = home.groups.length > 0 ? await clubChatPushPublicKey() : null;
  const choices = publicKey ? await listPushChoices(accountId, home.groups) : [];
  return (
    <>
      <AccountPageBanner title="Club groups">
        <p>{home.teen ? "Conversations for club members and leaders." : "Conversations for adult club leaders and staff."}</p>
      </AccountPageBanner>
      <div className="account-page-body">
        <div className={`${styles.layout} ${styles.home}`}>
          {home.groups.length > 0 && <ClubChatGroupList groups={home.groups} />}
          <div className={styles.extras}>
            {publicKey && <ClubChatAlerts publicKey={publicKey} groups={choices} />}
            <ClubChatJoin key={home.agreement?.version ?? 0} home={home} />
          </div>
        </div>
      </div>
    </>
  );
}
