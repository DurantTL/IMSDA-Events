import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { platformTabFromParam, platformTabs } from "@/components/platform-settings-tabs";
import { platformSettingsFields } from "@/components/platform-settings-impact";

const source = readFileSync(join(process.cwd(), "components/platform-settings-workspace.tsx"), "utf8");

describe("Platform settings tabs (design change 5, rule L17)", () => {
  it("has four tabs with Organization first", () => {
    expect(platformTabs.map((tab) => tab.label)).toEqual(["Organization", "Events", "Emails and invoices", "Alerts and technical"]);
  });

  it("reads the tab from the address and falls back to Organization", () => {
    expect(platformTabFromParam("emails")).toBe("emails");
    expect(platformTabFromParam("alerts")).toBe("alerts");
    expect(platformTabFromParam("nonsense")).toBe("organization");
    expect(platformTabFromParam(undefined)).toBe("organization");
  });

  it("keeps one form, one save button and every section on the page, inside a hidden-not-removed tab panel", () => {
    expect((source.match(/<form /g) ?? []).length).toBe(1);
    expect((source.match(/className="primary-button"/g) ?? []).length).toBe(1);
    for (const key of ["organization", "events", "emails", "alerts"]) {
      expect(source).toContain(`tabId="platform-tab-${key}"`);
      expect(source).toContain(`hidden={tab !== "${key}"}`);
    }
    for (const heading of ["platform-identity-heading", "platform-defaults-heading", "platform-homepage-heading", "platform-email-layout-heading", "platform-invoices-heading", "platform-alerts-heading", "platform-advanced-heading"]) {
      expect(source).toContain(`aria-labelledby="${heading}"`);
    }
  });

  it("puts every editable field on a tab so a failed save can show it", () => {
    expect(platformSettingsFields.length).toBeGreaterThan(10);
    expect(source).toContain("tabOfField(first)");
  });
});
