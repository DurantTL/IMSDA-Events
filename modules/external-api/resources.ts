import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { listPublishedEventContentSections } from "@/modules/events/content-repository";
import { scheduleDataSchema } from "@/modules/events/content-schemas";

/**
 * What the outside API may read (#238). Each answer is built field by field from a narrow `select`: never return a
 * database row or a staff view. No contact details, birth dates, ages, form answers, money, notes, lodging, health,
 * church or guardian data. Every query is filtered by the event the key was authorized for.
 */
export type ApiEvent = {
  id: string;
  slug: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  location: string | null;
  published: boolean;
  schedule: Array<{ heading: string; rows: Array<{ day: string; time: string; title: string; location: string; description: string }> }>;
};

export type ApiRegistration = {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  registrantName: { firstName: string; lastName: string };
  attendees: Array<{ id: string; firstName: string; lastName: string; attendeeType: string; status: string }>;
};

export type ApiCheckIn = { attendeeId: string; state: "CHECKED_IN" | "UNDONE"; checkedInAt: string };

export type ApiPage<T> = { data: T[]; nextCursor: string | null };

/** Drafts are unfinished and are never shared. */
export const apiRegistrationStatuses = ["SUBMITTED", "CONFIRMED", "WAITLISTED", "CANCELLED"] as const;

export async function readApiEvent(eventId: string): Promise<ApiEvent | null> {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, name: true, startsAt: true, endsAt: true, timezone: true, location: true, isPublished: true },
  });
  if (!event) return null;
  // The schedule is what the public page shows: nothing until the event is published.
  const sections = event.isPublished ? await listPublishedEventContentSections(event.id) : [];
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    timezone: event.timezone,
    location: event.location,
    published: event.isPublished,
    schedule: sections.flatMap((section) => {
      if (section.kind !== "SCHEDULE" || section.placement === "REGISTRATION_FORM") return [];
      const parsed = scheduleDataSchema.safeParse(section.data);
      if (!parsed.success) return [];
      return [{
        heading: section.title,
        rows: parsed.data.rows.map((row) => ({ day: row.day, time: row.time, title: row.title, location: row.location, description: row.description })),
      }];
    }),
  };
}

type NameSource = { firstName: string; lastName: string; anonymizedAt: Date | null };

/** The name as entered on this registration, unless the person has since been anonymized. */
function nameFrom(snapshot: Prisma.JsonValue, person: NameSource) {
  const record = !person.anonymizedAt && snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : {};
  return {
    firstName: typeof record.firstName === "string" ? record.firstName.trim() : person.firstName,
    lastName: typeof record.lastName === "string" ? record.lastName.trim() : person.lastName,
  };
}

const nameSelect = { firstName: true, lastName: true, anonymizedAt: true } as const;

function page<Row, Item>(rows: Row[], limit: number, idOf: (row: Row) => string, map: (row: Row) => Item): ApiPage<Item> {
  const shown = rows.slice(0, limit);
  return { data: shown.map(map), nextCursor: rows.length > limit ? encodeApiCursor(idOf(shown[shown.length - 1]!)) : null };
}

/** What an id looks like, in a cursor or a request body. */
export const apiIdPattern = /^[A-Za-z0-9_-]{1,100}$/;

export function encodeApiCursor(id: string) {
  return Buffer.from(id, "utf8").toString("base64url");
}

/** The id the next page starts after, or null for a cursor this API did not make. */
export function decodeApiCursor(cursor: string) {
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  return apiIdPattern.test(id) && encodeApiCursor(id) === cursor ? id : null;
}

export async function listApiRegistrations(eventId: string, options: { after: string | null; limit: number }): Promise<ApiPage<ApiRegistration>> {
  const rows = await getPrisma().registration.findMany({
    where: { eventId, status: { in: [...apiRegistrationStatuses] }, ...(options.after ? { id: { gt: options.after } } : {}) },
    orderBy: { id: "asc" },
    take: options.limit + 1,
    select: {
      id: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      contactSnapshot: true,
      accountHolderPerson: { select: nameSelect },
      attendees: {
        // A coach counted with another team of the same club is listed once, with that team (#2080).
        where: { countsForEvent: true },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, attendeeType: true, profileSnapshot: true, person: { select: nameSelect } },
      },
    },
  });
  return page(rows, options.limit, (row) => row.id, (row) => ({
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    registrantName: nameFrom(row.contactSnapshot, row.accountHolderPerson),
    attendees: row.attendees.map((attendee) => ({
      id: attendee.id,
      ...nameFrom(attendee.profileSnapshot, attendee.person),
      attendeeType: attendee.attendeeType,
      status: row.status,
    })),
  }));
}

/** One entry per attendee who has ever been checked in: the current state, from their latest check-in. */
export async function listApiCheckIns(eventId: string, options: { after: string | null; limit: number }): Promise<ApiPage<ApiCheckIn>> {
  const rows = await getPrisma().registrationAttendee.findMany({
    where: { eventId, checkIns: { some: { eventId } }, ...(options.after ? { id: { gt: options.after } } : {}) },
    orderBy: { id: "asc" },
    take: options.limit + 1,
    select: {
      id: true,
      checkIns: { where: { eventId }, orderBy: { checkedInAt: "desc" }, take: 1, select: { checkedInAt: true, undoneAt: true } },
    },
  });
  return page(rows, options.limit, (row) => row.id, (row) => ({
    attendeeId: row.id,
    state: row.checkIns[0]!.undoneAt ? "UNDONE" : "CHECKED_IN",
    checkedInAt: row.checkIns[0]!.checkedInAt.toISOString(),
  }));
}
