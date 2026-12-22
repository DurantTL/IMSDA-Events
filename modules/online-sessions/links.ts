import "server-only";

import type { Prisma } from "@prisma/client";
import { openData, sealData } from "@/lib/secret-box";
import { linkHint, type LinkKind } from "@/modules/online-sessions/domain";

/**
 * The only file that seals or opens an online session's links (#86). Each kind has its own key purpose, and the values are
 * sealed with the personal-data key, so a database copy shows host names only. While that key is unavailable the calls
 * throw `DataKeyUnavailableError` and nothing is written.
 */
const PURPOSES: Record<LinkKind, string> = {
  join: "online-session:join-url",
  host: "online-session:host-url",
  recording: "online-session:recording-url",
};

export const sealedColumnByKind = {
  join: "sealedJoinUrl",
  host: "sealedHostUrl",
  recording: "sealedRecordingUrl",
} as const;

export const hintColumnByKind = {
  join: "joinUrlHint",
  host: "hostUrlHint",
  recording: "recordingUrlHint",
} as const;

/** The stored columns for a new link, or for removing one (null). */
export function sealedLinkColumns(kind: LinkKind, url: string | null) {
  return {
    [sealedColumnByKind[kind]]: url === null ? null : sealData(url, PURPOSES[kind]),
    [hintColumnByKind[kind]]: url === null ? null : linkHint(url),
  };
}

export function openLink(kind: LinkKind, sealed: string) {
  return openData(sealed, PURPOSES[kind]);
}

type LinkReader = Pick<Prisma.TransactionClient, "onlineSession">;

/** One named link of one session of one event, opened, or null when none is saved. Reads that column only. */
export async function readLink(client: LinkReader, eventId: string, sessionId: string, kind: LinkKind): Promise<{ url: string | null } | null> {
  const column = sealedColumnByKind[kind];
  const row = await client.onlineSession.findFirst({
    where: { id: sessionId, eventId },
    select: { [column]: true },
  }) as Partial<Record<typeof column, string | null>> | null;
  if (!row) return null;
  const sealed = row[column];
  return { url: sealed ? openLink(kind, sealed) : null };
}
