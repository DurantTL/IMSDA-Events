import "server-only";

import { getPrisma } from "@/lib/prisma";
import {
  consumesClassSeat,
  requirementGaps,
  selectionProblem,
  type SelectingAttendee,
} from "@/modules/honors/enrollment-domain";
import {
  eventPrerequisiteHonorIds,
  loadMemberRequirements,
  loadOfferings,
  loadRegistration,
  seatCounts,
} from "@/modules/honors/enrollment-repository";
import {
  chooseLocationFirstMessage,
  classChangesClosedMessage,
  classChangesOpen,
  differentLocationMessage,
  sessionVisibleAtLocation,
} from "@/modules/honors/locations";
import type { ClassProblem } from "@/modules/parent-signups/errors";

/**
 * Every rule the class save applies, checked before an approval writes anything (#485): a refusal found afterwards
 * would have to add the child and take them off again. The save still checks again, under its own locks.
 */
export async function classProblems(input: {
  organizationId: string;
  eventId: string;
  /** The roster person, or null when approving would add them. */
  memberId: string | null;
  ageOnEventDate: number;
  /** The classes the person would hold, and the ones they hold now. */
  wanted: readonly string[];
  current: readonly string[];
  /** A submitted registration, or a draft (whose chosen site, if any, is given). */
  target: { kind: "REGISTRATION"; attendeeId: string | null } | { kind: "DRAFT"; locationId: string | null };
  confirmed: ReadonlySet<string>;
  now: Date;
}): Promise<ClassProblem[]> {
  const { organizationId, eventId, memberId, wanted, now } = input;
  const current = new Set(input.current);
  const gaining = wanted.filter((id) => !current.has(id));
  const dropping = input.current.filter((id) => !wanted.includes(id));
  if (gaining.length === 0 && dropping.length === 0) return [];
  const prisma = getPrisma();
  const offerings = await loadOfferings(prisma, eventId);
  const byId = new Map(offerings.map((offering) => [offering.id, offering]));
  const problem = (id: string, message: string, confirmable = false): ClassProblem => ({ id, name: byId.get(id)?.honorName ?? "A class", message, confirmable });

  const registration = input.target.kind === "REGISTRATION"
    ? await loadRegistration(prisma, { kind: "club", organizationId }, eventId)
    : null;
  if (registration && !classChangesOpen(registration.event, registration.location, now)) {
    const message = classChangesClosedMessage(registration.event, registration.location, now);
    return (gaining.length > 0 ? gaining : dropping).map((id) => problem(id, message));
  }
  if (registration?.locationRequired) return gaining.map((id) => problem(id, chooseLocationFirstMessage));
  const locationId = registration ? registration.location?.id ?? null : input.target.kind === "DRAFT" ? input.target.locationId : null;

  const attendeeId = input.target.kind === "REGISTRATION" ? input.target.attendeeId : null;
  const registered = registration?.attendees.find((attendee) => attendee.id === attendeeId) ?? null;
  let person: SelectingAttendee;
  if (registered) {
    person = { ...registered, ageOnEventDate: input.ageOnEventDate };
  } else {
    const member = memberId ? await prisma.clubRosterMember.findUnique({ where: { id: memberId }, select: { attendeeType: true } }) : null;
    const requirements = memberId
      ? (await loadMemberRequirements(prisma, [memberId], await eventPrerequisiteHonorIds(prisma, eventId))).get(memberId)
      : undefined;
    person = {
      ageOnEventDate: input.ageOnEventDate,
      consumesSeat: consumesClassSeat(member?.attendeeType ?? "YOUTH"),
      classLevel: requirements?.classLevel ?? null,
      completedHonorIds: requirements?.completedHonorIds ?? [],
    };
  }

  const counts = gaining.length > 0 ? await seatCounts(prisma, eventId, { kind: "club", organizationId }, now, gaining) : null;
  const problems: ClassProblem[] = [];
  for (const id of gaining) {
    const offering = byId.get(id);
    if (!offering || !offering.isActive) {
      problems.push(problem(id, `${offering?.honorName ?? "A class on this sign-up"} is no longer offered.`));
      continue;
    }
    if (locationId !== null && !sessionVisibleAtLocation(offering.siteId, locationId)) {
      problems.push(problem(id, differentLocationMessage(offering.honorName, null)));
      continue;
    }
    if (offering.minimumAge !== null && (person.ageOnEventDate ?? 0) < offering.minimumAge) {
      problems.push(problem(id, `${offering.honorName} is for ages ${offering.minimumAge} and up.`));
      continue;
    }
    const gaps = input.confirmed.has(id)
      ? requirementGaps(person, offering).filter((gap) => !gap.confirmable)
      : requirementGaps(person, offering);
    if (gaps.length > 0) {
      problems.push(problem(id, gaps.map((gap) => gap.message).join(" "), gaps.every((gap) => gap.confirmable)));
      continue;
    }
    if (person.consumesSeat === false) continue;
    if ((counts?.taken.get(id) ?? 0) + (counts?.reserved.get(id) ?? 0) >= offering.capacity) {
      problems.push(problem(id, `${offering.honorName} is full.`));
    } else if (offering.perClubLimit !== null && (counts?.clubTaken.get(id) ?? 0) + (counts?.clubReserved.get(id) ?? 0) >= offering.perClubLimit) {
      problems.push(problem(id, `${offering.honorName} allows ${offering.perClubLimit} youth per club.`));
    }
  }
  if (problems.length === 0) {
    // What is left is about the choices together (one class per session); requirements were checked above.
    const together = selectionProblem(person, wanted, byId, current, { overrides: new Map(wanted.map((id) => [id, "checked"])) });
    if (together) return (gaining.length > 0 ? gaining : [...wanted]).map((id) => problem(id, together));
  }
  return problems;
}
