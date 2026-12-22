import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = {
  registrationFormVersion: { findMany: vi.fn() },
  registration: { findMany: vi.fn() },
  honorInstructorTrack: { findFirst: vi.fn() },
  honorInstructorClass: { count: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/background-checks/repository", () => ({
  currentCheckStateForPerson: vi.fn(async () => "MISSING"),
  namesAgree: vi.fn(),
}));

import { getFormTemplate } from "@/modules/forms/definition";
import { instructorClassesSchema, instructorInviteSchema } from "@/modules/honors/instructor-api";
import { instructorInviteEmail, STERLING_TRACK_WARNING_MESSAGE } from "@/modules/honors/instructor-domain";
import { getInstructorTrackRoster } from "@/modules/honors/instructor-repository";
import { TRACK_ROSTER_ROW_KEYS, clubFromAnswers, mergeTrackChoices, trackChoicesFromDefinition } from "@/modules/honors/instructor-track-domain";

const definition = getFormTemplate("leadership_weekend")!.definition;
const eventAt = (endsAt: string) => ({ personId: "person-1", eventId: "event-1", event: { name: "Sample Leadership Weekend", endsAt: new Date(endsAt) } });
const now = new Date("2027-09-10T12:00:00Z");

function registration(status: string, attendees: Array<{ first: string; track: string; counts?: boolean }>) {
  return {
    status,
    operations: [],
    publicFormSubmission: { responses: { pathfinder_club: "Not listed", pathfinder_club_other: "Sample Eagles", church_name: "Sample Church" }, attendeeResponses: [], formVersion: { definition } },
    attendees: attendees.map((attendee) => ({
      countsForEvent: attendee.counts ?? true,
      formResponses: { training_track: attendee.track, food_allergies: "Sample allergy", gender: "Female" },
      person: { firstName: attendee.first, lastName: "Sample" },
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.registrationFormVersion.findMany.mockResolvedValue([{ definition }]);
  db.honorInstructorClass.count.mockResolvedValue(0);
  db.honorInstructorTrack.findFirst.mockResolvedValue({ choice: "Master Guide", instructor: eventAt("2027-09-05T12:00:00Z") });
  db.registration.findMany.mockResolvedValue([registration("SUBMITTED", [
    { first: "Bea", track: "Master Guide" }, { first: "Cal", track: "New Directors" }, { first: "Ada", track: "Master Guide" }, { first: "Dee", track: "Master Guide", counts: false },
  ])]);
});

describe("training track choices", () => {
  it("come from the per-attendee training_track question, without N/A", () => {
    const choices = trackChoicesFromDefinition(definition).map((choice) => choice.value);
    expect(choices).toContain("Master Guide");
    expect(choices).not.toContain("N/A");
    expect(mergeTrackChoices([definition, definition, {}])).toHaveLength(choices.length);
  });

  it("reads the club the registrant named", () => {
    expect(clubFromAnswers(definition, { pathfinder_club: "Sample Club" }, {})).toBe("Sample Club");
    expect(clubFromAnswers(definition, { pathfinder_club: "Not listed", pathfinder_club_other: "Typed Club" }, {})).toBe("Typed Club");
    expect(clubFromAnswers(definition, {}, {})).toBe("No club listed");
  });

  it("need at least one class or track on the staff requests", () => {
    const person = { firstName: "Ina", lastName: "Sample", email: "ina@example.test" };
    expect(instructorInviteSchema.safeParse({ ...person, offeringIds: [], tracks: ["Master Guide"] }).success).toBe(true);
    expect(instructorInviteSchema.safeParse({ ...person, offeringIds: [] }).success).toBe(false);
    expect(instructorClassesSchema.safeParse({ offeringIds: [], tracks: [] }).success).toBe(false);
    expect(instructorClassesSchema.safeParse({ offeringIds: ["o1"] }).success).toBe(true);
  });
});

describe("track roster", () => {
  it("gives the assigned teacher name and club only, from active registrations of that track", async () => {
    const view = await getInstructorTrackRoster("account-1", "track-1", now);
    expect(db.honorInstructorTrack.findFirst.mock.calls[0]![0].where).toEqual({ id: "track-1", instructor: { attendeeAccountId: "account-1", acceptedAt: { not: null }, revokedAt: null } });
    expect(db.registration.findMany.mock.calls[0]![0].where).toEqual({ eventId: "event-1", status: { in: ["SUBMITTED", "CONFIRMED"] } });
    expect(view.rows.map((row) => `${row.firstName} ${row.clubName}`)).toEqual(["Ada Sample Eagles", "Bea Sample Eagles"]);
    for (const row of view.rows) expect(Object.keys(row).sort()).toEqual([...TRACK_ROSTER_ROW_KEYS].sort());
    expect(JSON.stringify(view)).not.toMatch(/allergy|Female|Sample Church/);
    expect(view.sterlingWarning).toBe(STERLING_TRACK_WARNING_MESSAGE);
  });

  it("answers a track that isn't theirs like one that doesn't exist, and closes 14 days after the event", async () => {
    db.honorInstructorTrack.findFirst.mockResolvedValueOnce(null);
    await expect(getInstructorTrackRoster("account-2", "track-1", now)).rejects.toMatchObject({ code: "NOT_ASSIGNED", status: 404 });
    await expect(getInstructorTrackRoster("account-1", "track-1", new Date("2027-09-20T12:00:00Z"))).rejects.toMatchObject({ code: "ROSTER_CLOSED" });
    expect(db.registration.findMany).not.toHaveBeenCalled();
  });
});

describe("invite email for a teacher with only tracks", () => {
  it("names the event and tracks, never Honors Weekend or attendance marking", () => {
    const email = instructorInviteEmail({
      name: "Ina Sample", email: "ina@example.test", eventName: "Sample Leadership Weekend", classNames: ["Master Guide"],
      trackOnly: true, signUpUrl: "https://example.test/up", signInUrl: "https://example.test/in",
    });
    expect(`${email.subject} ${email.bodyText}`).not.toMatch(/Honors|mark attendance/i);
    expect(email.bodyText).toContain("only your own tracks");
  });
});
