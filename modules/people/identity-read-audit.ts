import "server-only";

import { writeAuditLog } from "@/modules/audit/audit-service";

export const PERSON_CROSS_EVENT_READ_ACTION = "PERSON_CROSS_EVENT_READ";
/** The most ids one read entry carries; the rest is only counted. */
export const CROSS_EVENT_READ_ID_CAP = 100;

export type CrossEventReadSurface =
  | "MERGED_PERSON_VIEW"
  | "ACTIVE_MERGES_LIST"
  | "OPEN_MATCH_CANDIDATES"
  | "ATTENDEE_PROFILE_CHANGES"
  | "ATTENDEE_PROFILE_PERSONAL"
  | "ATTENDEE_ACCOUNT_SEARCH"
  | "ATTENDEE_ACCOUNT_OPENED"
  | "PERSON_COMMUNICATIONS"
  | "PERSON_COMMUNICATIONS_EXPORT"
  | "ANONYMIZATION_PERSON_SEARCH"
  | "ANONYMIZATION_PERSON_OPENED";

/**
 * Records that an identity read crossed an event boundary (#128). Ids only:
 * the actor, the surface, and the ids of what was returned. Never a name,
 * contact detail or reason. It is written before the data is handed back, and
 * a failure to write it fails the read, so a global read cannot go unrecorded.
 * `Person` is global, so these entries carry no `eventId`.
 */
export async function auditCrossEventIdentityRead(input: {
  actorUserId: string;
  surface: CrossEventReadSurface;
  entityId?: string;
  resultIds: readonly string[];
  extra?: Record<string, string | number | string[]>;
}) {
  if (!input.actorUserId) throw new Error("A cross-event identity read needs an actor to audit.");
  const resultIds = input.resultIds.slice(0, CROSS_EVENT_READ_ID_CAP);
  let extraTruncated = false;
  const extra: Record<string, string | number | string[]> = {};
  for (const [key, value] of Object.entries(input.extra ?? {})) {
    if (Array.isArray(value) && value.length > CROSS_EVENT_READ_ID_CAP) {
      extra[key] = value.slice(0, CROSS_EVENT_READ_ID_CAP);
      extraTruncated = true;
    } else extra[key] = value;
  }
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: PERSON_CROSS_EVENT_READ_ACTION,
    entityType: "PersonIdentityRead",
    entityId: input.entityId,
    summary: `Read ${input.resultIds.length} identity record(s) across events (${input.surface}).`,
    // `extra` goes first so it can never overwrite the audited count, ids or flag.
    metadata: {
      ...extra,
      surface: input.surface,
      resultCount: input.resultIds.length,
      resultIds,
      truncated: input.resultIds.length > resultIds.length || extraTruncated,
    },
  });
}
