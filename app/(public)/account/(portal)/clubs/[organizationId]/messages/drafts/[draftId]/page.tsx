import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { BlockBuilder } from "@/components/block-builder";
import { clubAccessClosed } from "@/components/club-access-closed";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";
import { clubDraftAccessOrNull } from "@/modules/club-messages/draft-access";
import { CLUB_BLOCK_TYPES } from "@/modules/content-blocks/block-catalog";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { getDraft } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Email draft" };
export const dynamic = "force-dynamic";

/**
 * One of the club's block email drafts in the builder (#2190), with the club block set. A draft of another club, or a
 * staff draft, is "not found" here. A test goes to the signed-in person's own address; sending to the club's people
 * is the screen's confirm step, which shows the exact count first and is checked again by the server.
 */
export default async function ClubMessageDraftPage({ params }: { params: Promise<{ organizationId: string; draftId: string }> }) {
  const { organizationId, draftId } = await params;
  const role = await getClubRoleAccessForPage(organizationId);
  if (role.state !== "OK") return clubAccessClosed(role);
  const access = await clubDraftAccessOrNull(organizationId);
  if (!access) notFound();
  const base = `/account/clubs/${encodeURIComponent(organizationId)}/messages`;
  let draft;
  try {
    draft = await getDraft(access.scope, draftId);
  } catch (error) {
    if (error instanceof MessageDraftError) {
      return (
        <>
          <BackLink href={`${base}/drafts`}>Back to email drafts</BackLink>
          <p className="field-help" role="alert">{error.message}</p>
        </>
      );
    }
    throw error;
  }
  if (!draft) notFound();
  return (
    <>
      <BackLink href={`${base}/drafts`}>Back to email drafts</BackLink>
      <BlockBuilder
        apiBase={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/message-drafts`}
        blockTypes={CLUB_BLOCK_TYPES}
        canTestSend
        draftId={draft.id}
        initial={{ title: draft.title, subject: draft.subject, preheader: draft.preheader, document: draft.document, updatedAt: draft.updatedAt }}
        listHref={`${base}/drafts`}
        nameLabel="Draft name (only club leaders see it)"
        ownAddress={access.tester.email}
        clubSend={{ clubName: access.clubName, clubKind: role.club.clubKind, sentAt: draft.sentAt }}
      />
    </>
  );
}
