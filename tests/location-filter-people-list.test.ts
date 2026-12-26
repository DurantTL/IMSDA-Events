import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(path, "utf8");

describe("location filter on staff pages", () => {
  it("makes the registrations list take the new location's rows while staying mounted", () => {
    const workspace = source("components/people-workspace.tsx");
    expect(workspace).toContain("if (shownLocationId !== locationId) {");
    expect(workspace).toContain("setRegistrations(initialRegistrations);");
  });

  it("keeps the check-in page's location label out of a client file, so the server can call it", () => {
    expect(source("modules/event-locations/label.ts")).not.toMatch(/^"use client"/);
    expect(source("app/(workspace)/check-in/page.tsx")).toContain('import { deskLocationLabel } from "@/modules/event-locations/label";');
  });
});
