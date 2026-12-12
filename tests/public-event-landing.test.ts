import { describe, expect, it } from "vitest";
import {
  buildPublicEventAnnouncementFeed,
  describePublicEventLifecycle,
  formatPublicEventSchedule,
  publicEventWebsiteLinks,
  summarizePublicRegistrationForm,
} from "@/modules/events/public-domain";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";

const baseEvent = {
  isPublished: true, archivedAt: null, lifecycleState: null,
  timezone: "America/Chicago",
  capacity: 100,
  registrationOpensOn: "2026-08-01",
  registrationClosesOn: "2026-09-30",
  waitlistEnabled: true,
};

describe("public event landing domain", () => {
  it("describes upcoming, open, closed, full, and waitlist states", () => {
    expect(describePublicEventLifecycle(
      baseEvent,
      10,
      new Date("2026-07-31T18:00:00.000Z"),
    )).toMatchObject({
      state: "UPCOMING",
      ctaEnabled: false,
      statusLabel: "Registration opens tomorrow",
    });

    expect(describePublicEventLifecycle(
      baseEvent,
      99,
      new Date("2026-08-01T18:00:00.000Z"),
    )).toMatchObject({
      state: "OPEN",
      ctaEnabled: true,
      remainingSpots: 1,
    });

    expect(describePublicEventLifecycle(
      baseEvent,
      100,
      new Date("2026-08-01T18:00:00.000Z"),
    )).toMatchObject({
      state: "WAITLIST",
      ctaLabel: "Join the waitlist",
      ctaEnabled: true,
    });

    expect(describePublicEventLifecycle(
      { ...baseEvent, waitlistEnabled: false },
      100,
      new Date("2026-08-01T18:00:00.000Z"),
    )).toMatchObject({
      state: "FULL",
      ctaEnabled: false,
    });

    expect(describePublicEventLifecycle(
      baseEvent,
      80,
      new Date("2026-10-01T18:00:00.000Z"),
    )).toMatchObject({
      state: "CLOSED",
      ctaEnabled: false,
    });
  });

  it("turns a published definition into a friendly registration choice", () => {
    const definition = registrationFormDefinitionSchema.parse({
      title: "Household retreat registration",
      description: "Register everyone attending from your household.",
      confirmationMessage: "Registration received.",
      attendeeRoster: {
        enabled: true,
        minAttendees: 1,
        maxAttendees: 6,
        attendeeLabel: "Guest",
        addButtonLabel: "Add another guest",
      },
      payment: {
        enabled: true,
        currency: "USD",
        paymentMethodFieldKey: "payment_method",
        cardOptionValue: "Card",
        percentageBasisPoints: 290,
        fixedFeeCents: 30,
        passFeeToRegistrant: true,
      },
      sections: [{
        id: "attendees",
        title: "Guests",
        description: "",
        fields: [
          { id: "first_name", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
          { id: "last_name", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
          { id: "email_address", key: "email", label: "Email", helpText: "", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
          { id: "payment_choice", key: "payment_method", label: "Payment method", helpText: "", type: "RADIO", scope: "REGISTRATION", required: true, options: ["Pay later", "Card"] },
        ],
      }],
    });

    expect(summarizePublicRegistrationForm(definition)).toEqual({
      title: "Household retreat registration",
      description: "Register everyone attending from your household.",
      isRoster: true,
      audienceLabel: "Guest roster",
      highlights: ["Add up to 6 guests", "1 section", "Includes fee calculation"],
    });
  });

  it("formats the event schedule in the event timezone", () => {
    expect(formatPublicEventSchedule(
      new Date("2026-10-09T21:00:00.000Z"),
      new Date("2026-10-11T17:00:00.000Z"),
      "America/Chicago",
    )).toEqual({
      dateLabel: "October 9 – 11, 2026",
      timeLabel: "Fri 4:00 PM – Sun 12:00 PM CDT",
    });
  });

  it("shows only the day when an event was saved with no times", () => {
    expect(formatPublicEventSchedule(
      new Date("2027-01-16T12:00:00.000Z"),
      new Date("2027-01-16T12:00:00.000Z"),
      "America/Chicago",
    )).toEqual({ dateLabel: "January 16, 2027", timeLabel: "Saturday" });
  });

  it("reads a one-day event's hours once, and a multi-day event's days next to its times (#1205)", () => {
    expect(formatPublicEventSchedule(
      new Date("2026-10-10T14:00:00.000Z"),
      new Date("2026-10-10T22:00:00.000Z"),
      "America/Chicago",
    )).toEqual({
      dateLabel: "October 10, 2026",
      timeLabel: "Saturday, 9:00 AM – 5:00 PM CDT",
    });
  });

  it("uses the known legacy event page and drops the link when none exists (#467)", () => {
    // A legacy page is a path on the organization's own website from Platform settings, never a fixed host (#2026).
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, "https://imsda.org")).toEqual({
      detailsUrl: "https://imsda.org/event/womens-retreat-3/",
    });
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, "https://www.example.org/").detailsUrl)
      .toBe("https://www.example.org/event/womens-retreat-3/");
    expect(publicEventWebsiteLinks("womens-retreat-2026").detailsUrl).toBeNull();
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, "not a web address").detailsUrl).toBeNull();
    expect(publicEventWebsiteLinks("womens-retreat-2026", "https://imsda.org/custom-event/").detailsUrl)
      .toBe("https://imsda.org/custom-event/");
    // An event with no configured information URL and no known legacy page
    // gets no "More information" link at all, rather than a generic one.
    expect(publicEventWebsiteLinks("another-event").detailsUrl).toBeNull();
    expect(publicEventWebsiteLinks("another-event", null).detailsUrl).toBeNull();
    expect(publicEventWebsiteLinks("another-event", "").detailsUrl).toBeNull();
  });

  it("projects only already-published exact all-attendee announcements", () => {
    const now = new Date("2026-07-23T18:00:00.000Z");
    const candidate = {
      body: "Use the south entrance for event check-in.",
      audience: { type: "ALL_ATTENDEES" },
      placement: "HOME_BANNER",
      status: "PUBLISHED",
      priority: "IMPORTANT" as const,
      publishedAt: new Date("2026-07-22T13:30:00.000Z"),
    };
    const feed = buildPublicEventAnnouncementFeed([
      { ...candidate, title: "Arrival information" },
      {
        ...candidate,
        title: "Urgent weather update",
        priority: "URGENT",
        placement: "EVENT_FEED",
        publishedAt: new Date("2026-07-21T13:30:00.000Z"),
      },
      { ...candidate, title: "Staff draft", status: "DRAFT" },
      { ...candidate, title: "Archived update", status: "ARCHIVED" },
      {
        ...candidate,
        title: "Scheduled update",
        status: "SCHEDULED",
        publishedAt: new Date("2026-07-22T13:30:00.000Z"),
      },
      {
        ...candidate,
        title: "Future publication",
        publishedAt: new Date("2026-07-24T13:30:00.000Z"),
      },
      {
        ...candidate,
        title: "Targeted update",
        audience: { type: "REGISTRATION_STATUS", statuses: ["CONFIRMED"] },
      },
      {
        ...candidate,
        title: "Audience with extra selector",
        audience: { type: "ALL_ATTENDEES", internalTag: "staff-only" },
      },
    ], "America/Chicago", now);

    expect(feed.map((announcement) => announcement.title)).toEqual([
      "Urgent weather update",
      "Arrival information",
    ]);
    expect(feed[1]).toEqual({
      title: "Arrival information",
      body: "Use the south entrance for event check-in.",
      placement: "HOME_BANNER",
      placementLabel: "Featured notice",
      priority: "IMPORTANT",
      priorityLabel: "Important",
      publishedAt: "2026-07-22T13:30:00.000Z",
      publishedLabel: "Jul 22, 2026, 8:30 AM CDT",
      isFeatured: true,
    });
    expect(JSON.stringify(feed)).not.toContain("audience");
    expect(JSON.stringify(feed)).not.toContain("status");
    expect(JSON.stringify(feed)).not.toContain("internalTag");
  });
});
