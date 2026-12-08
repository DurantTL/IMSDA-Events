import "server-only";

import { getPrisma } from "@/lib/prisma";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/domain";
import { reconcileNeededNeeds, syncOrderNeeds, type NeedCandidate } from "@/modules/club-orders/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { RECOGNITION_MODULE_KEY, RECOGNITION_NEED_PREFIX, recognitionNeedSourceId } from "@/modules/recognitions/domain";

/**
 * Event recognitions as an order source (#1683), the counterpart of `modules/honors/order-source.ts`. A pin, patch or star a club
 * member earned at an event becomes one NEEDED `ClubOrderNeed` (source type RECOGNITION) for the catalog item staff mapped that
 * recognition to. The club's order list counts needs per item, so a club's suggested quantity is simply how many of its members
 * earned it; the director changes or removes a quantity on the list as for any item (`ClubOrderListLine`), and nothing here
 * ever reads or writes that. A recognition with no item mapped makes no need and is only counted on the recognitions page.
 *
 * Only an editor's visit to the orders page calls this (a view-only visit never writes). It is safe to call again and again:
 *   1. every active mark for a mapped recognition, for a member active on this club's roster, becomes a need if there is none yet;
 *   2. a NEEDED need takes the item the recognition is mapped to now;
 *   3. a NEEDED need whose mark was undone, whose recognition was switched off or unmapped, whose event's Recognitions tool is off (B28), whose registration is no longer
 *      submitted or confirmed, or whose member left the roster is withdrawn.
 * An ORDERED, RECEIVED or AWARDED need belongs to an order already placed and is never touched.
 */

const registeredStatuses = ["SUBMITTED", "CONFIRMED"] as const;

function eventDate(startsAt: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CONFERENCE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(startsAt);
}

/** What this club's marks currently ask for, as need candidates. Reads only. */
export async function recognitionNeedCandidates(organizationId: string, now: Date): Promise<NeedCandidate[]> {
  const prisma = getPrisma();
  const marks = await prisma.attendeeTagAssignment.findMany({
    where: {
      removedAt: null,
      tag: { recognitionItem: { not: null }, isActive: true, orderItemId: { not: null }, event: { modules: { some: { moduleKey: RECOGNITION_MODULE_KEY } } }, orderItem: { is: { isActive: true, supplier: "ADVENTSOURCE" } } },
      attendee: { registration: { status: { in: [...registeredStatuses] }, clubRegistration: { is: { organizationId } } } },
    },
    select: {
      eventId: true,
      tagId: true,
      tag: { select: { name: true, orderItemId: true } },
      attendee: { select: { personId: true, event: { select: { startsAt: true } } } },
    },
  });
  if (marks.length === 0) return [];
  const roster = await prisma.clubRosterMember.findMany({
    where: { organizationId, clubYear: clubYearFor(now), status: "ACTIVE", personId: { in: [...new Set(marks.map((mark) => mark.attendee.personId))] } },
    select: { personId: true },
  });
  const members = new Set(roster.map((member) => member.personId));
  const bySourceId = new Map<string, NeedCandidate>();
  for (const mark of marks) {
    if (!members.has(mark.attendee.personId)) continue;
    const sourceId = recognitionNeedSourceId(mark.eventId, mark.tagId, mark.attendee.personId);
    bySourceId.set(sourceId, { sourceId, personId: mark.attendee.personId, itemId: mark.tag.orderItemId, sourceLabel: mark.tag.name, sourceDate: eventDate(mark.attendee.event.startsAt) });
  }
  return [...bySourceId.values()];
}

export async function syncRecognitionOrderNeeds(organizationId: string, now = new Date()) {
  const prisma = getPrisma();
  const candidates = await recognitionNeedCandidates(organizationId, now);
  const wanted = new Set(candidates.map((candidate) => candidate.sourceId));
  const pending = await prisma.clubOrderNeed.findMany({
    where: { organizationId, sourceType: "RECOGNITION", status: "NEEDED", sourceId: { startsWith: RECOGNITION_NEED_PREFIX } },
    select: { sourceId: true },
  });
  const withdrawnSourceIds = pending.map((need) => need.sourceId).filter((sourceId) => !wanted.has(sourceId));
  const created = await syncOrderNeeds(organizationId, "RECOGNITION", candidates, now);
  const reconciled = await reconcileNeededNeeds(
    organizationId,
    "RECOGNITION",
    new Map(candidates.map((candidate) => [candidate.sourceId, candidate.itemId])),
    withdrawnSourceIds,
  );
  return { count: created.count, ...reconciled };
}
