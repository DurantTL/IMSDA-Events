import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getFormTemplate } from "@/modules/forms/definition";
import { orderQuantityRows, quantityFields } from "@/modules/registrations/order-quantities-export";
import type { RegistrationRecord } from "@/modules/registrations/repository";
import { toCsv } from "@/modules/reporting/csv";

/** The "Order quantities" CSV rows. Synthetic data only. */

const definition = getFormTemplate("music_festival")!.definition;

function registration(code: string, status: string, responses: Record<string, unknown>, attendeeCount = 2) {
  return {
    confirmationCode: code, status, attendeeCount,
    accountHolder: { firstName: "Pat", lastName: "Sample", email: "family@example.test", phone: "(515) 555-0100" },
    publicSubmission: { definition, responses },
  } as unknown as RegistrationRecord;
}

const family = { registrant_group: "Public or home school", home_school_name: "=Sample Home School", contact_name: "Pat Sample", mailing_address: { line1: "1 Sample Street", locality: "Sampleton", region: "IA", postalCode: "50001" }, dies_irae_copies: "3", extra_lunch_tickets: 2, dietary_needs: "Synthetic peanut note", lodging_request: "Synthetic text" };
const school = { registrant_group: "Adventist school", responsible_organization: "Not listed", responsible_organization_other: "Sample Christian School", contact_name: "Ada Sponsor", dies_irae_copies: "4" };
const list = [registration("REG-1", "SUBMITTED", family), registration("REG-2", "CONFIRMED", school, 5), registration("REG-3", "CANCELLED", school), registration("REG-4", "WAITLISTED", school, 1)];

describe("order quantities export", () => {
  it("has one row per active registration, the number questions as columns, and a total", () => {
    const rows = orderQuantityRows(list, [definition], { includeContactDetails: true });
    const header = rows[0] as string[];
    expect(rows.map((row) => row[0])).toEqual(["Confirmation code", "REG-1", "REG-2", "REG-4", "TOTAL (waitlisted not counted)"]);
    const column = (name: string) => rows.map((row) => row[header.indexOf(name)]);
    expect(column("NEW Dies Irae").slice(1)).toEqual([3, 4, 4, 7]);
    expect(column("Extra lunch tickets: how many?").slice(1)).toEqual([2, "", "", 2]);
    expect(column("Number of people").slice(1)).toEqual([2, 5, 1, 7]);
    expect(column("School or home school").slice(1, 3)).toEqual(["=Sample Home School", "Sample Christian School"]);
    expect(column("Mailing address")[1]).toBe("1 Sample Street, Sampleton, IA 50001");
    expect(toCsv(rows)).toContain("\"'=Sample Home School\"");
  });

  it("never carries sensitive or written answers, and hides phone and address without permission", () => {
    const rows = orderQuantityRows(list, [definition], { includeContactDetails: false });
    expect(rows[0]).not.toContain("Phone");
    expect(rows[0]).not.toContain("Mailing address");
    const csv = toCsv(rows);
    expect(csv).not.toMatch(/peanut|Synthetic text|Sample Street|555-0100|Dietary|Lodging/);
  });

  it("leaves out a number question flagged as sensitive", () => {
    const flagged = structuredClone(definition);
    flagged.sections.flatMap((section) => section.fields).find((field) => field.key === "dies_irae_copies")!.sensitive = true;
    expect(quantityFields(flagged).map((field) => field.key)).not.toContain("dies_irae_copies");
    expect(orderQuantityRows(list, [flagged], { includeContactDetails: false })[0]).not.toContain("NEW Dies Irae");
  });
});
