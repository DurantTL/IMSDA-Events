// @vitest-environment jsdom
import { createElement, useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { buttonByText, click, flush, mount, typeInto, type Mounted } from "./helpers/dom-render";
import {
  ANNOUNCEMENT_SECTIONS_VERSION,
  blankSection,
  validateAnnouncementSections,
  type AnnouncementSection,
  type AnnouncementSectionsPayload,
} from "@/modules/communications/announcement-sections";
import { AnnouncementSectionsEditor } from "@/components/announcement-sections-editor";

const text = (id: string, value = "") => ({ ...blankSection("text"), id, text: value }) as AnnouncementSection;

const seen: { latest: AnnouncementSectionsPayload | null; uploading: boolean[] } = { latest: null, uploading: [] };
const sectionsNow = () => seen.latest!;

function Harness({ initial, showIssues = false }: { initial: AnnouncementSectionsPayload; showIssues?: boolean }) {
  const [value, setValue] = useState(initial);
  useEffect(() => { seen.latest = value; });
  return createElement(AnnouncementSectionsEditor, {
    eventId: "event-1",
    value,
    onChange: (update) => setValue((current) => update(current)),
    onUploadingChange: (uploading: boolean) => seen.uploading.push(uploading),
    images: [],
    onImageUploaded: () => {},
    issues: showIssues ? validateAnnouncementSections(value) : [],
    showIssues,
  });
}

describe("the section list editor, review fixes (#837)", () => {
  let mounted: Mounted | null = null;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    vi.unstubAllGlobals();
  });

  it("an upload that finishes later keeps what was typed meanwhile, and counts as unsaved work while it runs", async () => {
    seen.uploading = [];
    let finish: (value: unknown) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { finish = resolve; })));
    const photo = { ...blankSection("photo"), id: "p1" } as AnnouncementSection;
    mounted = await mount(createElement(Harness, { initial: { version: ANNOUNCEMENT_SECTIONS_VERSION, sections: [text("t1"), photo] } }));
    const fileInput = mounted.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["x"], "a.png", { type: "image/png" });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
    await act(async () => { fileInput.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(seen.uploading.at(-1)).toBe(true);

    // Typing while the upload runs.
    const textArea = mounted.container.querySelector<HTMLTextAreaElement>('[data-section="t1"] textarea')!;
    await typeInto(textArea, "Typed during upload");
    const alt = mounted.container.querySelector<HTMLInputElement>('[data-section="p1"] input[id$="-alt"]')!;
    await typeInto(alt, "Campers");

    await act(async () => {
      finish({ ok: true, json: async () => ({ file: { id: "cm9abc123def456", filename: "a.png" } }) });
    });
    await flush();

    const sections = sectionsNow().sections;
    expect(sections[0]).toMatchObject({ id: "t1", text: "Typed during upload" });
    expect(sections[1]).toMatchObject({ id: "p1", src: "msgfile:cm9abc123def456", alt: "Campers" });
    expect(seen.uploading.at(-1)).toBe(false);
  });

  it("moves focus into the restored section after Put it back", async () => {
    seen.uploading = [];
    mounted = await mount(createElement(Harness, { initial: { version: ANNOUNCEMENT_SECTIONS_VERSION, sections: [text("t1", "One"), text("t2", "Two")] } }));
    await click(mounted.container.querySelector<HTMLButtonElement>('button[aria-label="Remove Text 1"]')!);
    expect(sectionsNow().sections.map((s) => s.id)).toEqual(["t2"]);
    await click(buttonByText(mounted.container, "Put it back"));
    await flush();
    expect(sectionsNow().sections.map((s) => s.id)).toEqual(["t1", "t2"]);
    expect(document.activeElement).toBe(mounted.container.querySelector('[data-section="t1"] textarea'));
  });

  it("removing a schedule card can be undone, and focus lands in the restored card", async () => {
    seen.uploading = [];
    const schedule = blankSection("schedule") as Extract<AnnouncementSection, { type: "schedule" }>;
    const cards = [{ ...schedule.cards[0], id: "k1", name: "First" }, { ...schedule.cards[0], id: "k2", name: "Second" }];
    mounted = await mount(createElement(Harness, { initial: { version: ANNOUNCEMENT_SECTIONS_VERSION, sections: [{ ...schedule, cards }] } }));
    await click(mounted.container.querySelector<HTMLButtonElement>('button[aria-label="Remove card 1"]')!);
    const after = sectionsNow().sections[0] as typeof schedule;
    expect(after.cards.map((c) => c.id)).toEqual(["k2"]);
    expect(document.activeElement).toBe(buttonByText(mounted.container, "Put the card back"));
    await click(buttonByText(mounted.container, "Put the card back"));
    await flush();
    expect((sectionsNow().sections[0] as typeof schedule).cards.map((c) => c.id)).toEqual(["k1", "k2"]);
    expect(document.activeElement).toBe(mounted.container.querySelector('[data-card="k1"] input'));
  });

  it("renders each error outside its label, once, with a unique id the field points at", async () => {
    seen.uploading = [];
    const schedule = blankSection("schedule") as Extract<AnnouncementSection, { type: "schedule" }>;
    mounted = await mount(createElement(Harness, {
      showIssues: true,
      initial: { version: ANNOUNCEMENT_SECTIONS_VERSION, sections: [text("t1", ""), { ...schedule, cards: [{ ...schedule.cards[0], id: "k1", name: "" }] }] },
    }));
    const alerts = [...mounted.container.querySelectorAll('[id$="-error"]')];
    expect(alerts.length).toBeGreaterThan(1);
    const ids = alerts.map((alert) => alert.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const alert of alerts) {
      expect(alert.closest("label")).toBeNull();
      const field = mounted.container.querySelector(`[aria-describedby~="${alert.id}"]`);
      expect(field).not.toBeNull();
    }
  });
});
