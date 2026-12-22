import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { BlockBuilder } from "@/components/block-builder";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { blockBuilderActorOrNull } from "@/modules/content-blocks/access";
import { listStaffSendClubs } from "@/modules/club-messages/staff-draft-send";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { getMessageDraft } from "@/modules/content-blocks/drafts";

export const metadata: Metadata = { title: "Message builder", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * One block email draft in the builder (#2190). Same staff gate as the list; the draft is read on the server and the
 * recipient of a test is the signed-in account, shown here only so the person knows where it will go.
 */
export default async function MessageBuilderDraftPage({ params }: { params: Promise<{ draftId: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const actor = await blockBuilderActorOrNull();
  if (!actor) redirect("/no-access");
  const { draftId } = await params;
  let draft;
  try {
    draft = await getMessageDraft(draftId);
  } catch (error) {
    if (error instanceof MessageDraftError) {
      return (
        <>
          <AdminPageHeader path={`/admin/clubs/message-builder/${draftId}`} />
          <p className="field-help" role="alert">{error.message}</p>
        </>
      );
    }
    throw error;
  }
  if (!draft) notFound();
  const clubs = await listStaffSendClubs({ kind: "STAFF", userId: actor.id });

  return (
    <>
      <AdminPageHeader path={`/admin/clubs/message-builder/${draftId}`} />
      <BlockBuilder
        canTestSend
        draftId={draft.id}
        initial={{ title: draft.title, subject: draft.subject, preheader: draft.preheader, document: draft.document, updatedAt: draft.updatedAt }}
        ownAddress={actor.email}
        staffSend={{ clubs, multiple: true, sentAt: draft.sentAt }}
      />
    </>
  );
}
