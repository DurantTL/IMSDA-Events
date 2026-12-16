import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { NewBlockDraftForm } from "@/components/block-builder-drafts";
import styles from "@/components/block-builder.module.css";
import { clubAccessClosed } from "@/components/club-access-closed";
import { NavigationLink as Link } from "@/components/navigation-link";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";
import { clubDraftAccessOrNull } from "@/modules/club-messages/draft-access";
import { listDrafts } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Email drafts" };
export const dynamic = "force-dynamic";

/**
 * The club's saved block email drafts (#2190). The club's director and deputy (and staff acting as the director), only
 * while Club messages is switched on; every other role and every other club gets the club portal's usual answer. Only
 * this club's drafts are listed. Nothing here sends to anyone.
 */
export default async function ClubMessageDraftsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const role = await getClubRoleAccessForPage(organizationId);
  if (role.state !== "OK") return clubAccessClosed(role);
  const access = await clubDraftAccessOrNull(organizationId);
  if (!access) notFound();
  const drafts = await listDrafts(access.scope);
  const base = `/account/clubs/${encodeURIComponent(organizationId)}/messages`;
  return (
    <>
      <BackLink href={base}>Back to club messages</BackLink>
      <section aria-labelledby="club-drafts-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{access.clubName}</p>
          <h2 id="club-drafts-heading">Email drafts</h2>
        </div>
        <p className="quiet-copy">
          Build an email from blocks, see how it looks on a phone, run the Send Check and send a test to your own address.
          When it is ready, send it to your club&rsquo;s parents or staff: you see the exact number of people first and confirm it.
          For a short plain message, use the <a href={base}>plain message form</a>.
        </p>
        <NewBlockDraftForm
          apiBase={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/message-drafts`}
          nameHelp="Only you and your club's other leaders see this name. It is never put in an email."
          openBase={`${base}/drafts`}
        />
      </section>
      <section aria-labelledby="club-drafts-saved" className="public-manage-card">
        <div className="public-manage-card-heading"><h2 id="club-drafts-saved">Saved drafts</h2></div>
        {drafts.length === 0 ? <p className="quiet-copy">No drafts yet.</p> : (
          <ul className={styles.list}>
            {drafts.map((draft) => (
              <li className={styles.card} key={draft.id}>
                <h3 className={styles.cardTitle}>{draft.title}</h3>
                <p className="field-help">{draft.subject ? `Subject: ${draft.subject}` : "No subject yet"}</p>
                {draft.sentAt ? <p className="field-help">Sent {formatInConferenceTime(draft.sentAt, { dateStyle: "medium", timeStyle: "short" })}</p> : null}
                <p className="field-help">Saved {formatInConferenceTime(draft.updatedAt, { dateStyle: "medium", timeStyle: "short" })}{draft.updatedByName ? ` by ${draft.updatedByName}` : ""}</p>
                <Link className={styles.cardLink} href={`${base}/drafts/${encodeURIComponent(draft.id)}`}>Open<span className="sr-only"> {draft.title}</span></Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
