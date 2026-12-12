// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

import { ClubFormFillIn } from "@/components/club-form-fill-in";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { mount, type Mounted } from "./helpers/dom-render";

/**
 * #1685: a checkbox's help text sits under its label text, inside one block beside the box, so it reads right at 1280 and
 * 390 px; a box that starts checked starts checked only on a parent-facing form. Synthetic data only.
 */
const definition = {
  title: "Sample", description: "", confirmationMessage: "Thanks",
  sections: [{ id: "sec_a", title: "Approval", description: "", fields: [
    { id: "f_c", key: "youth_director_contact", label: "The youth director may contact our family.", helpText: "You can change this later from your Profile.", type: "CHECKBOX", scope: "REGISTRATION", required: false, options: [], defaultChecked: true },
  ] }],
} as unknown as RegistrationFormDefinition;

const base = { definition, sectionNotes: {}, sensitiveFieldKeys: [] as string[] };
let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const box = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

describe("checkbox help text and the starts-checked box (#1685)", () => {
  it("puts the label text and the help in one block next to the box", async () => {
    mounted = await mount(createElement(ClubFormFillIn, { ...base, mode: "link", token: "tok" }));
    const label = box(mounted.container).closest("label")!;
    expect(label.children).toHaveLength(2);
    const text = label.querySelector(".checkbox-label-text")!;
    expect(text.parentElement).toBe(label);
    expect(text.textContent).toContain("The youth director may contact our family.");
    expect(text.querySelector(".field-help")?.textContent).toContain("You can change this later");
    expect(box(mounted.container).checked).toBe(true);
  });

  it("starts unchecked for a director typing a paper form, and checked on a public form", async () => {
    mounted = await mount(createElement(ClubFormFillIn, { ...base, mode: "club", organizationId: "club-a", templateKey: "k", rosterMembers: [], doneHref: "/clubs" }));
    expect(box(mounted.container).checked).toBe(false);
    await mounted.unmount();
    mounted = await mount(createElement(ClubFormFillIn, { ...base, mode: "open", templateKey: "k", clubs: [{ id: "club-a", name: "Example Pathfinders" }] }));
    expect(box(mounted.container).checked).toBe(true);
  });
});
