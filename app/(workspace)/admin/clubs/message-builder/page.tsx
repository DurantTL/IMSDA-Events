import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { NewBlockDraftForm } from "@/components/block-builder-drafts";
import styles from "@/components/block-builder.module.css";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { blockBuilderActorOrNull } from "@/modules/content-blocks/access";
import { listMessageDrafts } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Message builder", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/admin/clubs/message-builder";

/**
 * Saved block email drafts (#2190). System administrators, Clubs Administrators and Youth Admins; a signed-out visitor
 * goes to sign in and anyone else to "no access". Opening this page sends nothing.
 */
export default async function MessageBuilderPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await blockBuilderActorOrNull())) redirect("/no-access");
  const drafts = await listMessageDrafts();

  return (
    <>
      <AdminPageHeader path={BASE} />
      <section className="page-stack">
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Message builder" title="Start a draft" />
          <p className="field-help">Build an email from blocks, see how it looks on a phone, and send a test to your own address. To send it to a club, open the draft: you choose one club, see how many people will get it and confirm first.</p>
          <NewBlockDraftForm />
        </div>
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Message builder" title="Saved drafts" />
          {drafts.length === 0 ? <p className="field-help">No drafts yet.</p> : (
            <ul className={styles.list}>
              {drafts.map((draft) => (
                <li className={styles.card} key={draft.id}>
                  <h3 className={styles.cardTitle}>{draft.title}</h3>
                  <p className="field-help">{draft.subject ? `Subject: ${draft.subject}` : "No subject yet"}</p>
                  <p className="field-help">Saved {formatInConferenceTime(draft.updatedAt, { dateStyle: "medium", timeStyle: "short" })}{draft.updatedByName ? ` by ${draft.updatedByName}` : ""}</p>
                  <Link className={styles.cardLink} href={`${BASE}/${encodeURIComponent(draft.id)}`}>Open<span className="sr-only"> {draft.title}</span></Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
