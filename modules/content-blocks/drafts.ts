import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import type { DraftBlockDocument, MessageDraftInput } from "@/modules/content-blocks/draft-schemas";
import { starterDocument } from "@/modules/content-blocks/block-catalog";
import { draftDocumentSchema } from "@/modules/content-blocks/draft-schemas";
import { blockDocumentSchema, type BlockDocument } from "@/modules/content-blocks/schema";
import type { BlockBuilderActor } from "@/modules/content-blocks/access";

/**
 * Saved block-builder drafts (#2190). Every write checks the document with the shared schema, writes an audit entry that
 * names the draft and counts its blocks (never its text), and is limited to staff the access check admitted.
 */

export type MessageDraftSummary = { id: string; title: string; subject: string; updatedAt: string; updatedByName: string | null };
export type MessageDraftRecord = {
  id: string;
  title: string;
  subject: string;
  preheader: string;
  document: DraftBlockDocument;
  updatedAt: string;
  updatedByName: string | null;
};

/**
 * The only way a draft becomes something that may be sent to real people: the strict block schema, which refuses an
 * unfinished link. A real send (a later step) must call this and send what it returns, never `draft.document`.
 * Throws when the document does not pass.
 */
export function toSendableDocument(document: DraftBlockDocument): BlockDocument {
  return blockDocumentSchema.parse(document);
}

const select = {
  id: true, title: true, subject: true, preheader: true, document: true, updatedAt: true,
  updatedBy: { select: { displayName: true } },
} satisfies Prisma.MessageDraftSelect;

type Row = Prisma.MessageDraftGetPayload<{ select: typeof select }>;

function record(row: Row): MessageDraftRecord {
  const parsed = draftDocumentSchema.safeParse(row.document);
  // A stored document that no longer passes the schema is never rendered or sent; it is reported, not repaired silently.
  if (!parsed.success) throw new MessageDraftError("INVALID", "This draft was saved in a form that can no longer be opened. Start a new draft.");
  return {
    id: row.id, title: row.title, subject: row.subject, preheader: row.preheader, document: parsed.data,
    updatedAt: row.updatedAt.toISOString(), updatedByName: row.updatedBy?.displayName ?? null,
  };
}

export async function listMessageDrafts(): Promise<MessageDraftSummary[]> {
  const rows = await getPrisma().messageDraft.findMany({
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: { id: true, title: true, subject: true, updatedAt: true, updatedBy: { select: { displayName: true } } },
  });
  return rows.map((row) => ({ id: row.id, title: row.title, subject: row.subject, updatedAt: row.updatedAt.toISOString(), updatedByName: row.updatedBy?.displayName ?? null }));
}

export async function getMessageDraft(id: string): Promise<MessageDraftRecord | null> {
  const row = await getPrisma().messageDraft.findUnique({ where: { id }, select });
  return row ? record(row) : null;
}

export async function createMessageDraft(actor: BlockBuilderActor, title: string) {
  const document = starterDocument();
  const created = await getPrisma().messageDraft.create({
    data: { title, document: document as unknown as Prisma.InputJsonValue, createdByUserId: actor.id, updatedByUserId: actor.id },
    select: { id: true },
  });
  await writeAuditLog({
    actorUserId: actor.id, action: "MESSAGE_DRAFT_CREATED", entityType: "MessageDraft", entityId: created.id,
    summary: "Started a block email draft.", metadata: { blocks: document.blocks.length },
  });
  return created.id;
}

export async function saveMessageDraft(actor: BlockBuilderActor, id: string, input: MessageDraftInput, baseUpdatedAt: string) {
  const prisma = getPrisma();
  const result = await prisma.messageDraft.updateMany({
    where: { id, updatedAt: new Date(baseUpdatedAt) },
    data: {
      title: input.title, subject: input.subject, preheader: input.preheader,
      document: input.document as unknown as Prisma.InputJsonValue, updatedByUserId: actor.id,
    },
  });
  if (result.count === 0) {
    const exists = await prisma.messageDraft.findUnique({ where: { id }, select: { id: true } });
    throw exists
      ? new MessageDraftError("STALE", "Someone else saved this draft after you opened it. Reload the page to see their version.")
      : new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  }
  await writeAuditLog({
    actorUserId: actor.id, action: "MESSAGE_DRAFT_UPDATED", entityType: "MessageDraft", entityId: id,
    summary: "Saved a block email draft.", metadata: { blocks: input.document.blocks.length },
  });
  const saved = await getMessageDraft(id);
  if (!saved) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  return saved;
}

export async function deleteMessageDraft(actor: BlockBuilderActor, id: string) {
  const result = await getPrisma().messageDraft.deleteMany({ where: { id } });
  if (result.count === 0) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  await writeAuditLog({
    actorUserId: actor.id, action: "MESSAGE_DRAFT_DELETED", entityType: "MessageDraft", entityId: id,
    summary: "Deleted a block email draft.",
  });
}
