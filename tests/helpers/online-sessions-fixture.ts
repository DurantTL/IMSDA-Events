/** Synthetic rows and a tiny in-memory database for the online session tests (#86). Nothing here opens a connection. */
type Row = Record<string, unknown>;

/** Returns only what a Prisma `select` asked for, so a test sees a column only if the code really selected it. */
export function project(row: Row | null, select?: Record<string, unknown>) {
  if (!row || !select) return row;
  return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]));
}

/** Distinctive addresses: if any of these appears in an output, a link leaked. */
export const LINKS = {
  join: "https://meet-join.example.test/j/JOINSECRET-91",
  host: "https://meet-host.example.test/h/HOSTSECRET-42",
  recording: "https://video-rec.example.test/r/RECSECRET-77",
} as const;
export const SECRET_MARKS = ["JOINSECRET", "HOSTSECRET", "RECSECRET"] as const;

const hour = 3_600_000;
export const NOW = new Date("2027-03-02T18:00:00Z");

export function sessionRow(sealed: { join?: string | null; host?: string | null; recording?: string | null }, extra: Row = {}): Row {
  return {
    id: "session-1",
    eventId: "event-1",
    title: "Synthetic evening session",
    description: null,
    startsAt: new Date(NOW.getTime() - hour / 2),
    endsAt: new Date(NOW.getTime() + hour / 2),
    opensMinutesBefore: 30,
    closesMinutesAfter: 30,
    sealedJoinUrl: sealed.join ?? null,
    joinUrlHint: sealed.join ? "meet-join.example.test" : null,
    sealedHostUrl: sealed.host ?? null,
    hostUrlHint: sealed.host ? "meet-host.example.test" : null,
    sealedRecordingUrl: sealed.recording ?? null,
    recordingUrlHint: sealed.recording ? "video-rec.example.test" : null,
    recordingAvailableUntil: sealed.recording ? "2027-03-10" : null,
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  };
}

export const eventRow = (extra: Row = {}): Row => ({
  id: "event-1",
  isPublished: true,
  archivedAt: null,
  timezone: "America/Chicago",
  audience: "GENERAL",
  checksAdultBackgrounds: false,
  ...extra,
});
