import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import { PendingTeamsNotice } from "@/components/pending-teams-notice";
import { PendingTeamsReview } from "@/components/pending-teams-review";
import { formTemplates, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import {
  GENERAL_LINK_RECEIVED_MESSAGE,
  generalLinkChurchAnswer,
  generalLinkChurchFieldKey,
  generalLinkDisplayDefinition,
  generalLinkReceivedMessage,
  generalLinkUsesTeams,
  isAdventurerOnly,
  matchedConfirmationNote,
  pendingConfirmationCode,
  pendingDirectorEmail,
  rejectedDirectorEmail,
  staffPendingDigestNotice,
} from "@/modules/general-link-registrations/domain";
import type { TeamSettings } from "@/modules/club-teams/domain";

/** An Adventurer club sign-up through the general link (#1517): club wording, the church for staff, the kind of a new club. */

const blank = registrationFormDefinitionSchema.parse(formTemplates.find((template) => template.key === "blank_club_form")!.definition);
const fields = (definition: typeof blank) => definition.sections.flatMap((section) => section.fields);
const settings: TeamSettings = { allowMultipleTeams: false, minTeamMembers: null, maxTeamMembers: null, maxAlternates: 0, ageAsOf: null, maxMemberAge: null, booksLine: "", levelInfo: [] };

describe("when a sign-up is a team", () => {
  it("is a team only when the event has a team rule", () => {
    expect(generalLinkUsesTeams(null)).toBe(false);
    expect(generalLinkUsesTeams(settings)).toBe(false);
    expect(generalLinkUsesTeams({ ...settings, allowMultipleTeams: true })).toBe(true);
    expect(generalLinkUsesTeams({ ...settings, maxTeamMembers: 7 })).toBe(true);
  });

  it("is Adventurer only when Adventurer is the one kind", () => {
    expect(isAdventurerOnly(["ADVENTURER"])).toBe(true);
    expect(isAdventurerOnly(["PATHFINDER", "ADVENTURER"])).toBe(false);
    expect(isAdventurerOnly(["PATHFINDER"])).toBe(false);
    expect(isAdventurerOnly(undefined)).toBe(false);
  });
});

describe("the public form of an Adventurer-only event", () => {
  it("says Adventurer club and when the church is needed, without changing keys, choices or required flags", () => {
    const shown = generalLinkDisplayDefinition(blank, { adventurerOnly: true });
    expect(fields(shown).find((field) => field.key === "club_name")!.label).toBe("Adventurer club");
    expect(shown.sections[0]!.description).toContain("Adventurer club");
    expect(fields(shown).find((field) => field.key === "church_name")!.helpText).toBe("Needed if your club is not listed.");
    expect(fields(shown).map((field) => [field.key, field.required, field.options])).toEqual(fields(blank).map((field) => [field.key, field.required, field.options]));
  });

  it("leaves every other event's words as written", () => {
    const shown = generalLinkDisplayDefinition(blank);
    expect(fields(shown).find((field) => field.key === "club_name")!.label).toBe("Pathfinder club");
    expect(fields(shown).find((field) => field.key === "church_name")!.helpText).toBeFalsy();
  });

  it("reads the church picked, or the one typed under Not listed", () => {
    expect(generalLinkChurchFieldKey(blank)).toBe("church_name");
    expect(generalLinkChurchAnswer(blank, { church_name: "Synthetic Church" })).toBe("Synthetic Church");
    expect(generalLinkChurchAnswer(blank, { church_name: "Not listed", church_name_other: " Sample Hill " })).toBe("Sample Hill");
    expect(generalLinkChurchAnswer(blank, {})).toBe("");
  });
});

describe("the words the director and staff read", () => {
  it("keeps the team wording exactly for a team event", () => {
    expect(generalLinkReceivedMessage({ teams: true, noCost: true })).toBe(GENERAL_LINK_RECEIVED_MESSAGE);
    expect(pendingConfirmationCode("abcdef0123456789")).toBe("PBE-ABCDEF0123");
  });

  it("says club, never team, and names the church bill only when there is a price", () => {
    const texts = [
      generalLinkReceivedMessage({ teams: false, noCost: true }),
      generalLinkReceivedMessage({ teams: false, noCost: false }),
      pendingDirectorEmail({ eventName: "Fun Day", teamName: "your team", confirmationCode: "CLUB-1", teams: false }),
      matchedConfirmationNote({ teamName: "your team", clubName: "Sample Lambs", confirmationCode: "CLUB-1", teams: false }),
      matchedConfirmationNote({ teamName: "your team", clubName: "Sample Lambs", confirmationCode: "CLUB-1", teams: false, waitlisted: true }),
      rejectedDirectorEmail({ eventName: "Fun Day", teamName: "your team", confirmationCode: "CLUB-1", reason: "Duplicate.", teams: false }),
      staffPendingDigestNotice({ eventName: "Fun Day", waitingCount: 2, reviewUrl: "https://events.imsda.test/x", teams: false }),
    ].map((entry) => (typeof entry === "string" ? entry : `${entry.subject}\n${entry.bodyText}`));
    // "The event team" is staff, not the sign-up.
    for (const text of texts) expect(text.replace(/event team/gi, "")).not.toMatch(/\bteams?\b/i);
    expect(texts[0]).toContain("There is no fee.");
    expect(texts[1]).toContain("Your church is billed after the event.");
    expect(texts[1]).not.toContain("no fee");
    expect(pendingConfirmationCode("abcdef0123456789", false)).toBe("CLUB-ABCDEF0123");
  });
});

describe("the staff waiting list for a club with no teams", () => {
  const waiting = {
    id: "sub-1", confirmationCode: "CLUB-ABC", createdAt: "2026-10-20T15:00:00.000Z", teamName: "", clubNameAsEntered: "Sample Busy Bees",
    suggestedClub: null, directorName: "Synthetic Director", directorEmail: "director@example.test", emailClubs: [], attendeeCount: 1,
    locationName: null, members: [{ firstName: "Sam", lastName: "Tester", role: null, alternate: false }], coaches: [], church: "Sample Hill Church",
  };
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PendingTeamsReview, { eventId: "e1", clubs: [], teams: [waiting], canAddClub: true, ...props }));

  it("names the club typed and its church, and says People rather than a team's Members", () => {
    const html = render({ usesTeams: false });
    expect(html).toContain("Sample Busy Bees</span>");
    expect(html).toContain("Sample Hill Church");
    expect(html).toContain("People");
    expect(html).not.toContain("Members");
    expect(html).not.toContain('aria-label="Team ');
  });

  it("counts sign-ups on the Registrations page", () => {
    const html = renderToStaticMarkup(createElement(PendingTeamsNotice, { count: 2, eventId: "e1", canManage: true, usesTeams: false }));
    expect(html).toContain("2 sign-ups waiting for a club.");
  });
});
