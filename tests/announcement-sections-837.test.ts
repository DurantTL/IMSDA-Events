import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ANNOUNCEMENT_SECTIONS_VERSION,
  AnnouncementSectionsError,
  SECTION_LIMITS,
  announcementDisplaySource,
  blankSection,
  compileSectionsToMarkdown,
  moveSection,
  parseAnnouncementSections,
  resolveAnnouncementContent,
  sectionsDisplayText,
  validateAnnouncementSections,
  type AnnouncementSection,
  type AnnouncementSectionsPayload,
} from "@/modules/communications/announcement-sections";
import { markdownToPlainText, renderEmailBodyHtml } from "@/modules/communications/email-html";
import { announcementBodyForDisplay } from "@/modules/communications/message-file-rules";
import { announcementSendCheckInput, runSendCheck } from "@/modules/communications/send-check";
import { announcementDraftSchema } from "@/modules/communications/schemas";
import { announcementDraftBaseline, announcementDraftIsDirty, blankAnnouncementValues } from "@/components/announcement-draft-dirty";
import { DEFAULT_MESSAGE_TEMPLATES, renderMessageTemplate, SAMPLE_MESSAGE_TEMPLATE_CONTEXT } from "@/modules/communications/templates";

const FILE_ID = "cm9abc123def456";

function payload(...sections: AnnouncementSection[]): AnnouncementSectionsPayload {
  return { version: ANNOUNCEMENT_SECTIONS_VERSION, sections };
}

const text = (value: string) => ({ ...blankSection("text"), text: value }) as AnnouncementSection;
const schedule = (overrides: Record<string, unknown> = {}) => ({
  ...blankSection("schedule"),
  title: "Friday arrival",
  cards: [{ id: "c1", name: "Check-in opens", when: "Friday, 3:00 PM", place: "Main lodge", description: "Bring your confirmation.", linkUrl: "https://example.org/map", linkLabel: "Directions" }],
  ...overrides,
}) as AnnouncementSection;
const photo = (overrides: Record<string, unknown> = {}) => ({ ...blankSection("photo"), src: `msgfile:${FILE_ID}`, alt: "Campers at the lodge", caption: "Last year", ...overrides }) as AnnouncementSection;
const scripture = () => ({ ...blankSection("scripture"), text: "Be still, and know that I am God.", reference: "Psalm 46:10" }) as AnnouncementSection;
const leader = (overrides: Record<string, unknown> = {}) => ({ ...blankSection("leader"), name: "Pat Example", title: "Conference president", message: "Welcome, everyone.\n\nWe are glad you are here.", photoSrc: "https://example.org/pat.jpg", ...overrides }) as AnnouncementSection;
const callout = () => ({ ...blankSection("callout"), title: "Please note", text: "Gates close at 9 PM." }) as AnnouncementSection;

describe("legacy bodies are unchanged (#837)", () => {
  const cases = JSON.parse(readFileSync("tests/fixtures/announcement-legacy-bodies-837.json", "utf8")) as Array<{ body: string; html: string; plain: string; display: string }>;

  it("renders every recorded legacy body byte for byte as it did before sections existed", () => {
    expect(cases.length).toBeGreaterThan(5);
    for (const entry of cases) {
      expect(renderEmailBodyHtml(entry.body)).toBe(entry.html);
      expect(markdownToPlainText(entry.body)).toBe(entry.plain);
      expect(announcementBodyForDisplay(entry.body)).toBe(entry.display);
    }
  });

  it("a message with no sections saves exactly as typed and is held to the original limits", () => {
    expect(resolveAnnouncementContent({ body: "Check-in opens at 3 PM." })).toEqual({ body: "Check-in opens at 3 PM.", sections: null });
    expect(resolveAnnouncementContent({ body: "x", sections: null })).toEqual({ body: "x", sections: null });
    expect(announcementDraftSchema.safeParse({ title: "Arrival", body: "Hi" }).success).toBe(false);
    expect(announcementDraftSchema.safeParse({ title: "Arrival", body: "x".repeat(2001) }).success).toBe(false);
    expect(announcementDraftSchema.safeParse({ title: "Arrival", body: "Hello there" }).success).toBe(true);
  });

  it("feeds show the body as before when there are no sections", () => {
    expect(announcementDisplaySource({ body: "# Hi\n\n**There**" })).toBe("# Hi\n\n**There**");
    expect(announcementDisplaySource({ body: "kept", sections: { version: 99, sections: [] } })).toBe("kept");
  });

  it("an unclosed callout fence stays an ordinary line", () => {
    expect(renderEmailBodyHtml(":::callout\nopen")).toContain(":::callout<br />open");
  });
});

describe("compiling sections to Markdown", () => {
  it("compiles each section type to the Markdown the existing renderer understands", () => {
    const md = compileSectionsToMarkdown(payload(text("Hello **all**."), schedule(), photo(), scripture(), leader(), callout()));
    expect(md).toBe([
      "Hello **all**.",
      "### Friday arrival\n\n**Check-in opens**\nFriday, 3:00 PM · Main lodge\nBring your confirmation.\n[Directions](https://example.org/map)",
      `![Campers at the lodge](msgfile:${FILE_ID})\n\n_Last year_`,
      "_“Be still, and know that I am God.”_\n— Psalm 46:10",
      "![Photo of Pat Example](https://example.org/pat.jpg)\n\nWelcome, everyone.\n\nWe are glad you are here.\n\n**Pat Example**\nConference president",
      ":::callout\n**Please note**\n\nGates close at 9 PM.\n:::",
    ].join("\n\n"));
  });

  it("renders the callout as a highlighted box and the rest through the same escaped renderer", () => {
    const html = renderEmailBodyHtml(compileSectionsToMarkdown(payload(callout(), schedule(), photo())));
    expect(html).toContain('<table role="presentation"');
    expect(html).toContain("border-left:4px solid #0f6f8c");
    expect(html).toContain("<strong>Please note</strong>");
    expect(html).toContain('<h3 style=');
    expect(html).toContain(`<img src="msgfile:${FILE_ID}" alt="Campers at the lodge"`);
    expect(html).toContain('<a href="https://example.org/map"');
    expect(html).not.toContain(":::");
  });

  it("never lets staff text become markup", () => {
    const html = renderEmailBodyHtml(compileSectionsToMarkdown(payload(
      text("<script>alert(1)</script> <img src=x onerror=alert(1)>"),
      callout(),
      { ...scripture(), text: "<b>bold</b> & \"quoted\"" } as AnnouncementSection,
    )));
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;");
  });

  it("gives every section a readable plain-text part from the same message", () => {
    const plain = markdownToPlainText(compileSectionsToMarkdown(payload(text("Hello."), schedule(), photo(), scripture(), leader(), callout())));
    expect(plain).toContain("Friday arrival");
    expect(plain).toContain("Check-in opens\nFriday, 3:00 PM · Main lodge\nBring your confirmation.\nDirections: https://example.org/map");
    expect(plain).toContain("Psalm 46:10");
    expect(plain).toContain("Pat Example\nConference president");
    expect(plain).toContain("Please note\n\nGates close at 9 PM.");
    for (const noise of ["###", "**", ":::", "<", "{.button}"]) expect(plain).not.toContain(noise);
  });

  it("shows public pages plain text with a picture as its description, never its address", () => {
    const shown = sectionsDisplayText(payload(schedule(), photo(), leader(), callout()));
    expect(shown).toContain("[Image: Campers at the lodge]");
    expect(shown).toContain("[Image: Photo of Pat Example]");
    expect(shown).not.toContain("msgfile:");
    expect(shown).not.toContain("pat.jpg");
    expect(shown).not.toContain("###");
    expect(announcementDisplaySource({ body: "ignored", sections: payload(callout()) })).toBe("Please note\n\nGates close at 9 PM.");
  });

  it("goes through the announcement template and the send check like any message", () => {
    const body = compileSectionsToMarkdown(payload(schedule(), photo(), callout()));
    const defaults = DEFAULT_MESSAGE_TEMPLATES.EVENT_ANNOUNCEMENT;
    const rendered = renderMessageTemplate(
      { subject: defaults.subject, body: defaults.body },
      { ...SAMPLE_MESSAGE_TEMPLATE_CONTEXT, announcement_title: "Friday", announcement_body: body },
    );
    expect(rendered.bodyHtml).toContain('<table role="presentation"');
    expect(rendered.bodyHtml).toContain("Check-in opens");
    const check = runSendCheck(announcementSendCheckInput({
      templateSubject: defaults.subject,
      templateBody: defaults.body,
      announcement: { title: "Friday", body },
    }));
    expect(check.errors).toEqual([]);
  });
});

describe("validation", () => {
  const messages = (value: AnnouncementSectionsPayload, known?: Set<string>) => validateAnnouncementSections(value, { knownImageIds: known }).map((issue) => issue.message);

  it("accepts a complete list", () => {
    expect(messages(payload(text("Hello."), schedule(), photo(), scripture(), leader(), callout()), new Set([FILE_ID]))).toEqual([]);
  });

  it("requires at least one section and rejects empty ones", () => {
    expect(messages(payload())[0]).toContain("at least one section");
    expect(messages(payload(text("  ")))[0]).toContain("is empty");
    expect(messages(payload(callout(), { ...callout(), id: "x2", text: "" } as AnnouncementSection))[0]).toContain("Highlighted callout 2");
    expect(messages(payload(schedule({ cards: [] })))[0]).toContain("at least one card");
    expect(messages(payload(schedule({ cards: [{ id: "c1", name: "", when: "", place: "", description: "", linkUrl: "", linkLabel: "" }] })))[0]).toContain("Card 1 name is empty");
  });

  it("requires alt text and an approved picture source", () => {
    expect(messages(payload(photo({ alt: "" })))).toEqual([expect.stringContaining("alt text")]);
    expect(messages(payload(photo({ src: "" })))[0]).toContain("Choose a picture");
    for (const src of ["http://example.org/a.jpg", "javascript:alert(1)", "data:image/png;base64,AAAA", "https://localhost/a.jpg", "https://10.0.0.5/a.jpg", "https://example.org/a b.jpg", "https://example.org/a(1).jpg", "//example.org/a.jpg", "msgfile:x"]) {
      expect(messages(payload(photo({ src }))), src).not.toEqual([]);
    }
    expect(messages(payload(photo({ src: "https://example.org/a.jpg" })))).toEqual([]);
    expect(messages(payload(leader({ photoSrc: "http://example.org/a.jpg" })))[0]).toContain("https://");
    expect(messages(payload(leader({ photoSrc: "" })))).toEqual([]);
  });

  it("reports an uploaded picture that is missing", () => {
    expect(messages(payload(photo()), new Set())[0]).toContain("no longer available");
    expect(messages(payload(leader({ photoSrc: `msgfile:${FILE_ID}` })), new Set())[0]).toContain("no longer available");
  });

  it("allows only safe https links on a card", () => {
    const card = (linkUrl: string, linkLabel = "Link") => schedule({ cards: [{ id: "c1", name: "Event", when: "", place: "", description: "", linkUrl, linkLabel }] });
    for (const url of ["http://example.org", "javascript:alert(1)", "mailto:a@example.org", "https://example.org/a b", "https://example.org/(x)", "example.org", "https://x.org/\"onclick"]) {
      expect(messages(payload(card(url))), url).not.toEqual([]);
    }
    expect(messages(payload(card("https://example.org/path?q=1")))).toEqual([]);
    expect(messages(payload(card("", "Orphan label")))[0]).toContain("no address");
  });

  it("limits very long sections, many sections, many cards, and the whole message", () => {
    expect(messages(payload(text("x".repeat(2001))))[0]).toContain("too long");
    expect(messages(payload(callout(), { ...callout(), id: "b", text: "y".repeat(SECTION_LIMITS.long + 1) } as AnnouncementSection))[0]).toContain("too long");
    expect(messages(payload(...Array.from({ length: SECTION_LIMITS.sections + 1 }, (_, i) => ({ ...callout(), id: `c${i}` }) as AnnouncementSection)))[0]).toContain("at most");
    const cards = Array.from({ length: SECTION_LIMITS.cards + 1 }, (_, i) => ({ id: `k${i}`, name: `Card ${i}`, when: "", place: "", description: "", linkUrl: "", linkLabel: "" }));
    expect(messages(payload(schedule({ cards })))[0]).toContain("at most");
    const long = Array.from({ length: 6 }, (_, i) => ({ ...callout(), id: `l${i}`, text: "z".repeat(1100) }) as AnnouncementSection);
    expect(messages(payload(...long)).at(-1)).toContain("The message is too long");
  });

  it("keeps a field from breaking the structure around it", () => {
    expect(messages(payload(callout(), { ...scripture(), reference: "# Heading" } as AnnouncementSection))[0]).toContain("starts with");
    expect(messages(payload({ ...callout(), text: "line\n::: injected" } as AnnouncementSection))[0]).toContain("starts with");
    expect(messages(payload({ ...callout(), title: "one\ntwo" } as AnnouncementSection))[0]).toContain("one line");
    expect(messages(payload(photo({ alt: "has ] bracket" })))[0]).toContain("cannot contain");
    expect(messages(payload(text("- a list\n- is fine in a text section\n\n# and a heading"))).length).toBe(0);
    expect(messages(payload(text("fine\n:::callout\nnot allowed"))).length).toBe(1);
  });
});

describe("saving", () => {
  it("compiles on the server and ignores a client body when there are sections", () => {
    const result = resolveAnnouncementContent({ body: "client says something else", sections: payload(callout()) });
    expect(result.body).toBe(compileSectionsToMarkdown(payload(callout())));
    expect(result.sections?.version).toBe(1);
  });

  it("refuses invalid sections and unknown versions with a plain message", () => {
    expect(() => resolveAnnouncementContent({ body: "", sections: payload(text("")) })).toThrow(AnnouncementSectionsError);
    expect(() => resolveAnnouncementContent({ body: "", sections: { version: 2, sections: [] } })).toThrow(/not in a format/);
    expect(() => resolveAnnouncementContent({ body: "", sections: { version: 1, sections: [{ id: "a", type: "html", html: "<b>" }] } })).toThrow(AnnouncementSectionsError);
  });

  it("the draft schema lets sections through without a typed message", () => {
    expect(announcementDraftSchema.safeParse({ title: "Arrival", sections: payload(callout()) }).success).toBe(true);
    const parsed = parseAnnouncementSections({ version: 1, sections: [{ id: "a", type: "text", text: "x", extra: "<b>" }] });
    expect(parsed?.sections[0]).toEqual({ id: "a", type: "text", text: "x" });
  });
});

describe("reordering and dirty protection", () => {
  it("moves a section up or down and leaves out-of-range moves alone", () => {
    expect(moveSection(["a", "b", "c"], 1, 0)).toEqual(["b", "a", "c"]);
    expect(moveSection(["a", "b", "c"], 1, 2)).toEqual(["a", "c", "b"]);
    expect(moveSection(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveSection(["a", "b", "c"], 2, 3)).toEqual(["a", "b", "c"]);
  });

  it("treats a change to the sections, even only their order, as an unsaved edit (#1104)", () => {
    const first = payload(text("One."), callout());
    const base = { ...blankAnnouncementValues, title: "Arrival", body: compileSectionsToMarkdown(first), sections: first };
    const baseline = announcementDraftBaseline(base, []);
    expect(announcementDraftIsDirty(baseline, base, [])).toBe(false);
    const reordered = payload(...moveSection(first.sections, 0, 1));
    expect(announcementDraftIsDirty(baseline, { ...base, sections: reordered, body: compileSectionsToMarkdown(reordered) }, [])).toBe(true);
    expect(announcementDraftIsDirty(announcementDraftBaseline(blankAnnouncementValues, []), blankAnnouncementValues, [])).toBe(false);
  });
});

describe("the section list editor (#837)", () => {
  it("has keyboard Up and Down buttons, a Remove button and 44px targets on every section", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { AnnouncementSectionsEditor } = await import("@/components/announcement-sections-editor");
    const html = renderToStaticMarkup(createElement(AnnouncementSectionsEditor, {
      eventId: "event-1",
      value: payload(text("One."), callout(), photo()),
      onChange: () => {},
      images: [],
      onImageUploaded: () => {},
      issues: [],
      showIssues: false,
    }));
    expect(html).toContain('aria-label="Move Text 1 up"');
    expect(html).toContain('aria-label="Move Highlighted callout 2 down"');
    expect(html).toContain('aria-label="Remove Photo with caption 3"');
    // The first section cannot move up and the last cannot move down.
    expect(html).toMatch(/<button[^>]*data-move="[^"]*:up"[^>]*disabled=""[^>]*aria-label="Move Text 1 up"|<button[^>]*disabled=""[^>]*aria-label="Move Text 1 up"/);
    expect(html).toContain('aria-live="polite"');
    const css = readFileSync("components/announcement-sections-editor.module.css", "utf8");
    expect(css).toMatch(/\.tools button[\s\S]*min-height: var\(--touch-target\)/);
    expect(css).toMatch(/\.fields input[\s\S]*min-height: var\(--touch-target\)/);
    expect(css).not.toMatch(/\.sr-only|visually-?hidden/i);
  });

  it("shows a section's findings only once asked, and names the field", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { AnnouncementSectionsEditor } = await import("@/components/announcement-sections-editor");
    const value = payload(photo({ alt: "" }));
    const issues = validateAnnouncementSections(value);
    const render = (showIssues: boolean) => renderToStaticMarkup(createElement(AnnouncementSectionsEditor, {
      eventId: "event-1", value, onChange: () => {}, images: [], onImageUploaded: () => {}, issues, showIssues,
    }));
    expect(render(false)).not.toContain("is empty. Fill it in");
    expect(render(true)).toContain("is empty. Fill it in");
    expect(render(true)).toContain('aria-invalid="true"');
  });
});
