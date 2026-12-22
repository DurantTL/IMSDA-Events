import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import type { DraftBlockDocument, MessageDraftInput } from "@/modules/content-blocks/draft-schemas";
import { starterDocument } from "@/modules/content-blocks/block-catalog";
import { clubDraftDocumentSchema, draftDocumentSchema } from "@/modules/content-blocks/draft-schemas";
import { blockDocumentSchema, type BlockDocument } from "@/modules/content-blocks/schema";
import type { BlockBuilderActor } from "@/modules/content-blocks/access";

/**
 * Saved block-builder drafts (#2190). Every write checks the document with the shared schema, writes an audit entry that
 * names the draft and counts its blocks (never its text), and is limited to the people the access check admitted.
 *
 * A draft is either a staff draft (`organizationId` null) or one club's draft. Every function here names the scope and
 * puts it in the query itself, so a staff call can never reach a club's draft, and a club's call can reach only its own
 * club's drafts: another club's draft id and a staff draft id both answer "not found".
 */

/**
 * Whose drafts a call is about: one club's, or (null) the staff builder's. `createdByAccountId` narrows a staff-scope call to
 * the drafts one attendee account created (#2248: an Area Coordinator sees and changes only their own); it is put in every
 * query, so another account's draft answers "not found".
 */
export type DraftScope = { organizationId: string | null; createdByAccountId?: string | null };
/** The staff builder's drafts: staff-written only, so an Area Coordinator's private drafts never show in it (#2248). */
export const STAFF_DRAFT_SCOPE: DraftScope = { organizationId: null, createdByAccountId: null };
/** The staff-scope drafts one Area Coordinator's account created (#2248). */
export const areaCoordinatorDraftScope = (accountId: string): DraftScope & { organizationId: null; createdByAccountId: string } => ({ organizationId: null, createdByAccountId: accountId });
const scopeWhere = (scope: DraftScope) => ({ organizationId: scope.organizationId, ...(scope.createdByAccountId !== undefined ? { createdByAccountId: scope.createdByAccountId } : {}) });
/** Who wrote a change: a staff user, or a club leader's attendee account. */
export type DraftAuthor = { userId: string } | { accountId: string };
/** A club may keep this many drafts, so a runaway script or an abandoned pile cannot grow without limit. */
export const CLUB_DRAFTS_PER_CLUB = 50;

export type MessageDraftSummary = { id: string; title: string; subject: string; updatedAt: string; updatedByName: string | null; sentAt: string | null };
export type MessageDraftRecord = {
  id: string;
  title: string;
  subject: string;
  preheader: string;
  document: DraftBlockDocument;
  updatedAt: string;
  updatedByName: string | null;
  /** When the draft went to real people (#2190, step 5), or null. A sent draft is locked. */
  sentAt: string | null;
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
  updatedByAccount: { select: { displayName: true } },
  sends: { select: { sentAt: true }, take: 1 },
} satisfies Prisma.MessageDraftSelect;

type Row = Prisma.MessageDraftGetPayload<{ select: typeof select }>;

function record(row: Row, scope: DraftScope): MessageDraftRecord {
  // A club's draft is read with the club's own rules too, so a stored document that does not fit the club block set is never opened.
  const parsed = (scope.organizationId === null ? draftDocumentSchema : clubDraftDocumentSchema).safeParse(row.document);
  // A stored document that no longer passes the schema is never rendered or sent; it is reported, not repaired silently.
  if (!parsed.success) throw new MessageDraftError("INVALID", "This draft was saved in a form that can no longer be opened. Start a new draft.");
  return {
    id: row.id, title: row.title, subject: row.subject, preheader: row.preheader, document: parsed.data,
    updatedAt: row.updatedAt.toISOString(), updatedByName: row.updatedBy?.displayName ?? row.updatedByAccount?.displayName ?? null,
    sentAt: row.sends[0]?.sentAt.toISOString() ?? null,
  };
}

const authorFields = (author: DraftAuthor) => "userId" in author
  ? { created: { createdByUserId: author.userId }, updated: { updatedByUserId: author.userId, updatedByAccountId: null } }
  : { created: { createdByAccountId: author.accountId }, updated: { updatedByAccountId: author.accountId, updatedByUserId: null } };

export async function listDrafts(scope: DraftScope): Promise<MessageDraftSummary[]> {
  const rows = await getPrisma().messageDraft.findMany({
    where: scopeWhere(scope),
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: { id: true, title: true, subject: true, updatedAt: true, updatedBy: { select: { displayName: true } }, updatedByAccount: { select: { displayName: true } }, sends: { select: { sentAt: true }, take: 1 } },
  });
  return rows.map((row) => ({
    id: row.id, title: row.title, subject: row.subject, updatedAt: row.updatedAt.toISOString(),
    updatedByName: row.updatedBy?.displayName ?? row.updatedByAccount?.displayName ?? null,
    sentAt: row.sends[0]?.sentAt.toISOString() ?? null,
  }));
}

export async function getDraft(scope: DraftScope, id: string, client: Pick<ReturnType<typeof getPrisma>, "messageDraft"> = getPrisma()): Promise<MessageDraftRecord | null> {
  const row = await client.messageDraft.findFirst({ where: { id, ...scopeWhere(scope) }, select });
  return row ? record(row, scope) : null;
}

/** A club, and an Area Coordinator, may keep a limited number of drafts; staff have no limit. Used by create and copy. */
async function assertRoomForDraft(scope: DraftScope) {
  if (scope.organizationId === null && !scope.createdByAccountId) return;
  const count = await getPrisma().messageDraft.count({ where: scopeWhere(scope) });
  if (count >= CLUB_DRAFTS_PER_CLUB) {
    throw new MessageDraftError("LIMIT", scope.organizationId !== null
      ? `A club can keep ${CLUB_DRAFTS_PER_CLUB} drafts. Delete one you no longer need first.`
      : `You can keep ${CLUB_DRAFTS_PER_CLUB} drafts. Delete one you no longer need first.`);
  }
}

export async function createDraft(scope: DraftScope, author: DraftAuthor, title: string) {
  const document = starterDocument();
  const prisma = getPrisma();
  await assertRoomForDraft(scope);
  const fields = authorFields(author);
  const created = await prisma.messageDraft.create({
    data: { title, document: document as unknown as Prisma.InputJsonValue, organizationId: scope.organizationId, ...fields.created, ...fields.updated },
    select: { id: true },
  });
  await writeAuditLog({
    ...auditActor(author), action: "MESSAGE_DRAFT_CREATED", entityType: "MessageDraft", entityId: created.id,
    summary: "Started a block email draft.", metadata: { blocks: document.blocks.length, ...(scope.organizationId ? { organizationId: scope.organizationId } : {}), ...accountMeta(author) },
  });
  return created.id;
}

export async function saveDraft(scope: DraftScope, author: DraftAuthor, id: string, input: MessageDraftInput, baseUpdatedAt: string) {
  const prisma = getPrisma();
  // A club's document is held to the club block set here as well as in the route, so no caller can skip the check.
  if (scope.organizationId !== null) clubDraftDocumentSchema.parse(input.document);
  const result = await prisma.messageDraft.updateMany({
    // A draft that has been sent is locked: what went out stays what the draft says.
    where: { id, ...scopeWhere(scope), updatedAt: new Date(baseUpdatedAt), sends: { none: {} } },
    data: {
      title: input.title, subject: input.subject, preheader: input.preheader,
      document: input.document as unknown as Prisma.InputJsonValue, ...authorFields(author).updated,
    },
  });
  if (result.count === 0) {
    const exists = await prisma.messageDraft.findFirst({ where: { id, ...scopeWhere(scope) }, select: { id: true, sends: { select: { id: true }, take: 1 } } });
    if (exists?.sends.length) throw new MessageDraftError("ALREADY_SENT", scope.organizationId === null ? "This draft has already been sent, so it cannot be changed. Use Copy to a new draft to send another email." : "This draft has already been sent, so it cannot be changed. Start a new draft to send another email.");
    throw exists
      ? new MessageDraftError("STALE", "Someone else saved this draft after you opened it. Reload the page to see their version.")
      : new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  }
  await writeAuditLog({
    ...auditActor(author), action: "MESSAGE_DRAFT_UPDATED", entityType: "MessageDraft", entityId: id,
    summary: "Saved a block email draft.", metadata: { blocks: input.document.blocks.length, ...(scope.organizationId ? { organizationId: scope.organizationId } : {}), ...accountMeta(author) },
  });
  const saved = await getDraft(scope, id);
  if (!saved) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  return saved;
}

export async function deleteDraft(scope: DraftScope, author: DraftAuthor, id: string) {
  const prisma = getPrisma();
  // A sent draft is the record of what went out: deleting it would cascade its send record away and let it look unsent.
  const result = await prisma.messageDraft.deleteMany({ where: { id, ...scopeWhere(scope), sends: { none: {} } } });
  if (result.count === 0) {
    const sent = await prisma.messageDraft.findFirst({ where: { id, ...scopeWhere(scope) }, select: { id: true } });
    if (sent) throw new MessageDraftError("ALREADY_SENT", "This draft has been sent, so it cannot be deleted.");
    throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  }
  await writeAuditLog({
    ...auditActor(author), action: "MESSAGE_DRAFT_DELETED", entityType: "MessageDraft", entityId: id,
    summary: "Deleted a block email draft.", metadata: { ...(scope.organizationId ? { organizationId: scope.organizationId } : {}), ...accountMeta(author) },
  });
}

/**
 * A copy of a staff draft, as a new unsent draft (#2248): how staff send the same email to another club, because a draft is
 * sent once and then locked. Works on a sent or unsent draft. The copy is the author's own.
 */
export async function duplicateDraft(scope: DraftScope, author: DraftAuthor, id: string) {
  const source = await getDraft(scope, id);
  if (!source) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  await assertRoomForDraft(scope);
  const prisma = getPrisma();
  const fields = authorFields(author);
  const title = `Copy of ${source.title}`.slice(0, 120);
  const created = await prisma.messageDraft.create({
    data: {
      title, subject: source.subject, preheader: source.preheader, document: source.document as unknown as Prisma.InputJsonValue,
      organizationId: scope.organizationId, ...fields.created, ...fields.updated,
    },
    select: { id: true },
  });
  await writeAuditLog({
    ...auditActor(author), action: "MESSAGE_DRAFT_CREATED", entityType: "MessageDraft", entityId: created.id,
    summary: "Copied a block email draft.", metadata: { copiedFromDraftId: id, blocks: source.document.blocks.length, ...(scope.organizationId ? { organizationId: scope.organizationId } : {}), ...accountMeta(author) },
  });
  return created.id;
}

/** The audit row's actor: a staff user, or (for a club leader) none, with the account named in the metadata. */
function auditActor(author: DraftAuthor) {
  return "userId" in author ? { actorUserId: author.userId } : {};
}
function accountMeta(author: DraftAuthor) {
  return "accountId" in author ? { actorAttendeeAccountId: author.accountId } : {};
}

// The staff builder's own entry points (#2190): the staff scope, a staff author.
export const listMessageDrafts = () => listDrafts(STAFF_DRAFT_SCOPE);
export const getMessageDraft = (id: string) => getDraft(STAFF_DRAFT_SCOPE, id);
export const createMessageDraft = (actor: BlockBuilderActor, title: string) => createDraft(STAFF_DRAFT_SCOPE, { userId: actor.id }, title);
export const saveMessageDraft = (actor: BlockBuilderActor, id: string, input: MessageDraftInput, baseUpdatedAt: string) =>
  saveDraft(STAFF_DRAFT_SCOPE, { userId: actor.id }, id, input, baseUpdatedAt);
export const deleteMessageDraft = (actor: BlockBuilderActor, id: string) => deleteDraft(STAFF_DRAFT_SCOPE, { userId: actor.id }, id);
export const duplicateMessageDraft = (actor: BlockBuilderActor, id: string) => duplicateDraft(STAFF_DRAFT_SCOPE, { userId: actor.id }, id);
