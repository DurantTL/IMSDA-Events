import "server-only";

import { getPrisma } from "@/lib/prisma";
import { areaCoordinatorMaySeeClub, areaCoordinatorVisibleClubIds, type AreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { clubMessagesAvailable, type ClubMessageActor } from "@/modules/club-messages/repository";
import { CLUB_MESSAGES_FEATURE_KEY, type ClubMessageAudience } from "@/modules/club-messages/domain";
import type { ClubDraftSendInput } from "@/modules/club-messages/draft-send-schemas";
import { previewDraftSend, sendDraft, type DraftSendPreview, type DraftSendResult, type DraftSendTarget } from "@/modules/club-messages/draft-send";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { areaCoordinatorDraftScope, STAFF_DRAFT_SCOPE } from "@/modules/content-blocks/drafts";

/**
 * Sending a staff draft to chosen clubs' rosters (#2248, step 5b; several at once, #2190). The draft is a staff draft
 * (no club); the clubs come from the request body but are never trusted: they are checked here, on the server, against who is sending.
 *
 * - System administrator, Clubs Administrator and Youth Admin (`STAFF`): any active conference clubs, one or several.
 * - Area Coordinator (`AREA_COORDINATOR`): one club at a time, only a club of their own ministries, by the same rule as every coordinator page
 *   (`areaCoordinatorMaySeeClub`), and only their own drafts. The viewer comes from the sign-in, never the request, and
 *   the coordinator's account id is taken FROM the viewer, so the two can never disagree. Staff acting as a coordinator
 *   (`viewer.kind === "ACTING"`) are refused as "not found": a draft belongs to an account and staff have their own builder.
 *
 * Every answer for a club the sender may not email (missing, not a conference club, outside the area, Club messages off)
 * is the same "not found", so the club's existence is not revealed. Club messages must be on for the club, the same
 * requirement as the director's send. The audience, count, confirm, Send Check, once-only rule and outbox are
 * the shared cores in `draft-send.ts`; this file only decides who may send where.
 */
export type StaffSendSender =
  | { kind: "STAFF"; userId: string; actAsId?: string }
  | { kind: "AREA_COORDINATOR"; viewer: AreaCoordinatorViewer };

const NOT_FOUND = () => new MessageDraftError("NOT_FOUND", "That draft or club could not be found.");

/**
 * Throws "not found" unless this sender may email EVERY named club right now, then returns the shared cores' target.
 * Only staff may name several clubs; an Area Coordinator sends to one at a time.
 */
export async function requireStaffSendTarget(sender: StaffSendSender, organizationIds: string[], draftId: string): Promise<DraftSendTarget> {
  const prisma = getPrisma();
  const ids = [...new Set(organizationIds)];
  if (ids.length === 0 || (sender.kind === "AREA_COORDINATOR" && ids.length !== 1)) throw NOT_FOUND();
  const clubs = await prisma.organization.findMany({ where: { id: { in: ids }, ...conferenceClubWhere() }, select: { id: true } });
  if (clubs.length !== ids.length) throw NOT_FOUND();
  let draftScope = STAFF_DRAFT_SCOPE;
  if (sender.kind === "AREA_COORDINATOR") {
    const accountId = coordinatorAccountId(sender);
    if (!(await areaCoordinatorMaySeeClub(sender.viewer, ids[0]))) throw NOT_FOUND();
    // An Area Coordinator sends only their own drafts.
    const own = await prisma.messageDraft.findFirst({ where: { id: draftId, organizationId: null, createdByAccountId: accountId }, select: { id: true } });
    if (!own) throw NOT_FOUND();
    draftScope = areaCoordinatorDraftScope(accountId);
  }
  for (const id of ids) {
    if (!(await clubMessagesAvailable(id))) throw NOT_FOUND();
  }
  return { draftScope, organizationIds: ids };
}

/** The coordinator's own account, from the viewer and nowhere else. Staff acting as a coordinator have none: refused. */
function coordinatorAccountId(sender: Extract<StaffSendSender, { kind: "AREA_COORDINATOR" }>): string {
  if (sender.viewer.kind !== "ATTENDEE") throw NOT_FOUND();
  return sender.viewer.accountId;
}

function messageActor(sender: StaffSendSender): ClubMessageActor {
  return sender.kind === "AREA_COORDINATOR" ? { accountId: coordinatorAccountId(sender) } : { userId: sender.userId, ...(sender.actAsId ? { actAsId: sender.actAsId } : {}) };
}

export async function previewStaffDraftSend(
  sender: StaffSendSender, organizationIds: string | string[], draftId: string, audience: ClubMessageAudience, now = new Date(),
): Promise<DraftSendPreview> {
  return previewDraftSend(await requireStaffSendTarget(sender, [organizationIds].flat(), draftId), draftId, audience, now);
}

export async function sendStaffDraft(
  sender: StaffSendSender, organizationIds: string | string[], draftId: string, input: ClubDraftSendInput, now = new Date(),
): Promise<DraftSendResult> {
  return sendDraft(await requireStaffSendTarget(sender, [organizationIds].flat(), draftId), draftId, input, messageActor(sender), now);
}

/**
 * The clubs a sender may choose from, by id and name only (no person): the conference clubs that have Club messages on
 * (all of them for staff, the area's for a coordinator). The send re-checks the chosen club; this list is only a convenience.
 */
export async function listStaffSendClubs(sender: StaffSendSender): Promise<{ id: string; name: string; clubKind?: "ADVENTURER" }[]> {
  const rows = await getPrisma().organization.findMany({
    where: { ...conferenceClubWhere(), clubOptionalFeatures: { some: { featureKey: CLUB_MESSAGES_FEATURE_KEY } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, clubKind: true },
  });
  // Only an Adventurer club is marked: the screen offers its own classes (#841).
  const clubs = rows.map((club) => ({ id: club.id, name: club.name, ...(club.clubKind === "ADVENTURER" ? { clubKind: "ADVENTURER" as const } : {}) }));
  if (sender.kind === "STAFF") return clubs;
  if (sender.viewer.kind !== "ATTENDEE") return [];
  const allowed = new Set(await areaCoordinatorVisibleClubIds(sender.viewer, clubs.map((club) => club.id)));
  return clubs.filter((club) => allowed.has(club.id));
}
