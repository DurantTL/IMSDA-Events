import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventRow, LINKS, project, SECRET_MARKS, sessionRow } from "./helpers/online-sessions-fixture";

/** Online sessions (#86): pure rules, staff writes, and that a link never leaves through anything but an allowed click. */

const mocks = vi.hoisted(() => ({
  event: {} as Record<string, unknown>,
  sessions: [] as Record<string, unknown>[],
  settings: null as Record<string, unknown> | null,
  moduleOn: true,
  audit: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-key-for-online-session-tests-only", APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<Record<string, unknown>>()), logError: mocks.logError }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn }));
vi.mock("@/lib/prisma", () => {
  const find = (where: { id?: string; eventId?: string }) => mocks.sessions.find((row) => row.id === where.id && row.eventId === where.eventId) ?? null;
  const client = {
    event: {
      findUnique: async ({ select }: { select: Record<string, unknown> }) => project(mocks.event, select),
      findFirst: async ({ select }: { select: Record<string, unknown> }) => (mocks.event.isPublished && !mocks.event.archivedAt ? project(mocks.event, select) : null),
    },
    onlineEventSettings: {
      findUnique: async ({ select }: { select: Record<string, unknown> }) => project(mocks.settings, select),
      upsert: async () => ({}),
    },
    onlineSession: {
      findFirst: async ({ where, select }: { where: { id: string; eventId: string }; select: Record<string, unknown> }) => project(find(where), select),
      findMany: async ({ select }: { select: Record<string, unknown> }) => mocks.sessions.map((row) => project(row, select)),
      create: mocks.create,
      update: mocks.update,
      deleteMany: async ({ where }: { where: { id: string; eventId: string } }) => ({ count: find(where) ? 1 : 0 }),
    },
    $queryRaw: async () => [],
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { OnlineSessionsCard } from "@/components/online-sessions-card";
import { loadAttendeeOnlineView, loadPublicOnlineSchedule } from "@/modules/online-sessions/attendee-view";
import {
  containsWebAddress, formatLastDay, instantToLocal, isYouthEvent, joinOpensAt, localToInstant, meetingLinkSchema, recordingAvailable, sameLink, sessionPhase,
} from "@/modules/online-sessions/domain";
import { openLink, sealedLinkColumns } from "@/modules/online-sessions/links";
import { createOnlineSession, deleteOnlineSession, loadStaffOnlineSetup, revealLink, updateOnlineSession } from "@/modules/online-sessions/repository";

const CENTRAL = "America/Chicago";
const sealed = () => ({
  join: sealedLinkColumns("join", LINKS.join).sealedJoinUrl as string,
  host: sealedLinkColumns("host", LINKS.host).sealedHostUrl as string,
  recording: sealedLinkColumns("recording", LINKS.recording).sealedRecordingUrl as string,
});
const noLinks = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const mark of SECRET_MARKS) expect(text).not.toContain(mark);
  expect(text).not.toContain("d1.");
  expect(text).not.toContain("v1.");
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.event = eventRow();
  mocks.settings = { format: "HYBRID", fallbackInstructions: "Call the synthetic help desk." };
  mocks.sessions = [sessionRow(sealed())];
  mocks.moduleOn = true;
  mocks.create.mockResolvedValue({ id: "session-new" });
  mocks.update.mockResolvedValue({});
});

describe("join window and recording days", () => {
  const session = { startsAt: new Date("2027-03-02T18:00:00Z"), endsAt: new Date("2027-03-02T19:00:00Z"), opensMinutesBefore: 30, closesMinutesAfter: 15 };

  it("opens at the first instant and closes at the last", () => {
    const at = (iso: string) => sessionPhase(session, new Date(iso));
    expect(at("2027-03-02T17:29:59Z")).toBe("UPCOMING");
    expect(at("2027-03-02T17:30:00Z")).toBe("OPEN");
    expect(at("2027-03-02T19:14:59Z")).toBe("OPEN");
    expect(at("2027-03-02T19:15:00Z")).toBe("ENDED");
    expect(joinOpensAt(session).toISOString()).toBe("2027-03-02T17:30:00.000Z");
  });

  it("reads typed times in the event's zone on both sides of a daylight-saving change", () => {
    expect(localToInstant("2027-03-13T18:00", CENTRAL)!.toISOString()).toBe("2027-03-14T00:00:00.000Z");
    expect(localToInstant("2027-03-15T18:00", CENTRAL)!.toISOString()).toBe("2027-03-15T23:00:00.000Z");
    for (const local of ["2027-03-13T18:00", "2027-03-14T03:30", "2027-11-07T23:59"]) {
      expect(instantToLocal(localToInstant(local, CENTRAL)!, CENTRAL)).toBe(local);
    }
  });

  it("offers a recording from the end through the whole last day in the event's zone", () => {
    const recording = { endsAt: session.endsAt, recordingAvailableUntil: "2027-03-03" };
    expect(recordingAvailable(recording, new Date("2027-03-02T18:59:59Z"), CENTRAL)).toBe(false);
    expect(recordingAvailable(recording, new Date("2027-03-02T19:00:00Z"), CENTRAL)).toBe(true);
    expect(recordingAvailable(recording, new Date("2027-03-04T05:59:59Z"), CENTRAL)).toBe(true);
    expect(recordingAvailable(recording, new Date("2027-03-04T06:00:00Z"), CENTRAL)).toBe(false);
    expect(recordingAvailable({ endsAt: session.endsAt, recordingAvailableUntil: null }, new Date("2027-03-03T00:00:00Z"), CENTRAL)).toBe(false);
    expect(formatLastDay("2027-03-03")).toBe("March 3");
  });

  it("counts club events and events that check adults' backgrounds as youth events", () => {
    expect(isYouthEvent({ audience: "CLUB", checksAdultBackgrounds: false })).toBe(true);
    expect(isYouthEvent({ audience: "GENERAL", checksAdultBackgrounds: true })).toBe(true);
    expect(isYouthEvent({ audience: "GENERAL", checksAdultBackgrounds: false })).toBe(false);
  });
});

describe("link rules", () => {
  it("accepts https only, with no user name or password, up to 2000 characters", () => {
    expect(meetingLinkSchema.safeParse(LINKS.join).success).toBe(true);
    for (const bad of ["http://meet.example.test/a", "javascript:alert(1)", "https://user:pw@meet.example.test/a", "https://user@meet.example.test/", "meet.example.test/a", "", `https://meet.example.test/${"a".repeat(2000)}`]) {
      const result = meetingLinkSchema.safeParse(bad);
      expect(result.success, bad).toBe(false);
      if (bad && !result.success) expect(result.error.issues.map((issue) => issue.message).join(" ")).not.toContain(bad);
    }
    expect(sameLink("https://MEET.example.test/a", "https://meet.example.test/a")).toBe(true);
  });

  it("seals each kind under its own key purpose, keeping only the host name", () => {
    const columns = sealedLinkColumns("join", LINKS.join);
    expect(columns.joinUrlHint).toBe("meet-join.example.test");
    noLinks(columns.joinUrlHint);
    expect(openLink("join", columns.sealedJoinUrl as string)).toBe(LINKS.join);
    expect(() => openLink("host", columns.sealedJoinUrl as string)).toThrow();
    expect(sealedLinkColumns("join", null)).toEqual({ sealedJoinUrl: null, joinUrlHint: null });
  });
});

describe("nothing shows a link except an allowed click", () => {
  it("leaves every link out of the staff list, the attendee view, the public schedule and the rendered card", async () => {
    const staff = await loadStaffOnlineSetup("event-1");
    noLinks(staff);
    expect(staff.sessions[0].links.join).toBe("meet-join.example.test");

    const attendee = await loadAttendeeOnlineView({ eventId: "event-1" }, new Date("2027-03-02T18:00:00Z"));
    noLinks(attendee);
    expect(JSON.stringify(attendee)).not.toContain("example.test");
    expect(attendee!.sessions[0].join.state).toBe("OPEN");

    const publicSchedule = await loadPublicOnlineSchedule("synthetic-event");
    noLinks(publicSchedule);
    expect(JSON.stringify(publicSchedule)).not.toContain("example.test");
    expect(JSON.stringify(publicSchedule)).not.toContain("help desk");

    const html = renderToStaticMarkup(createElement(OnlineSessionsCard, { view: attendee!, endpointBase: "/api/public/manage/token/online-sessions" }));
    noLinks(html);
    expect(html).not.toContain("example.test");
    expect(html).toContain("Call the synthetic help desk.");
  });

  it("says when joining opens, when it ended, and when no link is saved", async () => {
    const view = async (iso: string) => (await loadAttendeeOnlineView({ eventId: "event-1" }, new Date(iso)))!.sessions[0];
    expect((await view("2027-03-02T15:00:00Z")).join).toEqual({ state: "OPENS", label: "Opens at 11:00 AM CST" });
    expect((await view("2027-03-03T15:00:00Z")).join.label).toBe("Ended");
    expect((await view("2027-03-03T15:00:00Z")).recording).toEqual({ label: "Watch recording until March 10" });
    mocks.sessions = [sessionRow({})];
    expect((await view("2027-03-02T18:00:00Z")).join.label).toBe("Link not added yet");
  });

  it("shows nothing when the module is off, unpublished or archived, except to the staff preview", async () => {
    mocks.moduleOn = false;
    expect(await loadAttendeeOnlineView({ eventId: "event-1" })).toBeNull();
    expect(await loadPublicOnlineSchedule("synthetic-event")).toBeNull();
    mocks.moduleOn = true;
    mocks.event = eventRow({ isPublished: false });
    expect(await loadAttendeeOnlineView({ eventId: "event-1" })).toBeNull();
    expect(await loadAttendeeOnlineView({ eventId: "event-1", staffPreview: true })).not.toBeNull();
    mocks.event = eventRow({ archivedAt: new Date() });
    expect(await loadAttendeeOnlineView({ eventId: "event-1" })).toBeNull();
  });

  it("offers no recording on a youth event, even one saved earlier", async () => {
    mocks.event = eventRow({ checksAdultBackgrounds: true });
    const attendee = await loadAttendeeOnlineView({ eventId: "event-1" }, new Date("2027-03-03T15:00:00Z"));
    expect(attendee!.sessions[0].recording).toBeNull();
    const staff = await loadStaffOnlineSetup("event-1");
    expect(staff.youth).toBe(true);
    expect(staff.sessions[0].links.recording).toBeNull();
    await expect(revealLink("event-1", "session-1", "u1", "recording")).rejects.toThrow("No link is saved there.");
  });
});

const times = { startsAt: "2027-03-02T12:00", endsAt: "2027-03-02T13:00" };

describe("staff writes", () => {
  it("refuses a host link equal to the join or recording link without repeating it", async () => {
    for (const body of [{ joinUrl: LINKS.host, hostUrl: LINKS.host }, { hostUrl: LINKS.recording, recordingUrl: LINKS.recording, recordingAvailableUntil: "2027-03-05" }]) {
      const error = await createOnlineSession("event-1", "u1", { title: "New", ...times, ...body }).catch((failure: Error) => failure);
      expect((error as Error).message).toContain("host link must be different");
      noLinks((error as Error).message);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("compares a single changed link with the stored ones", async () => {
    await expect(updateOnlineSession("event-1", "session-1", "u1", { joinUrl: LINKS.host })).rejects.toThrow("host link must be different");
    await expect(updateOnlineSession("event-1", "session-1", "u1", { hostUrl: LINKS.join })).rejects.toThrow("host link must be different");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("audits ids and changed field names only", async () => {
    await createOnlineSession("event-1", "u1", { title: "New secret title", ...times, joinUrl: LINKS.join });
    await updateOnlineSession("event-1", "session-1", "u1", { title: "Renamed", joinUrl: "https://meet-join.example.test/j/JOINSECRET-NEW", hostUrl: null });
    await deleteOnlineSession("event-1", "session-1", "u1");
    await revealLink("event-1", "session-1", "u1", "join");
    const entries = mocks.audit.mock.calls.map(([entry]) => entry);
    expect(entries.map((entry) => entry.action)).toEqual(["ONLINE_SESSION_CREATED", "ONLINE_SESSION_UPDATED", "ONLINE_SESSION_DELETED", "ONLINE_SESSION_LINK_VIEWED"]);
    expect(entries[1].metadata).toEqual({ eventId: "event-1", sessionId: "session-1", changedFields: ["title", "joinUrl", "hostUrl"] });
    expect(entries[3].metadata).toEqual({ eventId: "event-1", sessionId: "session-1", kind: "join" });
    noLinks(entries);
    expect(JSON.stringify(entries)).not.toContain("secret title");
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({ sealedHostUrl: null, hostUrlHint: null });
    noLinks(mocks.create.mock.calls[0][0].data.joinUrlHint);
  });

  it("needs a last day for a recording, not before the session ends, and refuses recordings on youth events", async () => {
    await expect(createOnlineSession("event-1", "u1", { title: "R", ...times, recordingUrl: LINKS.recording })).rejects.toThrow("Choose the last day");
    await expect(createOnlineSession("event-1", "u1", { title: "R", ...times, recordingUrl: LINKS.recording, recordingAvailableUntil: "2027-03-01" })).rejects.toThrow("can't be before");
    await expect(createOnlineSession("event-1", "u1", { title: "R", startsAt: times.endsAt, endsAt: times.startsAt })).rejects.toThrow("end after it starts");
    mocks.event = eventRow({ audience: "CLUB" });
    await expect(createOnlineSession("event-1", "u1", { title: "R", ...times, recordingUrl: LINKS.recording, recordingAvailableUntil: "2027-03-05" })).rejects.toThrow("aren't offered");
    await expect(updateOnlineSession("event-1", "session-1", "u1", { recordingUrl: LINKS.recording })).rejects.toThrow("aren't offered");
    expect(mocks.create).not.toHaveBeenCalled();
    // An unrelated edit of a youth event's older row still saves.
    await updateOnlineSession("event-1", "session-1", "u1", { title: "Renamed" });
    expect(mocks.update).toHaveBeenCalled();
  });
});

describe("review fixes", () => {
  it("spots web addresses in a title without refusing ordinary punctuation", () => {
    for (const title of ["See www.example.test", "meet.example.test/j/1", "Join at video.example.org/live tonight", "HTTPS://x"]) {
      expect(containsWebAddress(title), title).toBe(true);
    }
    for (const title of ["Q&A: Faith, hope/love", "9 a.m./p.m. rooms", "Room 2.5/3", "Meet at Bldg. A/B", "St. John 3:16"]) {
      expect(containsWebAddress(title), title).toBe(false);
    }
  });

  it("treats a fragment, an empty query and a trailing slash as the same link", () => {
    for (const other of ["https://meet.example.test/j/1#host", "https://meet.example.test/j/1?", "https://MEET.example.test/j/1/"]) {
      expect(sameLink("https://meet.example.test/j/1", other), other).toBe(true);
    }
    expect(sameLink("https://meet.example.test/j/1", "https://meet.example.test/j/1?pwd=host")).toBe(false);
  });

  it("says Opens on for another day and keeps the card's change times", async () => {
    const early = await loadAttendeeOnlineView({ eventId: "event-1" }, new Date("2027-03-01T15:00:00Z"));
    expect(early?.sessions[0].join.label).toBe("Opens March 2 at 11:00 AM CST");
    expect(early?.readAt).toBe("2027-03-01T15:00:00.000Z");
    expect(early?.sessions[0].changesAt).toHaveLength(3);
  });

  it("refuses a web address in a title on create and edit", async () => {
    const title = "Join http://meet.example.test/j/1";
    await expect(createOnlineSession("event-1", "u1", { title, startsAt: "2027-03-02T18:00", endsAt: "2027-03-02T19:00" })).rejects.toThrow();
    await expect(updateOnlineSession("event-1", "session-1", "u1", { title })).rejects.toThrow();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([["omitted", false], ["sent back unchanged", true]])("keeps the stored instants in the repeated autumn hour when times are %s", async (_label, resend) => {
    // 1:30 AM happens twice on November 7, 2027 in Central time; these are the second one.
    const startsAt = new Date("2027-11-07T07:30:00Z");
    const endsAt = new Date("2027-11-07T07:45:00Z");
    mocks.sessions = [sessionRow(sealed(), { startsAt, endsAt, recordingAvailableUntil: "2027-11-30" })];
    await updateOnlineSession("event-1", "session-1", "u1", { title: "Renamed", ...(resend ? { startsAt: "2027-11-07T01:30", endsAt: "2027-11-07T01:45" } : {}) });
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({ startsAt, endsAt });
  });
});

describe("source guards", () => {
  function walk(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) return walk(full);
      return /\.(ts|tsx)$/.test(name) ? [full.split(path.sep).join("/")] : [];
    });
  }
  const files = ["app", "components", "modules"].flatMap(walk);

  it("opens and seals online links in links.ts only", () => {
    const offenders = files.filter((file) => file !== "modules/online-sessions/links.ts"
      && file !== "modules/security/sealed-columns.ts" && /online-session:(join|host|recording)-url/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
    const opening = files.filter((file) => file.includes("online-session") && file !== "modules/online-sessions/links.ts" && /\b(openData|sealData|openLink)\(/.test(readFileSync(file, "utf8")));
    expect(opening).toEqual([]);
  });

  it("keeps the host link out of every attendee and public file", () => {
    const attendeeFiles = [
      "modules/online-sessions/access.ts",
      "modules/online-sessions/attendee-view.ts",
      "modules/online-sessions/attendee-response.ts",
      "components/online-sessions-card.tsx",
      "components/public-event-landing-view.tsx",
      ...files.filter((file) => /^app\/(api\/(public|attendee)\/.*online-sessions|\(public\))/.test(file)),
    ];
    expect(attendeeFiles.length).toBeGreaterThan(8);
    for (const file of attendeeFiles) expect(readFileSync(file, "utf8"), file).not.toMatch(/sealedHostUrl|hostUrlHint|readLink\([^)]*"host"/);
  });

  it("removes sessions with their event and never copies them when an event is cloned", () => {
    const sql = readFileSync("prisma/migrations/20270214000000_online_sessions/migration.sql", "utf8");
    expect(sql.match(/REFERENCES "Event"\("id"\) ON DELETE CASCADE/g)).toHaveLength(2);
    for (const file of files.filter((name) => name.startsWith("modules/event-clones/") || name.startsWith("modules/events/"))) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/onlineSession\.|onlineEventSettings\./);
    }
  });
});
