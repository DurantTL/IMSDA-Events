import type { Metadata } from "next";
import Link from "next/link";
import { HelpBackLink } from "@/components/help-return";
import { clubHelpReturnPath } from "@/lib/help-return";
import { firstParam } from "@/lib/search-params";
import { loadPortalHelpViewer } from "@/modules/help/portal-viewer";
import { visiblePortalGuides } from "@/modules/help/portal-visibility";
import styles from "@/app/(workspace)/help/help.module.css";
import { PortalHelpSearch } from "./portal-help-search";
import { AccountInstallCardRestore } from "@/components/account-install-card";
import { SavedAppGuide } from "@/components/saved-app-guide";
import { AccountPageBanner } from "@/components/account-page-banner";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Help",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * Portal help (#1259): short guides for the roles this account holds, inside the account portal. Which guides are
 * listed is decided here, on the server, from the same checks the portal layout uses. The page grants nothing, adds
 * no staff or system menu, and holds no registration, club or personal data.
 */
export default async function PortalHelpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const from = clubHelpReturnPath(firstParam((await searchParams).from));
  const viewer = await loadPortalHelpViewer();
  const guides = visiblePortalGuides(viewer);

  return (
    <>
      <AccountPageBanner title="Help">
        <p>Short, step-by-step guides for what you can do with your account.</p>
      </AccountPageBanner>
      <div className="account-page-body">
        <div className={styles.page}>
          <HelpBackLink fallbackHref="/account/clubs" fallbackLabel="" from={from} hideWithoutTarget useRemembered />
          <div className={styles.note} role="note">
            <strong>A guide only explains</strong>
            <p>Reading a guide does not change anything. You do the work on the pages themselves, such as My registrations, and only if your account is allowed to.</p>
          </div>
          <p><Link className="secondary-button" href="/support">Ask a question, report a problem or suggest a feature</Link></p>
          {guides.length === 0 ? (
            <p className={styles.empty}>There are no guides for this account yet.</p>
          ) : (
            <PortalHelpSearch guides={guides.map(({ id, title, summary, audience, keywords }) => ({ id, title, summary, audience, keywords }))} />
          )}
          <SavedAppGuide audience="account" />
          <AccountInstallCardRestore />
        </div>
      </div>
    </>
  );
}
