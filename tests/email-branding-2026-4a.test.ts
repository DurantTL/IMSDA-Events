import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));

import { SEEDED_EMAIL_LAYOUT_SETTINGS } from "./fixtures/email-layout-settings";
import { sterlingDirectorEmail, sterlingVolunteerEmail } from "@/modules/background-checks/reminders-domain";
import { baptismNoticeContent } from "@/modules/baptism-follow-up/domain";
import { buildDeadlineReminderEmail } from "@/modules/calendar/deadlines";
import { clubFormLinkEmailContent } from "@/modules/club-forms/link-email";
import { clubFormSubmittedContent, tltFormSubmittedContent } from "@/modules/club-forms/submission-alert";
import { clubMessageEmail } from "@/modules/club-messages/domain";
import { conferenceOrderDirectorEmail, conferenceOrderStaffEmail } from "@/modules/club-orders/conference-orders";
import { advancementNotice } from "@/modules/club-teams/results-domain";
import { accountEmailContent } from "@/modules/communications/account-email";
import { debriefEmailContent } from "@/modules/event-debriefs/domain";
import { healthRecordLinkEmailContent } from "@/modules/health-records/link-email";
import { buildClassChangeNotice, buildClassChangeSummary } from "@/modules/honors/class-change-domain";
import { notRestoredNotice } from "@/modules/honors/restore-domain";
import { buildHonorWatchSummary } from "@/modules/honors/watch-domain";
import { informationFormSubmittedContent } from "@/modules/information-forms/submission-alert";
import { clubRoleGivenEmail } from "@/modules/organizations/club-role-notice";
import { notificationEmailContent } from "@/modules/registration-form-notifications/domain";
import { problemReportCopyEmailContent } from "@/modules/support/problem-report-copy-content";
import { systemTestEmailBody, systemTestEmailSubject } from "@/modules/communications/system-test-email";
import { withArticle } from "@/modules/communications/branding-copy";
import { loadCentralSender } from "@/modules/communications/effective-delivery";
import { DEFAULT_BRANDING, resolveBranding } from "@/modules/system-admin/branding-domain";

/** Email and message text reads the product's name from Platform settings (#2026, part 4a). Synthetic names only. */

const seeded = resolveBranding({
  organizationName: SEEDED_EMAIL_LAYOUT_SETTINGS.organizationName,
  shortName: "Iowa-Missouri Conference",
  productName: SEEDED_EMAIL_LAYOUT_SETTINGS.productName,
});
const example = resolveBranding({ organizationName: "Example Conference", shortName: "Example Conference", productName: "Example Events" });
const blank = DEFAULT_BRANDING;

const NAMES_A_PRODUCT = /IMSDA|Iowa|Missouri|imsda\.org|Seventh-day|IMAdventist/;
const date = new Date("2026-11-20T18:00:00Z");

/** Every email the product writes for people, built once for a product name. */
function emails(productName: string) {
  const person = { name: "Pat Example", state: "FLAGGED" as const };
  const swatch = { offeringId: "o1", className: "Knots", session: "Friday", joined: [{ youthName: "Ava Sample", clubName: "Maple Pathfinders", ageOnEventDate: 11 }], left: [], enrolled: 3, capacity: 12 };
  return {
    "sterling director": sterlingDirectorEmail({ directorName: "Dana", clubName: "Maple Pathfinders", people: [person], clubUrl: "https://events.example.test/c", productName }),
    "sterling volunteer": sterlingVolunteerEmail({ name: "Pat", clubName: "Maple Pathfinders", state: "FLAGGED", productName }),
    baptism: baptismNoticeContent({ names: ["Ava Sample"], clubName: "Maple Pathfinders", eventName: "Camporee", dates: "Oct 9", role: "lead", productName }),
    deadline: buildDeadlineReminderEmail({ recipientName: "Pat", title: "Reports due", dueOn: "2026-12-05", today: "2026-12-03", linkUrl: null, portalUrl: "https://events.example.test/p", audience: "CLUB", productName }),
    "club form link": clubFormLinkEmailContent({ clubName: "Maple Pathfinders", formName: "Medical", days: 7, expiresOn: "Dec 10", productName }),
    "club form submitted": clubFormSubmittedContent({ formName: "Medical", clubName: "Maple Pathfinders", submitterName: null, submittedAt: date, submissionId: "s1", productName }),
    "tlt form submitted": tltFormSubmittedContent({ formName: "Recommendation", clubName: "Maple Pathfinders", submittedAt: date, productName }),
    "club message": clubMessageEmail({ subject: "Hello", body: "Plain words.", clubName: "Maple Pathfinders", senderName: "Pat", canReply: true, productName }),
    "conference order staff": conferenceOrderStaffEmail({ clubName: "Maple", churchName: "Maple Church", directorName: "Dana", directorEmail: "dana@example.test", lines: [{ name: "Pin", quantity: 2, unitPriceCents: 300 }], patchesToExchange: 0, itemsTotalCents: 600, reviewUrl: "https://events.example.test/r", productName }),
    "conference order director": conferenceOrderDirectorEmail({ clubName: "Maple", churchName: "Maple Church", directorName: "Dana", directorEmail: "dana@example.test", lines: [{ name: "Pin", quantity: 2, unitPriceCents: 300 }], patchesToExchange: 0, itemsTotalCents: 600, reviewUrl: "https://events.example.test/r", productName }),
    advancement: { subject: "", bodyText: advancementNotice({ eventName: "Camporee", directorName: "Dana", clubName: "Maple", teamName: null, fromLevel: "AREA", toLevel: "CONFERENCE", info: null, link: "https://events.example.test/t", productName }).text },
    "account activation": accountEmailContent("ACCOUNT_ACTIVATION", { displayName: "Alex", productName }),
    "account reset": accountEmailContent("PASSWORD_RESET", { displayName: "Alex", productName }),
    debrief: debriefEmailContent({ kind: "INVITE", purpose: "DEBRIEF", eventName: "Camporee", recipientName: "Pat", url: "https://events.example.test/d", productName }),
    "health record link": healthRecordLinkEmailContent({ clubName: "Maple Pathfinders", days: 7, expiresOn: "Dec 10", productName }),
    "class summary": buildClassChangeSummary({ recipientName: "Sam", eventName: "Honors Day", classes: [swatch], baseUrl: "https://events.example.test", productName }),
    "class notice": buildClassChangeNotice({ recipientName: "Sam", eventName: "Honors Day", change: { ...swatch, kind: "JOINED", youthName: "Ava Sample", clubName: "Maple Pathfinders", ageOnEventDate: 11 }, baseUrl: "https://events.example.test", productName }),
    "honors not restored": { subject: "", bodyText: notRestoredNotice({ directorName: "Dana", eventName: "Honors Day", items: [], link: "https://events.example.test", changesOpen: true, ownerKind: "club", productName }).text },
    "honor watch": buildHonorWatchSummary({ watchName: "Knots", eventName: "Honors Day", classes: [], productName }),
    "information form": informationFormSubmittedContent({ formName: "Survey", submittedAt: date, path: "/admin/x", productName }),
    "club role": clubRoleGivenEmail({ role: "DIRECTOR", clubName: "Maple Pathfinders", displayName: "Dana", startsOn: null, portalUrl: "https://events.example.test/c", twoStepOn: true, productName }),
    "form notification": { subject: "", bodyText: notificationEmailContent({ notificationName: "Kitchen", eventName: "Camp", formTitle: "Registration", registrantName: "Pat", locationName: null, includes: "Everything", updated: false, hasPdf: false, productName }, (value) => value).source },
    "problem report copy": problemReportCopyEmailContent({ reference: "P-1", message: "Something broke", productName }),
    "system test": { subject: systemTestEmailSubject(productName), bodyText: systemTestEmailBody("T-ABCD", productName) },
  };
}

describe("emails close with the product name from Platform settings", () => {
  it("name the seeded product as before", () => {
    for (const [name, content] of Object.entries(emails(seeded.productName))) {
      expect(`${content.subject}\n${content.bodyText}`, name).toContain("IMAdventist");
    }
  });

  it("name the product that is set and no other", () => {
    for (const [name, content] of Object.entries(emails(example.productName))) {
      const text = `${content.subject}\n${content.bodyText}`;
      expect(text, name).not.toMatch(NAMES_A_PRODUCT);
      expect(text, name).toContain("Example Events");
    }
  });

  it("read naturally with blank settings", () => {
    for (const [name, content] of Object.entries(emails(blank.productName))) {
      const text = `${content.subject}\n${content.bodyText}`;
      expect(text, name).not.toMatch(NAMES_A_PRODUCT);
      expect(text, name).not.toMatch(/undefined|null|\bthe the\b/i);
      expect(text, name).toContain("Events");
    }
  });

  it("word the account emails for the product's name, with the right article", () => {
    const activation = accountEmailContent("ACCOUNT_ACTIVATION", { displayName: "Alex", productName: "Events" });
    expect(activation.subject).toBe("Set up your Events account");
    expect(activation.bodyText).toContain("An Events account has been created for you.");
    expect(accountEmailContent("ACCOUNT_ACTIVATION", { displayName: "Alex", productName: "Camp Hub" }).bodyText).toContain("A Camp Hub account has been created for you.");
    expect(accountEmailContent("PASSWORD_RESET", { displayName: "Alex", productName: "Camp Hub" }).subject).toBe("Reset your Camp Hub password");
  });

  it("names the product in the club message footer and the deadline reminder", () => {
    expect(clubMessageEmail({ subject: "Hi", body: "Text", clubName: "Maple", senderName: "Pat", canReply: false, productName: "Example Events" }).bodyText).toContain("Sent by Pat for Maple through Example Events.");
    expect(emails("Example Events").deadline.bodyText).toContain('Just a friendly reminder from Example Events: "Reports due"');
  });
});

describe("the central sender name", () => {
  const central = (row: Record<string, unknown> | null) => loadCentralSender({ platformSettings: { findUnique: async () => row } } as never);

  it("is the saved name, else the product's name, else the neutral name; the addresses pass through", async () => {
    const row = { organizationName: "Example Conference", productName: "Example Events", defaultSenderEmail: "send@example.test", defaultReplyToEmail: "reply@example.test" };
    expect(await central({ ...row, defaultSenderName: "Example Office" })).toEqual({ name: "Example Office", email: "send@example.test", replyTo: "reply@example.test" });
    expect(await central({ ...row, defaultSenderName: "  " })).toEqual({ name: "Example Events", email: "send@example.test", replyTo: "reply@example.test" });
    expect(await central(null)).toEqual({ name: "Events", email: null, replyTo: null });
  });
});

describe("withArticle", () => {
  it("goes by the first sound", () => {
    expect(withArticle("Union Events")).toBe("a Union Events");
    expect(withArticle("Unity Hub")).toBe("a Unity Hub");
    expect(withArticle("Europe Events")).toBe("a Europe Events");
    expect(withArticle("One Church")).toBe("a One Church");
    expect(withArticle("Events")).toBe("an Events");
    expect(withArticle("Under One Roof")).toBe("an Under One Roof");
    expect(withArticle("Camp Hub")).toBe("a Camp Hub");
  });
});

describe("the modules that write email text name no organization in code", () => {
  it("hold no product or conference literal in their message wording", () => {
    for (const file of [
      "modules/background-checks/reminders-domain.ts",
      "modules/baptism-follow-up/domain.ts",
      "modules/calendar/deadlines.ts",
      "modules/club-forms/link-email.ts",
      "modules/club-forms/submission-alert.ts",
      "modules/club-messages/domain.ts",
      "modules/club-orders/conference-orders.ts",
      "modules/club-teams/results-domain.ts",
      "modules/club-teams/advancement-notices.ts",
      "modules/club-teams/permission-repository.ts",
      "modules/club-transfers/repository.ts",
      "modules/communications/account-email.ts",
      "modules/communications/effective-delivery.ts",
      "modules/communications/lockout-email.ts",
      "modules/communications/system-test-email.ts",
      "modules/communications/transactional-messages.ts",
      "modules/event-debriefs/domain.ts",
      "modules/event-modules/request-email.ts",
      "modules/general-link-registrations/repository.ts",
      "modules/health-records/link-email.ts",
      "modules/honors/class-change-domain.ts",
      "modules/honors/restore-domain.ts",
      "modules/honors/restore-seats.ts",
      "modules/honors/waitlist-repository.ts",
      "modules/honors/watch-domain.ts",
      "modules/information-forms/submission-alert.ts",
      "modules/lodging/notices.ts",
      "modules/organizations/club-role-notice.ts",
      "modules/registration-form-notifications/domain.ts",
      "modules/staff-invitations/repository.ts",
      "modules/support/problem-report-copy-content.ts",
      "modules/communications/messaging-repository.ts",
      "modules/communications/event-email-pause.ts",
      "modules/communications/send-check.ts",
      "modules/communications/email-preferences.ts",
      "modules/communications/email-preferences-repository.ts",
      "modules/payments/repository.ts",
      "modules/registration-form-notifications/after-commit.ts",
      "modules/registration-form-notifications/queue.ts",
      "modules/honors/class-change-emails.ts",
      "modules/honors/watch-emails.ts",
      "modules/club-messages/repository.ts",
      "modules/event-debriefs/dispatch.ts",
      "modules/baptism-follow-up/notice.ts",
      "modules/calendar/deadline-reminders.ts",
      "modules/club-forms/links.ts",
      "modules/health-records/repository.ts",
      "modules/support/problem-report-copy.ts",
      "modules/background-checks/reminders.ts",
    ]) {
      const code = readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
      expect(code, file).not.toMatch(/IMAdventist|IMSDA|imsda\.org|Iowa|Missouri|Seventh-day/);
    }
    // The template list keeps its sample "Des Moines, Iowa" location; nothing else there names an organization.
    const templates = readFileSync("modules/communications/templates.ts", "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
    expect(templates).not.toMatch(/IMAdventist|IMSDA|imsda\.org|Missouri|Seventh-day/);
  });
});
