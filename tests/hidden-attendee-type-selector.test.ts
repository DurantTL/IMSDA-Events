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
const field = (key: string) => sections.flatMap((section) => section.fields).find((entry) => entry.key === key)!;
const schoolOnly = { fieldKey: "registrant_group", operator: "EQUALS", value: "Adventist school" };
sections[0]!.fields.unshift({ id: "mf_group", key: "registrant_group", label: "Who are you registering?", type: "RADIO", scope: "REGISTRATION", required: true, options: ["Adventist school", "Public or home school"] });
field("participant_type").conditional = schoolOnly;
field("lodging_request").conditional = schoolOnly;
field("registration_fee").priceCents = 4000;

const types = ["STUDENT_DORM", "STUDENT_DAY", "TEACHER_SPONSOR"].map((code, index) => ({ id: `type-${code}`, code, label: code, description: "", sortOrder: index, isActive: true }));
const definition = withAttendeeTypeOptions(registrationFormDefinitionSchema.parse(raw), types as never);
const student = { first_name: "Robin", last_name: "Sample", shirt_size: "Adult M" };
const answers = { responsible_organization: "Home school", contact_name: "Pat Parent", email: "family@example.test", phone: "(515) 555-0100", registrant_group: "Public or home school" };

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
