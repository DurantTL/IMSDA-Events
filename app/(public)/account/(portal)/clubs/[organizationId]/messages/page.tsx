import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubMessages } from "@/components/club-messages";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { canSendClubMessages } from "@/modules/club-messages/domain";
import { clubMessageSentToday, countUndeliveredClubMessages, clubMessagesAvailable, listClubMessages } from "@/modules/club-messages/repository";

export const metadata: Metadata = { title: "Club messages" };
export const dynamic = "force-dynamic";

/**
 * The optional club messages page (#1691): the club's director and deputy write to the club's parents or staff, see how
 * many people it reaches, send one message a day and read the history. Only while the club has switched it on in Club
 * settings; every other role (registrar, reporter), another club's leader and a club that has not switched it on get
 * "not found", so the page never says whether the feature exists.
 */
export default async function ClubMessagesPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  // The same unlock as the roster's contacts: sending draws on them, so a leader without the authenticator check sees the gate.
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state === "NO_ROSTER") notFound();
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!access.capabilities.guardians || !canSendClubMessages(access.capabilities) || !(await clubMessagesAvailable(organizationId))) notFound();
  const [history, sentToday, undeliveredCount] = await Promise.all([
    listClubMessages(organizationId, access.capabilities),
    clubMessageSentToday(organizationId),
    countUndeliveredClubMessages(organizationId, access.capabilities),
  ]);
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={base}>Back to club home</BackLink>
      <section aria-labelledby="club-messages-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{access.club.name}</p>
          <h2 id="club-messages-heading">Club messages</h2>
        </div>
        <p className="quiet-copy">
          Write to your club&apos;s parents or guardians and club staff. Your club can send one message a day. You see how many people it reaches, never their addresses.
          People who opted out of announcements, or whose address can&apos;t receive email, are left out. Replies come to you.
          {" "}You can turn this off in <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; messages already sent stay until they are a year old.
        </p>
        <p className="quiet-copy">
          New: <a href={`${base}/messages/drafts`}>build an email from blocks</a>. You can save drafts, preview them and send a test to yourself. Sending a block email to your club comes next.
        </p>
        {undeliveredCount > 0 ? (
          <p className="inline-notice error" role="status">
            {undeliveredCount === 1 ? "1 email from your recent messages did not arrive." : `${undeliveredCount} emails from your recent messages did not arrive.`}
            {" "}Their email addresses may be wrong or full. Check the names under &ldquo;Not delivered&rdquo; in Sent messages, then fix their contact details on the <a href={`${base}/roster`}>roster</a>.
          </p>
        ) : null}
        <ClubMessages clubKind={access.club.clubKind} history={history} organizationId={organizationId} sentToday={sentToday} />
      </section>
    </>
  );
}
