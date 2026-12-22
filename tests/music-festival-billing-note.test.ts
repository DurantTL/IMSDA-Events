import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("server-only", () => ({}));

import { ChurchInvoiceNotice, ChurchInvoiceReviewFacts } from "@/components/church-invoice-notice";
import { PublicRegistrationForm } from "@/components/public-registration-form";
import { withAttendeeTypeOptions } from "@/modules/attendee-types/form-options";
import { billedOrganization, billingNoteOf, priceForBilledOrganization } from "@/modules/club-registrations/billed-organization";
import { invoiceRecipientName } from "@/modules/club-registrations/church-invoice-terms";
import { perPersonPrice, perPersonPriceText } from "@/modules/club-registrations/per-person-price";
import { buildPaymentStatusBlock } from "@/modules/communications/message-blocks";
import { DEFAULT_MESSAGE_TEMPLATE_BODIES, withBillingNoteWording } from "@/modules/communications/templates";
import { starterEventTemplates } from "@/modules/event-templates/starters";
import { calculateRosterLineItems, getFormTemplate, registrationFormDefinitionSchema, resolveResponsibleOrganization } from "@/modules/forms/definition";
import { preparePublicRegistration } from "@/modules/forms/public-domain";
import { withDirectoryOptions } from "@/modules/organizations/directory-form-options";
import { summarizePublicPayment } from "@/modules/public-access/domain";

/** The Music Festival's two paths and the form's own billing wording. Synthetic data only. */

const NOTE = "The Education Department will send an invoice after the event. No payment is due online.";
const starter = starterEventTemplates.find((entry) => entry.starterKey === "music_festival")!;
const definition = getFormTemplate("music_festival")!.definition;
const form = withDirectoryOptions(
  withAttendeeTypeOptions(definition, starter.attendeeTypes!.map((type) => ({ ...type, id: type.code })) as never),
  { clubs: [], churches: [], schools: ["Sample Academy"] } as never,
);
const fields = definition.sections.flatMap((section) => section.fields);
const contact = { contact_name: "Pat Sample", email: "family@example.test", phone: "(515) 555-0100" };
const family = { ...contact, registrant_group: "Public or home school", home_school_name: "Sample Home School", mailing_address: { line1: "1 Sample Street", locality: "Sampleton", region: "IA", postalCode: "50001", country: "US" } };
const school = { ...contact, registrant_group: "Adventist school", responsible_organization: "Sample Academy" };
const student = { first_name: "Robin", last_name: "Sample", shirt_size: "Adult M" };

function submit(responses: Record<string, unknown>, attendee: Record<string, unknown> = student) {
  return preparePublicRegistration(form, { responses, attendees: [{ clientId: "a1", responses: attendee }], idempotencyKey: "billing-note-idempotency" } as never, { timeZone: "America/Chicago", now: new Date("2027-01-15T18:00:00Z") });
}

const noAmounts = (value: string) => expect(value).not.toMatch(/\$\s?\d|\bfree\b|complimentary|no cost/i);

describe("Music Festival paths", () => {
  it("asks who is registering first", () => {
    expect(fields[0]).toMatchObject({ key: "registrant_group", type: "RADIO", required: true, options: ["Adventist school", "Public or home school"] });
  });

  it("accepts a home school family with no attendee type, lodging request or fee", () => {
    const result = submit(family);
    expect(result.isValid, JSON.stringify(result.issues)).toBe(true);
    expect(calculateRosterLineItems(form, result.responses, [student], "2027-01-15")).toEqual([]);
    expect(submit({ ...family, home_school_name: "" }).isValid).toBe(false);
    expect(submit({ ...family, mailing_address: undefined }).isValid).toBe(false);
  });

  it("keeps the school's directory choice and attendee type, with no price", () => {
    const dorm = { ...student, participant_type: "STUDENT_DORM" };
    const result = submit(school, dorm);
    expect(result.isValid, JSON.stringify(result.issues)).toBe(true);
    expect(calculateRosterLineItems(form, school, [dorm], "2027-01-15").map((item) => item.amountCents)).toEqual([]);
    expect(submit(school).isValid).toBe(false);
  });

  it("uses the typed name of a school that is not listed, never 'Not listed'", () => {
    const answers = { ...school, responsible_organization: "Not listed", responsible_organization_other: "Sample Christian School" };
    const result = submit(answers, { ...student, participant_type: "STUDENT_DAY" });
    expect(result.isValid, JSON.stringify(result.issues)).toBe(true);
    expect(resolveResponsibleOrganization(result.responses)).toBe("Sample Christian School");
    expect(invoiceRecipientName(definition, result.responses)).toBe("Sample Christian School");
    expect(resolveResponsibleOrganization({ responsible_organization: "Not listed" })).toBeNull();
    expect(submit({ ...school, responsible_organization: "Not listed" }, { ...student, participant_type: "STUDENT_DAY" }).isValid).toBe(false);
  });

  it("takes whole, non-negative song and meal ticket counts, with no price", () => {
    const keys = ["battle_hymn_copies", "all_things_bright_copies", "inscription_of_hope_copies", "dies_irae_copies", "down_by_the_riverside_copies", "band_music_copies", "extra_breakfast_tickets", "extra_lunch_tickets", "extra_supper_tickets"];
    for (const key of keys) {
      expect(fields.find((field) => field.key === key)).toMatchObject({ type: "NUMBER", scope: "REGISTRATION", required: false });
      expect(submit({ ...family, [key]: "3" }).isValid, key).toBe(true);
      expect(submit({ ...family, [key]: "1.5" }).isValid, key).toBe(false);
      expect(submit({ ...family, [key]: "-1" }).isValid, key).toBe(false);
    }
  });
});

describe("the form's own billing wording", () => {
  const price = (amounts: number[]) => perPersonPrice({ lineItems: amounts.map((amountCents, attendeeIndex) => ({ label: "Fee", amountCents, attendeeIndex })).filter((item) => item.amountCents > 0), roster: true, attendeeCount: amounts.length });
  const billed = billedOrganization(definition, { eventName: "Music Fest 2027" });

  it("replaces the school sentence and keeps real amounts", () => {
    expect(billed).toEqual({ kind: "NOTE", note: NOTE });
    expect(priceForBilledOrganization(price([5000, 5000]), billed).notice).toBe(`$50 per person. ${NOTE}`);
    expect(priceForBilledOrganization(price([0, 0]), billed).notice).toBe(NOTE);
    noAmounts(perPersonPriceText(priceForBilledOrganization(price([0]), billed)));
  });

  it("is the invoice timing on review, with the contact as a family's recipient", () => {
    const recipient = invoiceRecipientName(definition, family);
    expect(recipient).toBe("Pat Sample");
    const markup = renderToStaticMarkup(createElement("div", null,
      createElement(ChurchInvoiceNotice, { terms: null, price: price([0]), billed }),
      createElement(ChurchInvoiceReviewFacts, { recipient, billed })));
    expect(markup).toContain(NOTE);
    expect(markup).toContain("Pat Sample");
    const visible = markup.replace(/<[^>]+>/g, " ");
    expect(visible).not.toMatch(/will be billed|church|school/i);
    noAmounts(visible);
  });

  it("shows on the public form before anything is chosen, with no amount", () => {
    const markup = renderToStaticMarkup(createElement(PublicRegistrationForm, {
      event: { name: "Music Fest 2027", slug: "synthetic-event", startsAt: "2027-04-08T15:00:00.000Z", endsAt: "2027-04-10T22:00:00.000Z", timezone: "America/Chicago", location: null, capacity: null, billingMode: "DEFERRED_ORGANIZATION_INVOICE" as const },
      form: { slug: "synthetic-registration", versionId: "v1", versionNumber: 1, definition: form },
      choiceUsage: {}, pricingDate: "2027-01-15", lifecycle: { phase: "OPEN" as const, capacityDecision: "REGISTER" as const, remainingSpots: null, waitingRegistrations: 0 }, disableDrafts: true,
    }));
    expect(markup).toContain(NOTE);
    expect(markup).not.toMatch(/will be billed|Your church|Pricing verified/);
    expect(markup).toContain("Who are you registering?");
    noAmounts(markup.replace(/<[^>]+>/g, " "));
  });

  it("words the confirmation email and the private page", () => {
    const block = buildPaymentStatusBlock({ state: "ORGANIZATION_INVOICED", totalCents: 0, paidCents: 0, balanceCents: 0, perPersonNotice: NOTE, billingNote: NOTE, billingContact: "Pat Sample" });
    expect(block).toContain("The Education Department will send an invoice after the event");
    expect(block).not.toMatch(/responsible organization|church/i);
    noAmounts(block);
    const body = withBillingNoteWording(`${DEFAULT_MESSAGE_TEMPLATE_BODIES.REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED}\n- **Price:** {{total_amount}}\n`, NOTE, false);
    expect(body).toContain(NOTE);
    expect(body).not.toContain("bills the responsible organization");
    expect(body).not.toContain("{{total_amount}}");
    const summary = summarizePublicPayment({ status: "SUBMITTED", totalCents: 0, payments: [], isDeferredOrganizationBilling: true, billingNote: NOTE });
    expect(summary).toMatchObject({ label: "No payment due online", detail: NOTE });
  });

  it("changes nothing on a form without it", () => {
    const plain = { ...definition, billingNote: undefined };
    expect(billingNoteOf(plain)).toBeNull();
    expect(billedOrganization(plain, { eventName: "Music Fest 2027" })).toEqual({ kind: "SCHOOL", eventNoun: "festival" });
    expect(invoiceRecipientName(plain as never, family)).toBeNull();
    expect(registrationFormDefinitionSchema.parse(plain).billingNote).toBeUndefined();
    expect(withBillingNoteWording("unchanged", null, false)).toBe("unchanged");
  });
});
