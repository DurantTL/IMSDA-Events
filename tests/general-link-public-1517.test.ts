import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public side of an Adventurer club sign-up (#1517), at the repository: the event page's general-link card, the club menu of
 * an Adventurer-only event, and the church a "Not listed" club must name, refused alike whatever the email. Synthetic data.
 */

const mocks = vi.hoisted(() => ({
  eventFindFirst: vi.fn(),
  lodging: vi.fn(),
  submissionFind: vi.fn(),
  grantFind: vi.fn(),
  organizationFindMany: vi.fn(),
  organizationFindFirst: vi.fn(),
  requireClubEvent: vi.fn(),
  publishedClubForm: vi.fn(),
  experience: vi.fn(),
  teamSettings: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/components/public-bar-help", () => ({ PublicBarHelp: () => null }));
vi.mock("@/components/public-header-session-links", () => ({ PublicHeaderSessionLinks: () => null }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    event: { findFirst: mocks.eventFindFirst },
    eventContentSection: { findMany: async () => [] },
    registrationAttendee: { count: async () => 0 },
    eventLodging: { findUnique: mocks.lodging },
    eventLocation: { findMany: async () => [] },
    generalLinkSubmission: { findUnique: mocks.submissionFind },
    clubDirectorGrant: { findFirst: mocks.grantFind },
    organization: { findMany: mocks.organizationFindMany, findFirst: mocks.organizationFindFirst },
  }),
}));
vi.mock("@/modules/club-registrations/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/club-registrations/repository")>()),
  requireClubEvent: mocks.requireClubEvent,
  publishedClubForm: mocks.publishedClubForm,
}));
vi.mock("@/modules/club-teams/settings-repository", () => ({ getTeamSettings: mocks.teamSettings }));
vi.mock("@/modules/forms/public-repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/forms/public-repository")>()),
  getPublicRegistrationExperience: mocks.experience,
}));

import { PublicEventLandingView } from "@/components/public-event-landing-view";
import { getPublicEventLanding } from "@/modules/events/public-repository";
import { defaultHubContent } from "@/modules/site-content/hub-content-domain";
import { formTemplates, registrationFormDefinitionSchema, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { CHURCH_NEEDED_MESSAGE, generalLinkChurchNeededKey, generalLinkDisplayDefinition } from "@/modules/general-link-registrations/domain";
import { getGeneralLinkExperience, submitGeneralLinkRegistration } from "@/modules/general-link-registrations/repository";
import { withDirectoryOptions } from "@/modules/organizations/directory-form-options";

const blank = registrationFormDefinitionSchema.parse(formTemplates.find((template) => template.key === "blank_club_form")!.definition);
const directory = { clubs: ["Sample Little Lambs", "Sample Pathfinders"], churches: ["Synthetic Church"], schools: [] };
const hydrated = withDirectoryOptions(blank, directory);
const now = new Date("2026-12-05T18:00:00.000Z");

/** The blank club form with one field of the roster priced. */
const priced = (definition: RegistrationFormDefinition): RegistrationFormDefinition => ({
  ...definition,
  sections: definition.sections.map((section) => ({
    ...section,
    fields: section.fields.map((field) => (field.key === "attendee_age" ? { ...field, priceCents: 500 } : field)),
  })),
});

const event = {
  id: "event-1", slug: "fun-day", name: "Synthetic Fun Day", startsAt: new Date("2027-05-16T15:00:00Z"), endsAt: new Date("2027-05-16T20:00:00Z"),
  timezone: "America/Chicago", clubKinds: ["ADVENTURER"], audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE",
  isPublished: true, archivedAt: null, registrationOpensOn: null, registrationClosesOn: null, waitlistEnabled: true, capacity: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lodging.mockResolvedValue(null);
  mocks.submissionFind.mockResolvedValue(null);
  mocks.teamSettings.mockResolvedValue(null);
  mocks.requireClubEvent.mockResolvedValue(event);
  mocks.publishedClubForm.mockResolvedValue({ slug: "club", definition: blank });
  mocks.experience.mockResolvedValue({ pricingDate: "2026-12-05", lifecycle: { phase: "OPEN" }, form: { versionId: "v1", definition: hydrated } });
});

describe("the event page's general-link card", () => {
  async function card(definition: RegistrationFormDefinition, teamSettings: Record<string, unknown> | null = null) {
    mocks.eventFindFirst.mockResolvedValue({
      ...event, location: "Synthetic Camp", locations: [], publicInfoUrl: null, supportContact: "events@example.test", announcements: [],
      generalRegistrationLinkEnabled: true, teamSettings,
      registrationForms: [{ id: "form-1", slug: "club", name: "Club", createdAt: now, versions: [{ id: "v1", versionNumber: 1, definition }] }],
    });
    const landing = (await getPublicEventLanding("fun-day", now))!;
    const markup = renderToStaticMarkup(createElement(PublicEventLandingView, {
      landing, hubContent: defaultHubContent(), autoCards: null, assetUrl: () => "",
    }));
    return { link: landing.generalLink!, markup };
  }

  it("says there is no fee only for a free event, and club rather than team without a team rule", async () => {
    const free = await card(blank);
    expect(free.link).toMatchObject({ teams: false, noCost: true });
    expect(free.markup).toContain("Register your club here without signing in. There is no fee.");

    const paid = await card(priced(blank));
    expect(paid.link).toMatchObject({ teams: false, noCost: false });
    expect(paid.markup).toContain("Register your club here without signing in. Your church is billed after the event.");
    expect(paid.markup).not.toContain("There is no fee");
  });

  it("keeps the team sentence exactly for a team event", async () => {
    const team = await card(blank, { allowMultipleTeams: true, minTeamMembers: 2, maxTeamMembers: 7, maxMemberAge: null });
    expect(team.markup).toContain("No club account yet? Register a team here without signing in. There is no fee.");
  });
});

describe("the club menu of an Adventurer-only event", () => {
  const clubOptions = (definition: RegistrationFormDefinition) => definition.sections.flatMap((section) => section.fields).find((field) => field.key === "club_name")!.options;

  beforeEach(() => {
    mocks.eventFindFirst.mockResolvedValue({ id: "event-1" });
    mocks.organizationFindMany.mockResolvedValue([{ name: "Sample Little Lambs" }]);
  });

  it("offers only Adventurer clubs and Not listed", async () => {
    const loaded = await getGeneralLinkExperience("fun-day", now);
    expect(clubOptions(loaded.experience!.form.definition)).toEqual(["Sample Little Lambs", "Not listed"]);
    expect(mocks.organizationFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ clubKind: "ADVENTURER" }) }));
  });

  it("leaves the whole directory on an event that takes both kinds", async () => {
    mocks.requireClubEvent.mockResolvedValue({ ...event, clubKinds: ["PATHFINDER", "ADVENTURER"] });
    const loaded = await getGeneralLinkExperience("fun-day", now);
    expect(clubOptions(loaded.experience!.form.definition)).toEqual(["Sample Little Lambs", "Sample Pathfinders", "Not listed"]);
  });
});

describe("the church a club that is not listed must name", () => {
  const refusal = async (email: string) => {
    mocks.eventFindFirst.mockResolvedValue({ id: "event-1" });
    return submitGeneralLinkRegistration("fun-day", {
      versionId: "v1", idempotencyKey: `key-${email}`, website: "",
      responses: { club_name: "Not listed", club_name_other: "Sample Busy Bees", director_name: "Dana Sample", email, phone: "(515) 555-0100" },
      attendees: [{ clientId: "c1", responses: { first_name: "Sam", last_name: "Tester", attendee_type: "Child" } }],
    }, {}, now).then(() => null, (error: unknown) => error as { code: string; message: string; issues: unknown });
  };

  it("is refused in the same words and issues for a club director's email and any other, before the email is looked at", async () => {
    mocks.grantFind.mockImplementation(async ({ where }: { where: { attendeeAccount: { email: { equals: string } } } }) => (
      where.attendeeAccount.email.equals === "director@example.test" ? { id: "grant-1" } : null
    ));
    const director = await refusal("director@example.test");
    const stranger = await refusal("stranger@example.test");
    expect(director).toMatchObject({ code: "INVALID_SUBMISSION", issues: [expect.objectContaining({ key: "church_name", message: CHURCH_NEEDED_MESSAGE })] });
    expect({ code: stranger!.code, message: stranger!.message, issues: stranger!.issues }).toEqual({ code: director!.code, message: director!.message, issues: director!.issues });
    expect(mocks.grantFind).not.toHaveBeenCalled();
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
  });

  it("is not asked for when the form hides the question, or has nowhere to type an unlisted church", () => {
    const change = (update: (field: RegistrationFormDefinition["sections"][number]["fields"][number]) => RegistrationFormDefinition["sections"][number]["fields"]) => ({
      ...blank, sections: blank.sections.map((section) => ({ ...section, fields: section.fields.flatMap(update) })),
    });
    expect(generalLinkChurchNeededKey(blank, {})).toBe("church_name");
    const hidden = change((field) => (field.key === "church_name" ? [{ ...field, conditional: { fieldKey: "director_name", operator: "EQUALS" as const, value: "Ask me" } }] : [field]));
    expect(generalLinkChurchNeededKey(hidden, { director_name: "Dana" })).toBeNull();
    expect(generalLinkChurchNeededKey(hidden, { director_name: "Ask me" })).toBe("church_name");
    const noBox = change((field) => (field.key === "church_name_other" ? [] : [field]));
    expect(generalLinkChurchNeededKey(noBox, {})).toBeNull();
    const shown = generalLinkDisplayDefinition(noBox, { adventurerOnly: true });
    expect(shown.sections.flatMap((section) => section.fields).find((field) => field.key === "church_name")!.helpText).toBeFalsy();
  });
});
