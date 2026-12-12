import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  ANNOUNCEMENT_SECTIONS_VERSION,
  LEGACY_ANNOUNCEMENT_BODY_MAX,
  blankSection,
  compileSectionsToMarkdown,
  sectionsToPlainMessage,
  validateAnnouncementSections,
  type AnnouncementSection,
  type AnnouncementSectionsPayload,
} from "@/modules/communications/announcement-sections";
import { renderEmailBodyHtml, markdownToPlainText } from "@/modules/communications/email-html";
import { renderEmailLayoutDocument } from "@/modules/communications/email-layout";
import { unwrapCalloutFences } from "@/modules/communications/message-file-rules";

function payload(...sections: AnnouncementSection[]): AnnouncementSectionsPayload {
  return { version: ANNOUNCEMENT_SECTIONS_VERSION, sections };
}
const callout = (overrides: Record<string, unknown> = {}) => ({ ...blankSection("callout"), title: "Please note", text: "Gates close at 9 PM.", ...overrides }) as AnnouncementSection;
const card = (overrides: Record<string, unknown> = {}) => ({ id: "c1", name: "Check-in", when: "", place: "", description: "", linkUrl: "", linkLabel: "", ...overrides });
const schedule = (cardOverrides: Record<string, unknown> = {}) => ({ ...blankSection("schedule"), title: "", cards: [card(cardOverrides)] }) as AnnouncementSection;
const messages = (...sections: AnnouncementSection[]) => validateAnnouncementSections(payload(...sections)).map((issue) => issue.message);

describe("the callout in dark mode (#837 review)", () => {
  const body = renderEmailBodyHtml(compileSectionsToMarkdown(payload(callout())));

  it("gives the callout cell its own class", () => {
    expect(body).toContain('class="em-callout"');
  });

  it.each([
    ["plain", undefined],
    ["themed", { primary: "#7a1f3d", accent: "#f0b323", eventName: "Camp Meeting" }],
  ])("has its own dark rules in the %s layout and stays out of the button rule", (_name, look) => {
    const html = renderEmailLayoutDocument({
      title: "Hello",
      bodyHtml: body,
      ...(look ? { eventLook: look } : {}),
    } as Parameters<typeof renderEmailLayoutDocument>[0]);
    const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
    expect(head).toContain(".em-body .em-callout{background:#241a33!important;border-left-color:#8cc8ea!important;}");
    expect(head).toContain(".em-body .em-callout a{color:#8cc8ea!important;}");
    // The light inline colors stay for clients that ignore the dark block.
    expect(html).toContain("background:#eef6f8;border-left:4px solid #0f6f8c");
    expect(html.includes(".em-bar{")).toBe(!look);
    if (!look) expect(head).toContain(".em-body td[bgcolor]:not(.em-callout){");
    expect(head).not.toMatch(/\.em-body td\[bgcolor\]\{/);
  });
});

describe("an email without a callout is unchanged in dark mode (#837 review)", () => {
  it("carries no callout rule and keeps the original button rule", () => {
    const html = renderEmailLayoutDocument({ title: "Hello", bodyHtml: renderEmailBodyHtml("Hello **all**.") });
    expect(html).not.toContain("em-callout");
    expect(html).toContain(".em-body td[bgcolor]{background:#1f6b94!important;}");
  });
});

describe("switching to plain text (#837 review)", () => {
  it("drops the callout fence lines and keeps the callout text", () => {
    const plain = sectionsToPlainMessage(payload(callout()));
    expect(plain.body).toBe("**Please note**\n\nGates close at 9 PM.");
    expect(plain.body).not.toContain(":::");
    expect(plain.tooLong).toBe(false);
  });

  it("reports a result over the plain message limit", () => {
    const long = Array.from({ length: 3 }, (_, i) => callout({ id: `c${i}`, text: "z".repeat(1000) }));
    const plain = sectionsToPlainMessage(payload(...long));
    expect(plain.length).toBeGreaterThan(LEGACY_ANNOUNCEMENT_BODY_MAX);
    expect(plain.tooLong).toBe(true);
  });

  it("matches fences the way the HTML renderer does: each line is trimmed first", () => {
    const source = "  :::callout  \nInside.\n   :::   \nAfter.";
    expect(renderEmailBodyHtml(source)).toContain("em-callout");
    expect(unwrapCalloutFences(source)).toBe("Inside.\nAfter.");
    expect(markdownToPlainText(source)).not.toContain(":::");
    // An unclosed fence is left as written, as in HTML.
    expect(unwrapCalloutFences(":::callout\nopen")).toBe(":::callout\nopen");
  });
});

describe("picture and link syntax in section fields (#837 review)", () => {
  it.each([
    ["a card description", schedule({ description: "see ![x](https://example.org/a.png)" })],
    ["a card link in a name", schedule({ name: "[x](https://example.org)" })],
    ["a photo caption", { ...blankSection("photo"), src: "https://example.org/a.png", alt: "Camp", caption: "![](https://example.org/a.png)" } as AnnouncementSection],
    ["a leader title", { ...blankSection("leader"), name: "Pat", title: "[x](https://example.org)", message: "Hi" } as AnnouncementSection],
    ["callout text", callout({ text: "a [b](https://example.org) c" })],
  ])("refuses it in %s", (_name, section) => {
    expect(messages(section).join(" ")).toMatch(/cannot contain !\[ or \]\(/);
  });

  it("still lets a Text section use links", () => {
    expect(messages({ ...blankSection("text"), text: "See [the map](https://example.org/map) and ![](https://example.org/a.png)." } as AnnouncementSection)).toEqual([]);
  });
});

describe("card links use the photo address rules (#837 review)", () => {
  it.each([
    "http://example.org/map",
    "https://user:pass@example.org/map",
    "https://localhost/map",
    "https://192.168.1.5/map",
    "https://10.0.0.1/map",
  ])("refuses %s", (linkUrl) => {
    expect(messages(schedule({ linkUrl, linkLabel: "Map" })).join(" ")).toContain("link must be a full https:// address");
  });

  it("accepts a public https address", () => {
    expect(messages(schedule({ linkUrl: "https://example.org/map", linkLabel: "Map" }))).toEqual([]);
  });
});
