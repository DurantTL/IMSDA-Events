import { describe, expect, it } from "vitest";
import {
  eventWebsiteAnchorId,
  eventWebsiteInputSchema,
  parseEventWebsiteMenu,
  resolveEventWebsiteMenu,
} from "@/modules/events/website";

const targets = { registerHref: "#registration-options", helpHref: null };
const section = (over: Record<string, unknown> = {}) => ({ id: "s1", kind: "RICH_TEXT" as const, title: "Schedule", body: "Text", placement: "PUBLIC_PAGE", ...over });
const item = (type: string, value = "", label = "Item") => ({ label, type, value });

describe("event website menu (#2288)", () => {
  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,hello",
    "vbscript:msgbox",
    "file:///etc/hosts",
    "mailto:office@example.org",
    "//example.org",
    "/relative",
    "example.org",
    "",
  ])("refuses %j on save and drops it on read", (value) => {
    expect(eventWebsiteInputSchema.safeParse({ isEnabled: true, menu: [item("URL", value)] }).success).toBe(false);
    expect(parseEventWebsiteMenu([item("URL", value)])).toEqual([]);
  });

  it("accepts http and https addresses", () => {
    const menu = [item("URL", "https://example.org/a"), item("URL", "http://example.org")];
    expect(eventWebsiteInputSchema.parse({ isEnabled: true, menu }).menu).toEqual(menu);
  });

  it("refuses extra fields, long labels, too many items and a section item with no section", () => {
    const bad = (menu: unknown[]) => eventWebsiteInputSchema.safeParse({ isEnabled: true, menu }).success;
    expect(bad([{ ...item("REGISTER"), style: "color: red" }])).toBe(false);
    expect(bad([item("REGISTER", "", "x".repeat(31))])).toBe(false);
    expect(bad(Array.from({ length: 7 }, () => item("REGISTER")))).toBe(false);
    expect(bad([item("SECTION")])).toBe(false);
    expect(eventWebsiteInputSchema.safeParse({ isEnabled: true, menu: [], css: "" }).success).toBe(false);
  });

  it("resolves items to page anchors and outside links, leaving out what the page lacks", () => {
    const menu = parseEventWebsiteMenu([
      item("REGISTER", "ignored", "Register"),
      item("SECTION", "Schedule", "Times"),
      item("SECTION", "Gone", "Gone"),
      item("HELP", "", "Help"),
      item("URL", "https://example.org", "Office"),
    ]);
    expect(resolveEventWebsiteMenu(menu, [section()], targets)).toEqual([
      { label: "Register", href: "#registration-options", external: false },
      { label: "Times", href: `#${eventWebsiteAnchorId("s1")}`, external: false },
      { label: "Office", href: "https://example.org", external: true },
    ]);
  });

  it("does not link to a section the page does not draw", () => {
    const menu = parseEventWebsiteMenu([item("SECTION", "Schedule")]);
    for (const hidden of [
      section({ body: "  " }),
      section({ kind: "HERO" }),
      section({ kind: "FAQ", placement: "REGISTRATION_FORM" }),
      section({ kind: "IMAGE", data: {} }),
      section({ kind: "STEPS", items: [] }),
    ]) {
      expect(resolveEventWebsiteMenu(menu, [hidden], targets)).toEqual([]);
    }
  });
});
