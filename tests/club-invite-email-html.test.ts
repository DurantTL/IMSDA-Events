import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { buildClubInviteEmail, type ClubInviteEmailModel } from "@/modules/club-imports/invite-email";
import { clubInviteEmailContent, loadInviteContacts } from "@/modules/club-imports/invites";

const base: ClubInviteEmailModel = {
  product: "IMAdventist",
  name: "Jane Sample",
  clubName: "Sample Pathfinder Club",
  email: "jane@example.test",
  invitedBy: "The conference has invited you to be director for Sample Pathfinder Club on IMAdventist.",
  role: "DIRECTOR",
  signUpUrl: "https://events.imsda.test/account/sign-up?invite=club#email=jane%40example.test",
  signInUrl: "https://events.imsda.test/sign-in",
  firstSteps: ["- Open Roster to check your members, and Club events to register for events."],
  expiryDays: 14,
  contacts: { youthEmail: "youth@example.test", helpEmail: "it@example.test" },
  youthDepartmentLabel: "the conference youth department",
};

describe("club invite email, designed body", () => {
  it("says the same things in the text and the HTML", () => {
    const { bodyText, bodyHtml } = buildClubInviteEmail(base);
    for (const phrase of [
      "IMAdventist",
      "Sample Pathfinder Club",
      "jane@example.test",
      "https://events.imsda.test/account/sign-up?invite=club#email=jane%40example.test",
      "https://events.imsda.test/sign-in",
      "at least 14 characters",
      "six-digit code",
      "added to the club automatically",
      "two-step sign-in",
      "This phone or computer",
      "Google Authenticator",
      "Monthly Records",
      "youth@example.test",
      "it@example.test",
      "This invite expires in 14 days.",
    ]) {
      expect(bodyText, phrase).toContain(phrase);
      expect(bodyHtml, phrase).toContain(phrase);
    }
    expect(bodyHtml).toContain("Welcome to IMAdventist");
    expect(bodyHtml).toContain('href="mailto:youth@example.test"');
    expect(bodyHtml).not.toMatch(/Area Coordinator/);
    expect(bodyText).not.toMatch(/Area Coordinator/);
  });

  it("escapes every outside value and loads nothing remote", () => {
    const { bodyHtml } = buildClubInviteEmail({ ...base, name: '<script>x</script>"', clubName: "<b>Club</b>", invitedBy: "You are invited to <b>Club</b>.", product: "A&B" });
    expect(bodyHtml).not.toContain("<script");
    expect(bodyHtml).not.toContain("<b>Club</b>");
    expect(bodyHtml).toContain("&lt;b&gt;Club&lt;/b&gt;");
    expect(bodyHtml).toContain("A&amp;B");
    expect(bodyHtml).not.toMatch(/<img|src=|url\(http|@import/i);
    expect(bodyHtml).not.toMatch(/\{\{/);
  });

  it("gives a registrar or reporter a shorter list and leaves the optional tools to directors and deputies", () => {
    const director = buildClubInviteEmail(base).bodyHtml;
    const deputy = buildClubInviteEmail({ ...base, role: "DEPUTY" }).bodyHtml;
    const registrar = buildClubInviteEmail({ ...base, role: "REGISTRAR" });
    const reporter = buildClubInviteEmail({ ...base, role: "REPORTER" });
    expect(director).toContain("Club calendar");
    expect(deputy).toContain("Club calendar");
    for (const email of [registrar, reporter]) {
      expect(email.bodyHtml).not.toContain("Club calendar");
      expect(email.bodyText).not.toContain("Club calendar");
      expect(email.bodyHtml).not.toContain("Club forms");
    }
    expect(registrar.bodyHtml).toContain("Events, from the roster");
    expect(reporter.bodyHtml).toContain("Monthly Records");
    expect(reporter.bodyHtml).not.toContain("One roster");
  });

  it("does not promise what is not live: no card payments, no roster health, health information marked coming soon", () => {
    const { bodyText, bodyHtml } = buildClubInviteEmail(base);
    for (const body of [bodyText, bodyHtml]) {
      expect(body).not.toMatch(/card payments/i);
      expect(body).not.toMatch(/roster health/i);
    }
    expect(bodyText).toContain("Health information isn't turned on yet but is coming soon");
    expect(bodyHtml).toContain("Health information isn&#39;t turned on yet but is coming soon");
  });

  it("names the contacts that are set, and the youth department when none is", () => {
    const none = buildClubInviteEmail({ ...base, contacts: { youthEmail: null, helpEmail: null } });
    expect(none.bodyText).toContain("Questions? Contact the conference youth department.");
    expect(none.bodyHtml).toContain("Questions? Contact the conference youth department.");
    const onlyYouth = buildClubInviteEmail({ ...base, contacts: { youthEmail: "youth@example.test", helpEmail: null } });
    expect(onlyYouth.bodyText).toContain("youth@example.test");
    expect(onlyYouth.bodyText).not.toContain("Trouble signing in");
  });

  it("carries its own dark-mode colors so no text is lost on a dark card", () => {
    const { bodyHtml } = buildClubInviteEmail(base);
    for (const rule of [".ci-title{color:#ffffff!important", ".ci-pill{background:#0f2a3a!important", ".ci-fc,.ci-note{background:#1d2e38!important"]) expect(bodyHtml).toContain(rule);
    expect(bodyHtml).not.toMatch(/<td[^>]*bgcolor="#(e6f0f9|fff5d7|e5f3ed|f1eaf7|fff1e0)"/);
  });

  it("leaves out the expiry line for an invite that never expires", () => {
    const { bodyText, bodyHtml } = buildClubInviteEmail({ ...base, expiryDays: null });
    expect(bodyText).not.toMatch(/expires/i);
    expect(bodyHtml).not.toMatch(/expires/i);
  });

  it("is what clubInviteEmailContent returns, with the HTML beside the text", () => {
    const content = clubInviteEmailContent({
      name: "Pat", email: "pat@example.test", clubName: "Example Pathfinders", role: "DIRECTOR", source: "CLUB",
      contacts: { youthEmail: "youth@example.test", helpEmail: "it@example.test" },
    });
    expect(content.subject).toContain("Example Pathfinders");
    expect(content.bodyHtml).toContain("https://events.imsda.test/account/sign-up?invite=club#email=pat%40example.test");
    expect(content.bodyText).toContain("youth@example.test");
  });

  it("reads the contacts from platform settings and drops blank or malformed ones", async () => {
    const db = (row: object | null) => ({ platformSettings: { findUnique: vi.fn().mockResolvedValue(row) } }) as never;
    expect(await loadInviteContacts(db({ clubHelpEmail: " youth@example.test ", emailHelpEmail: "it@example.test" }))).toEqual({ youthEmail: "youth@example.test", helpEmail: "it@example.test" });
    expect(await loadInviteContacts(db({ clubHelpEmail: "not an address", emailHelpEmail: "" }))).toEqual({ youthEmail: null, helpEmail: null });
    expect(await loadInviteContacts({} as never)).toEqual({ youthEmail: null, helpEmail: null });
    expect(await loadInviteContacts({ platformSettings: { findUnique: vi.fn().mockRejectedValue(new Error("down")) } } as never)).toEqual({ youthEmail: null, helpEmail: null });
    expect(await loadInviteContacts(db(null))).toEqual({ youthEmail: null, helpEmail: null });
  });
});
