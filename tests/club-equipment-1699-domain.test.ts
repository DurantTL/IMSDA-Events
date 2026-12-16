import { describe, expect, it } from "vitest";
import {
  EQUIPMENT_CONDITIONS,
  canManageClubEquipment,
  conditionAfterReturn,
  daysOverdue,
  isLoanOverdue,
  normalizeEquipmentNotes,
  normalizeEquipmentText,
  quantityAvailable,
  quantityOut,
} from "@/modules/club-equipment/domain";
import { clubEquipmentCreateSchema } from "@/modules/club-equipment/schemas";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubOptionalFeatureDefinitions, clubSwitchLines } from "@/modules/club-features/domain";
import { clubToolPaths, clubToolRoleAllows, clubToolsOnForRole } from "@/modules/club-features/tools";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

describe("club equipment rules (#1699), pure", () => {
  it("is an optional feature with a page, a switch line and a description", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain("club-equipment");
    expect(clubToolPaths["club-equipment"]).toBe("equipment");
    expect(clubSwitchLines["club-equipment"].length).toBeGreaterThan(10);
    expect(clubOptionalFeatureDefinitions["club-equipment"].description).toContain("no photos");
  });

  it("is managed by the director and deputy only", () => {
    expect(canManageClubEquipment(clubCapabilities("DIRECTOR"))).toBe(true);
    expect(canManageClubEquipment(clubCapabilities("DEPUTY"))).toBe(true);
    expect(canManageClubEquipment(clubCapabilities("REGISTRAR"))).toBe(false);
    expect(canManageClubEquipment(clubCapabilities("REPORTER"))).toBe(false);
  });

  it("shows its tile only to a role that can open it, and only while on", () => {
    expect(clubToolRoleAllows("club-equipment", clubCapabilities("DIRECTOR"))).toBe(true);
    expect(clubToolRoleAllows("club-equipment", clubCapabilities("REGISTRAR"))).toBe(false);
    expect(clubToolsOnForRole(["club-equipment"], clubCapabilities("DEPUTY"))).toEqual(["club-equipment"]);
    expect(clubToolsOnForRole([], clubCapabilities("DEPUTY"))).toEqual([]);
    expect(clubToolsOnForRole(["club-equipment"], clubCapabilities("REGISTRAR"))).toEqual([]);
  });

  it("counts what is out and what is on the shelf, never below zero", () => {
    expect(quantityOut([{ quantity: 2 }, { quantity: 1 }])).toBe(3);
    expect(quantityAvailable(5, [{ quantity: 2 }])).toBe(3);
    expect(quantityAvailable(1, [{ quantity: 2 }])).toBe(0);
  });

  it("calls a loan overdue only after its due day, and never once it is back", () => {
    expect(isLoanOverdue({ dueDate: "2026-11-11", returnedAt: null }, "2026-11-12")).toBe(true);
    expect(isLoanOverdue({ dueDate: "2026-11-12", returnedAt: null }, "2026-11-12")).toBe(false);
    expect(isLoanOverdue({ dueDate: "2026-11-01", returnedAt: new Date("2026-11-05T12:00:00Z") }, "2026-11-12")).toBe(false);
  });

  it("counts whole days late across a month end and a clock change", () => {
    expect(daysOverdue("2026-10-31", "2026-11-02")).toBe(2);
    expect(daysOverdue("2026-11-01", "2026-11-12")).toBe(11);
    expect(daysOverdue("2026-11-12", "2026-11-12")).toBe(0);
    expect(daysOverdue("2026-11-20", "2026-11-12")).toBe(0);
  });

  it("only ever lowers an item's condition on a return", () => {
    expect(conditionAfterReturn("GOOD", "POOR")).toBe("POOR");
    expect(conditionAfterReturn("FAIR", "NEW")).toBe("FAIR");
    expect(conditionAfterReturn("GOOD", "GOOD")).toBe("GOOD");
    for (const condition of EQUIPMENT_CONDITIONS) expect(conditionAfterReturn(condition, condition)).toBe(condition);
  });
});

describe("equipment text (#1699)", () => {
  it("keeps one line for a name, and line breaks (one blank line at most) for a note", () => {
    expect(normalizeEquipmentText("  Six   person\ttent ")).toBe("Six person tent");
    expect(normalizeEquipmentNotes("  Poles  in\tbag \r\nPegs missing\n\n\n\nCheck zip  ")).toBe("Poles in bag\nPegs missing\n\nCheck zip");
  });

  it("saves a note with its line breaks, and still refuses other control characters", () => {
    const parsed = clubEquipmentCreateSchema.parse({ name: "Tent", quantity: 1, condition: "GOOD", notes: "One\n\n\nTwo" });
    expect(parsed.notes).toBe("One\n\nTwo");
    expect(clubEquipmentCreateSchema.safeParse({ name: "Tent", quantity: 1, condition: "GOOD", notes: "Bad\u0001" }).success).toBe(false);
    expect(clubEquipmentCreateSchema.safeParse({ name: "Te\nnt", quantity: 1, condition: "GOOD" }).data?.name).toBe("Te nt");
  });
});
