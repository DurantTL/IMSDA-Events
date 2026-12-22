import { describe, expect, it, vi } from "vitest";
import template from "../prisma/seed-data/form-templates/music-festival.json";
import { withAttendeeTypeOptions } from "@/modules/attendee-types/form-options";
import { calculateRosterTotal, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { preparePublicRegistration } from "@/modules/forms/public-domain";
import { resolveAmendmentAttendeeType } from "@/modules/registrations/amendments-repository";

vi.mock("server-only", () => ({}));

/** One Music Festival form for schools and for public or home school students, who are not asked for a type. Synthetic data. */

const raw = structuredClone(template.definition);
const sections = raw.sections as Array<{ fields: Array<Record<string, unknown>> }>;
// The template has no prices; a flat fee shown to everyone proves the base price still applies without a type.
sections.at(-1)!.fields.push({ id: "test_fee", key: "test_fee", label: "Fee", helpText: "", type: "CALCULATED", scope: "ATTENDEE", required: false, options: [], priceCents: 4000 });

const types = ["STUDENT_DORM", "STUDENT_DAY", "TEACHER_SPONSOR"].map((code, index) => ({ id: `type-${code}`, code, label: code, description: "", sortOrder: index, isActive: true }));
const definition = withAttendeeTypeOptions(registrationFormDefinitionSchema.parse(raw), types as never);
const student = { first_name: "Robin", last_name: "Sample", shirt_size: "Adult M" };
const answers = { home_school_name: "Sample Home School", contact_name: "Pat Parent", email: "family@example.test", phone: "(515) 555-0100", registrant_group: "Public or home school", mailing_address: { line1: "1 Sample Street", locality: "Sampleton", region: "IA", postalCode: "50001", country: "US" } };

describe("a type question hidden by a show-when rule", () => {
  it("is not required, and the person pays the fee's base price", () => {
    const result = preparePublicRegistration(definition, { responses: answers, attendees: [{ clientId: "a1", responses: student }], idempotencyKey: "hidden-type-idempotency-key" } as never, { timeZone: "America/Chicago", now: new Date("2027-01-15T18:00:00Z") });
    expect(result.isValid, JSON.stringify(result.issues)).toBe(true);
    expect(calculateRosterTotal(definition, answers, [student], "2027-01-15").totalCents).toBe(4000);
  });

  it("clears an earlier type when an amendment hides the question", () => {
    const current = { attendeeType: "STUDENT_DORM", attendeeTypeDefinitionId: "type-STUDENT_DORM", attendeeTypeDefinition: types[0]! };
    expect(resolveAmendmentAttendeeType(definition, { ...answers, ...student }, types, current, "GENERAL")).toEqual({ attendeeType: "ATTENDEE", attendeeTypeDefinitionId: null });
  });
});
