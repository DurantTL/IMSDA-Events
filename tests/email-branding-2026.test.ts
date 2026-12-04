import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));

import { conferenceModifier, conferenceRef, eventOfficeLabel, withArticle, eventTeamName, staffLabel } from "@/modules/communications/branding-copy";
import { clubInviteEmailContent } from "@/modules/club-imports/invites";
import { areaCoordinatorInviteEmailContent } from "@/modules/organizations/area-coordinator-invites";
import { instructorInviteEmail } from "@/modules/honors/instructor-domain";
import { staffDraftLinkEmailContent } from "@/modules/staff-registration-drafts/link-email";
import { submittedEmailContent } from "@/modules/club-applications/email";
import { clubReportClosedMessage } from "@/modules/club-reports/domain";
import { resolveBranding } from "@/modules/system-admin/branding-domain";

/** Emails and fallbacks read the organization's branding from Platform settings (#2026). Synthetic names only. */

const example = resolveBranding({ organizationName: "Example Conference", shortName: "Example Conference", productName: "Example Events", clubHelpEmail: "clubs@example.test" });
const NAMES_AN_ORGANIZATION = /IMSDA|Iowa|Missouri|imsda\.org|Seventh-day|IMAdventist/;

describe("words built from the branding", () => {
  it("names the short name when there is one, and no one when there is not", () => {
    expect(eventOfficeLabel(example)).toBe("the Example Conference event office");
    expect(eventTeamName(example)).toBe("Example Conference event team");
    expect(staffLabel(example)).toBe("Example Conference staff");
    const neutral = resolveBranding(null);
    expect(eventOfficeLabel(neutral)).toBe("the event office");
    expect(eventTeamName(neutral)).toBe("Event team");
    expect(staffLabel(neutral)).toBe("Our staff");
  });
});

describe("invite and notice emails", () => {
  const club = { name: "Pat Example", email: "pat@example.test", clubName: "Example Pathfinders", role: "DIRECTOR" as const };

  it("use the organization and product names that are set", () => {
    for (const source of ["CLUB", "APPLICATION", "PEOPLE", "IMPORT"] as const) {
      const body = clubInviteEmailContent({ ...club, source, branding: example });
      expect(body.bodyText, source).not.toMatch(NAMES_AN_ORGANIZATION);
      expect(body.subject).toContain("Example Events");
    }
    expect(clubInviteEmailContent({ ...club, source: "PEOPLE", branding: example }).bodyText).toContain("The Example Conference has invited you to be director for Example Pathfinders on Example Events.");
    const area = areaCoordinatorInviteEmailContent({ name: "Pat", email: "pat@example.test", branding: example });
    expect(area.subject).toBe("You're invited to be an Area Coordinator on Example Events");
    expect(`${area.subject}\n${area.bodyText}`).not.toMatch(NAMES_AN_ORGANIZATION);
    expect(area.bodyText).toContain("The Example Conference has invited you as an Area Coordinator on Example Events");
    expect(area.bodyText).toContain("Questions? Contact the Example Conference youth department.");
    expect(area.bodyText.trimEnd().endsWith("Example Events")).toBe(true);
    const instructor = instructorInviteEmail({ name: "Sam", email: "sam@example.test", eventName: "Honors Day", classNames: ["Knots"], signUpUrl: "https://events.example.test/up", signInUrl: "https://events.example.test/in", branding: example });
    expect(`${instructor.subject}\n${instructor.bodyText}`).not.toMatch(NAMES_AN_ORGANIZATION);
    expect(instructor.bodyText).toContain("The Example Conference has invited you to teach at Honors Day:");
    const draft = staffDraftLinkEmailContent({ staffName: "Alex", eventName: "Camp", expiresOn: "May 1", branding: example });
    expect(draft.bodyText).not.toMatch(NAMES_AN_ORGANIZATION);
    expect(draft.bodyText).toContain("Alex at the Example Conference started your registration for Camp.");
    expect(submittedEmailContent({ applicationId: "a", clubName: "C", churchName: "Ch", directorName: "D" }, example).bodyText.trimEnd().endsWith("Example Events")).toBe(true);
  });

  it("do not double an article already in the short name, and read generically with none (#2026)", () => {
    expect(conferenceRef({ shortName: "The Valley Conference" })).toBe("the Valley Conference");
    expect(conferenceRef({ shortName: "The Valley Conference" }, { capital: true })).toBe("The Valley Conference");
    expect(conferenceRef(resolveBranding(null), { capital: true })).toBe("The conference");
    expect(conferenceRef({ shortName: "IMSDA" }, { capital: true })).toBe("IMSDA");
    expect(conferenceRef({ shortName: "IMSDA Events" }, { capital: true })).toBe("IMSDA Events");
    expect(conferenceRef({ shortName: "Iowa-Missouri Conference" }, { capital: true })).toBe("The Iowa-Missouri Conference");
    expect(conferenceRef({ shortName: "Iowa-Missouri Conference" })).toBe("the Iowa-Missouri Conference");
    expect(conferenceRef({ shortName: "Grace Church" })).toBe("the Grace Church");
    expect(conferenceRef({ shortName: "Riverside" })).toBe("Riverside");
    expect(conferenceModifier({ shortName: "IMSDA" })).toBe("the IMSDA");
    expect(conferenceModifier({ shortName: "The Valley Conference" })).toBe("the Valley Conference");
    expect(conferenceModifier(resolveBranding(null))).toBe("the conference");
    expect(eventOfficeLabel({ shortName: "IMSDA" })).toBe("the IMSDA event office");
    expect(withArticle("Events")).toBe("an Events");
    expect(withArticle("Camp Events")).toBe("a Camp Events");
  });

  it("name no specific organization when no branding is passed", () => {
    const texts = [
      clubInviteEmailContent({ ...club, source: "APPLICATION" }),
      areaCoordinatorInviteEmailContent({ name: "Pat", email: "pat@example.test" }),
      instructorInviteEmail({ name: "Sam", email: "sam@example.test", eventName: "Honors Day", classNames: ["Knots"], signUpUrl: "https://x.test/u", signInUrl: "https://x.test/i" }),
      staffDraftLinkEmailContent({ staffName: "Alex", eventName: "Camp", expiresOn: "May 1" }),
    ].map((content) => `${content.subject}\n${content.bodyText}`);
    for (const text of texts) expect(text).not.toMatch(NAMES_AN_ORGANIZATION);
  });
});

describe("fallback contacts", () => {
  it("a closed club report names the club help address only when one is set", () => {
    expect(clubReportClosedMessage("2026-09", "clubs@example.test")).toContain("email clubs@example.test to request a change.");
    expect(clubReportClosedMessage("2026-09")).toContain("ask the conference youth office to request a change.");
    expect(clubReportClosedMessage("2026-09")).not.toMatch(/@/);
  });

  it("the modules that hold fallbacks name no organization in code", () => {
    for (const file of [
      "modules/system-admin/forms-help-contact.ts",
      "modules/forms/confirmation-email-status.ts",
      "modules/communications/email-layout-domain.ts",
      "modules/communications/branding-copy.ts",
      "components/error-boundary-view.tsx",
    ]) {
      const code = readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
      expect(code, file).not.toMatch(/IMSDA|imsda\.org|Iowa|Missouri|Seventh-day/);
    }
  });
});
