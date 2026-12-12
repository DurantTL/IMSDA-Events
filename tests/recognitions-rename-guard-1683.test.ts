// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renameDraftsEdited } from "@/components/recognitions-workspace";

/** #1683: the rename boxes on the recognitions list keep unsaved typing safe, and a rename error shows under its own box. Synthetic data only. */

const definitions = [
  { id: "r1", name: "Memory verses", isActive: true, item: "PIN" as const },
  { id: "r2", name: "Bible reading", isActive: true, item: "PATCH" as const },
];

describe("renameDraftsEdited", () => {
  it("is clean when nothing is typed, or a box is typed back to the saved name", () => {
    expect(renameDraftsEdited(definitions, {})).toBe(false);
    expect(renameDraftsEdited(definitions, { r1: "Memory verses" })).toBe(false);
    expect(renameDraftsEdited(definitions, { r1: "  Memory verses  " })).toBe(false);
  });
  it("counts a different name in any one box", () => {
    expect(renameDraftsEdited(definitions, { r2: "Bible reading plan" })).toBe(true);
    expect(renameDraftsEdited(definitions, { r1: "Memory verses", r2: "" })).toBe(true);
  });
  it("ignores a draft for a recognition that is no longer listed", () => {
    expect(renameDraftsEdited(definitions, { gone: "Something" })).toBe(false);
  });
});

describe("recognitions workspace source", () => {
  const source = readFileSync(join(__dirname, "..", "components/recognitions-workspace.tsx"), "utf8");
  it("guards the rename boxes as well as the add field", () => {
    expect(source).toMatch(/useUnsavedChangesGuard\([^\n]*renameDraftsEdited\(state\.definitions, renames\)/);
    expect(source).toMatch(/useUnsavedChangesGuard\([^\n]*name\.trim\(\) !== ""/);
  });
  it("shows a rename error under its own row and ties it to the box", () => {
    expect(source).toContain("rowErrors");
    expect(source).toContain("aria-describedby={rowError ? errorId : undefined}");
    expect(source).not.toMatch(/setDefineMessage\(\{ tone: "error"[^\n]*\n[^\n]*setRenames/);
  });
});

describe("coordinator page is read-only for names and on or off (Caleb, 2026-12-07)", () => {
  const source = readFileSync(join(__dirname, "..", "components/recognitions-workspace.tsx"), "utf8");
  const page = readFileSync(join(__dirname, "..", "app/(public)/account/(portal)/area-clubs/events/[eventId]/recognitions/page.tsx"), "utf8");
  it("passes canEditDefinitions={false} from the coordinator page and shows the director note", () => {
    expect(page).toContain("canEditDefinitions={false}");
    expect(source).toContain("The event director changes these names");
  });
  it("only renders the rename and switch controls when editing is allowed", () => {
    expect(source).toMatch(/canEditDefinitions && state\.definitions\.map/);
    expect(source).toMatch(/!canEditDefinitions && state\.definitions\.map/);
  });
});
