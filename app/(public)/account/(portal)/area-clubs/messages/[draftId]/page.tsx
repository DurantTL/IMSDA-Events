import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { BlockBuilder } from "@/components/block-builder";
import { resolveAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { listStaffSendClubs } from "@/modules/club-messages/staff-draft-send";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { getDraft } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Email draft", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/account/area-clubs/messages";

/**
 * One of the signed-in Area Coordinator's own drafts in the builder (#2248). Another coordinator's draft, a staff draft and a
 * missing one are all "not found". A test goes to the coordinator's own address; sending is the confirm step, which shows
 * the exact count for ONE chosen club of the coordinator's area first and is checked again by the server.
 */
export default async function AreaMessageDraftPage({ params }: { params: Promise<{ draftId: string }> }) {
  const access = await resolveAreaDraftAccess();
  if (access === null || access === "ACTING") notFound();
  const { draftId } = await params;
  let draft;
  try {
    draft = await getDraft(access.scope, draftId);
  } catch (error) {
    if (error instanceof MessageDraftError) {
      return (
        <>
          <BackLink href={BASE}>Back to email drafts</BackLink>
          <p className="field-help" role="alert">{error.message}</p>
        </>
      );
    }
    throw error;
  }
  if (!draft) notFound();
  const clubs = await listStaffSendClubs({ kind: "AREA_COORDINATOR", viewer: access.viewer });
  return (
    <>
      <BackLink href={BASE}>Back to email drafts</BackLink>
      <BlockBuilder
        apiBase="/api/attendee/area-clubs/message-drafts"
        canTestSend
        draftId={draft.id}
        initial={{ title: draft.title, subject: draft.subject, preheader: draft.preheader, document: draft.document, updatedAt: draft.updatedAt }}
        listHref={BASE}
        nameLabel="Draft name (only you see it)"
        ownAddress={access.tester.email}
        staffSend={{ clubs, sentAt: draft.sentAt, copyOpenBase: BASE }}
      />
    </>
  );
}
