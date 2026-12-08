import { describe, expect, it } from "vitest";
import { buildRequestPanel } from "@/components/event-modules-page-model";
import { moduleDestinationStates } from "@/components/module-destination-states";
import { canEnableForEvent, defaultModuleKeys, eventModuleDefinition, systemAdminOnlyModuleKeys } from "@/modules/event-modules/catalog";

/** The constituency session module (#2047): off by default, any event, and only a system administrator can turn it on. */
describe("the constituency session module", () => {
  it("is off by default for every audience and applies to any event", () => {
    expect(eventModuleDefinition("constituency-session")).toMatchObject({ appliesTo: "any", alwaysOn: false, offByDefault: true, routes: ["/more/constituency-session"] });
    expect(defaultModuleKeys("GENERAL")).not.toContain("constituency-session");
    expect(defaultModuleKeys("CLUB")).not.toContain("constituency-session");
    expect(canEnableForEvent("constituency-session", "GENERAL")).toBe(true);
    expect(systemAdminOnlyModuleKeys).toEqual(["constituency-session"]);
  });

  it("is never offered to an event administrator to request", () => {
    const entries = buildRequestPanel({ effective: new Set(), dataPresent: new Set(), audience: "GENERAL", requests: [], canRequest: true });
    expect(entries.map((entry) => entry.definition.key)).not.toContain("constituency-session");
  });

  it("is listed as turn-on-able only for a system administrator", () => {
    const base = { hiddenCardKeys: new Set(["constituency-session"]), audience: "GENERAL" as const, canConfigure: true, eventQuery: "?event=e1" };
    expect(moduleDestinationStates({ ...base, isSystemAdmin: false }).map((entry) => entry.moduleKey)).not.toContain("constituency-session");
    expect(moduleDestinationStates({ ...base, isSystemAdmin: true }).find((entry) => entry.moduleKey === "constituency-session")).toMatchObject({ state: "requestable" });
  });
});
