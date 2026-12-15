import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { ACCOUNT_ACTION_LINK_SENTINEL, accountEmailContent } from "@/modules/communications/account-email";
import { areaCoordinatorDesigned, instructorDesigned, newClubApplicationDesigned, staffActivationDesigned, visitingClubDesigned } from "@/modules/communications/designed-invite-emails";
import { designedContactLines, UNREPLACED_SENTINEL } from "@/modules/communications/designed-email";

const contacts = { youthEmail: "youth@example.test", helpEmail: "support@example.test" };
const common = { product: "IMAdventist", name: "Pat Sample", contacts, departmentLabel: "the conference youth department" };

const all = () => ({
  "area coordinator": areaCoordinatorDesigned({ ...common, email: "pat@example.test", invitedBy: "The conference has invited you as an Area Coordinator on IMAdventist.", signUpUrl: "https://events.imsda.test/account/sign-up?invite=area#email=pat%40example.test", signInUrl: "https://events.imsda.test/sign-in", expiryDays: 14 }),
  instructor: instructorDesigned({ ...common, email: "pat@example.test", eventName: "Honors Day", classNames: ["Knots", "Camping"], invitedBy: "The conference has invited you to teach at Honors Day.", signUpUrl: "https://events.imsda.test/up", signInUrl: "https://events.imsda.test/in" }),
  "new club": newClubApplicationDesigned({ ...common, invitedBy: "The conference has invited you to apply to start a new Pathfinder club.", linkSentinel: "{{new_club_application_link}}", days: 14 }),
  visiting: visitingClubDesigned({ ...common, eventName: "Camporee", invitedBy: "The conference has invited your club to Camporee as a visiting club.", linkSentinel: "{{visiting_club_link}}", days: 14 }),
  staff: staffActivationDesigned({ product: "IMAdventist", name: "Pat Sample", contacts, linkSentinel: ACCOUNT_ACTION_LINK_SENTINEL, lifetime: "3 days" }),
});

describe("designed invite and account emails", () => {
  it("each says the same key things in its text and its HTML, with no remote resources", () => {
    for (const [kind, email] of Object.entries(all())) {
      for (const phrase of ["IMAdventist", "support@example.test"]) {
        expect(email.bodyText, `${kind} text ${phrase}`).toContain(phrase);
        expect(email.bodyHtml, `${kind} html ${phrase}`).toContain(phrase);
      }
      expect(email.bodyHtml, kind).not.toMatch(/<img|src=|url\(http|@import|<script/i);
      expect(email.bodyText.trimEnd().endsWith("IMAdventist"), kind).toBe(true);
    }
  });

  it("the Area Coordinator email keeps its real steps and no longer names an Area Coordinator as the contact", () => {
    const email = all()["area coordinator"];
    for (const part of [email.bodyText, email.bodyHtml]) {
      expect(part).toContain("choose Accept");
      expect(part).toContain("at least 14 characters");
      expect(part).toContain("This invite expires in 14 days.");
      expect(part).not.toMatch(/Ask your Area Coordinator/);
    }
    expect(email.bodyHtml).toContain('href="https://events.imsda.test/account/sign-up?invite=area#email=pat%40example.test"');
  });

  it("the instructor email lists the classes and keeps the Sterling Volunteers note", () => {
    const email = all().instructor;
    for (const part of [email.bodyText, email.bodyHtml]) {
      expect(part).toContain("Knots");
      expect(part).toContain("Camping");
      expect(part).toContain("Sterling Volunteers");
    }
  });

  it("the one-time link emails hold only a sentinel for the link, in the text and in the HTML button", () => {
    const cases: Array<[keyof ReturnType<typeof all>, string]> = [["new club", "{{new_club_application_link}}"], ["visiting", "{{visiting_club_link}}"], ["staff", ACCOUNT_ACTION_LINK_SENTINEL]];
    for (const [kind, sentinel] of cases) {
      const email = all()[kind];
      expect(email.bodyText, kind).toContain(sentinel);
      expect(email.bodyHtml, kind).toContain(`href="${sentinel}"`);
      expect(UNREPLACED_SENTINEL.test(email.bodyHtml), kind).toBe(true);
    }
  });

  it("the staff account email lists what the system does and tells people they see only their role's areas", () => {
    const email = all().staff;
    for (const part of [email.bodyText, email.bodyHtml]) {
      for (const word of ["Events", "Clubs", "People", "Reports", "Admin", "Needs you", "Monthly Records"]) expect(part, word).toContain(word);
      expect(part).toContain("expires in 3 days");
      expect(part).toContain("Forgot password");
    }
    expect(email.bodyHtml).toContain("You see the areas your role allows");
  });

  it("the staff activation content stores HTML, and the password reset stays plain", () => {
    const activation = accountEmailContent("ACCOUNT_ACTIVATION", { displayName: "Alex", productName: "IMAdventist", contacts });
    expect(activation.bodyHtml).toContain(`href="${ACCOUNT_ACTION_LINK_SENTINEL}"`);
    expect(activation.bodyText).toContain(ACCOUNT_ACTION_LINK_SENTINEL);
    expect(accountEmailContent("PASSWORD_RESET", { displayName: "Alex", productName: "IMAdventist" }).bodyHtml).toBeNull();
  });

  it("escapes names and addresses typed by other people", () => {
    const email = areaCoordinatorDesigned({ ...common, name: '<script>alert(1)</script>"', email: "a<b>@example.test", invitedBy: "<b>x</b>", signUpUrl: "https://events.imsda.test/x", signInUrl: "https://events.imsda.test/y", expiryDays: 14 });
    expect(email.bodyHtml).not.toContain("<script");
    expect(email.bodyHtml).not.toContain("<b>x</b>");
    expect(email.bodyHtml).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("the unreplaced-placeholder guard matches only the real link placeholders", () => {
    for (const sentinel of ["{{account_action_link}}", "{{new_club_application_link}}", "{{visiting_club_link}}"]) {
      expect(UNREPLACED_SENTINEL.test(`<a href="${sentinel}">x</a>`)).toBe(true);
    }
    expect(UNREPLACED_SENTINEL.test("A club called {{x_link}}")).toBe(false);
    expect(UNREPLACED_SENTINEL.test("<a href=\"https://events.imsda.test/x\">x</a>")).toBe(false);
  });

  it("escapes an event name typed by staff in the hero and the text, in the instructor and visiting emails", () => {
    const eventName = "<i>Camp</i> & Co";
    const instructor = instructorDesigned({ ...common, email: "a@example.test", eventName, classNames: ["<u>Knots</u>"], invitedBy: "x", signUpUrl: "https://events.imsda.test/u", signInUrl: "https://events.imsda.test/i" });
    const visiting = visitingClubDesigned({ ...common, eventName, invitedBy: "x", linkSentinel: "{{visiting_club_link}}", days: 14 });
    for (const email of [instructor, visiting]) {
      expect(email.bodyHtml).not.toContain("<i>Camp</i>");
      expect(email.bodyHtml).toContain("&lt;i&gt;Camp&lt;/i&gt; &amp; Co");
    }
    expect(instructor.bodyHtml).not.toContain("<u>Knots</u>");
  });

  it("names the department when no address is set, and only the help address for staff", () => {
    expect(designedContactLines({ youthEmail: null, helpEmail: null }, "club", "the conference youth department")).toEqual([{ label: "Questions? Contact the conference youth department.", address: null }]);
    expect(designedContactLines(contacts, "support", "x")).toEqual([{ label: "Questions or trouble signing in: ", address: "support@example.test" }]);
    expect(designedContactLines(contacts, "club", "x")).toHaveLength(2);
  });
});
