import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NewBlockDraftForm } from "@/components/block-builder-drafts";
import styles from "@/components/block-builder.module.css";
import { CoordinatorSectionHeading } from "@/components/coordinator-section-heading";
import { NavigationLink as Link } from "@/components/navigation-link";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { resolveAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { listDrafts } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Email drafts", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/account/area-clubs/messages";

/**
 * The Area Coordinator's own block email drafts (#2248). Only the signed-in coordinator's drafts are listed (never another
 * coordinator's or staff's). Staff acting as a coordinator have no drafts of their own and are pointed to the staff message
 * builder; anyone who is not a coordinator gets "not found". Opening this page sends nothing.
 */
export default async function AreaMessageDraftsPage() {
  const access = await resolveAreaDraftAccess();
  if (access === null) notFound();
  if (access === "ACTING") {
    return (
      <section className="page-stack">
        <div className="public-manage-card">
          <CoordinatorSectionHeading eyebrow="Club coordination" title="Email drafts" />
          <p className="quiet-copy">
            Email drafts belong to a coordinator&rsquo;s own account, so they are not available while you act as an Area Coordinator.
            Staff write and send these emails from the <Link href="/admin/clubs/message-builder">message builder</Link>.
          </p>
        </div>
      </section>
    );
  }
  const drafts = await listDrafts(access.scope);
  return (
    <section className="page-stack">
      <div className="public-manage-card">
        <CoordinatorSectionHeading eyebrow="Club coordination" title="Email drafts" />
        <p className="quiet-copy">
          Build an email from blocks, see how it looks on a phone, run the Send Check and send a test to your own address.
          When it is ready, send it to the parents or staff of one club in your area: you choose the club, see the exact number of people first and confirm it.
          Only you see your drafts.
        </p>
        <NewBlockDraftForm
          apiBase="/api/attendee/area-clubs/message-drafts"
          nameHelp="Only you see this name. It is never put in an email."
          openBase={BASE}
        />
      </div>
      <div className="public-manage-card">
        <CoordinatorSectionHeading eyebrow="Club coordination" title="Saved drafts" />
        {drafts.length === 0 ? <p className="quiet-copy">No drafts yet. Start one above with a name; you can change everything later.</p> : (
          <ul className={styles.list}>
            {drafts.map((draft) => (
              <li className={styles.card} key={draft.id}>
                <h3 className={styles.cardTitle}>{draft.title}</h3>
                <p className="field-help">{draft.subject ? `Subject: ${draft.subject}` : "No subject yet"}</p>
                {draft.sentAt ? <p className="field-help">Sent {formatInConferenceTime(draft.sentAt, { dateStyle: "medium", timeStyle: "short" })}</p> : null}
                <p className="field-help">Saved {formatInConferenceTime(draft.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</p>
                <Link className={styles.cardLink} href={`${BASE}/${encodeURIComponent(draft.id)}`}>Open<span className="sr-only"> {draft.title}</span></Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
