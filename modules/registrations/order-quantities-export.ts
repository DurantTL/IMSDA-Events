import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { formatAddressDisplay } from "@/modules/forms/address";
import { registrationFormDefinitionSchema, resolveResponsibleOrganization, type RegistrationFormDefinition, type RegistrationFormField } from "@/modules/forms/definition";
import { resolveFieldOffer, sectionTitleLookup } from "@/modules/forms/field-flags";
import type { RegistrationRecord } from "@/modules/registrations/repository";

/**
 * The "Order quantities" export: one row per active registration with who to invoice and every registration-level
 * number it ordered, then a TOTAL row. Only NUMBER answers become quantity columns, and a sensitive one never does;
 * free-text and attendee answers are never read.
 */

export type OrderQuantityDefinition = Pick<RegistrationFormDefinition, "sections" | "payment">;

/** The registration-level number questions of one form that are safe to total. */
export function quantityFields(definition: OrderQuantityDefinition): RegistrationFormField[] {
  const allFields = definition.sections.flatMap((section) => section.fields);
  const sectionTitleOf = sectionTitleLookup(definition.sections);
  return allFields.filter((field) => field.type === "NUMBER"
    && field.scope === "REGISTRATION"
    && !resolveFieldOffer(field, { allFields, sectionTitleOf, paymentMethodFieldKey: definition.payment?.paymentMethodFieldKey }).sensitive);
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function quantity(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function orderQuantityRows(
  registrations: readonly RegistrationRecord[],
  /** The event's published forms; their questions come first and give the headings. */
  publishedDefinitions: readonly OrderQuantityDefinition[],
  options: { includeContactDetails: boolean },
): Array<Array<string | number>> {
  const active = registrations.filter((registration) => registration.status !== "CANCELLED" && registration.status !== "DRAFT");
  const columns = new Map<string, string>();
  const definitions = [
    ...publishedDefinitions,
    ...active.flatMap((registration) => registration.publicSubmission ? [registration.publicSubmission.definition as unknown as OrderQuantityDefinition] : []),
  ];
  // A question flagged sensitive in any version stays out, whatever an older version said.
  const withheld = new Set<string>();
  for (const definition of definitions) {
    if (!Array.isArray(definition.sections)) continue;
    const safe = new Set(quantityFields(definition).map((field) => field.key));
    for (const field of definition.sections.flatMap((section) => section.fields)) {
      if (field.type !== "NUMBER" || field.scope !== "REGISTRATION") continue;
      if (!safe.has(field.key)) withheld.add(field.key);
      else if (!columns.has(field.key)) columns.set(field.key, field.label);
    }
  }
  for (const key of withheld) columns.delete(key);
  const keys = [...columns.keys()];
  const contactHeadings = options.includeContactDetails ? ["Phone", "Mailing address"] : [];
  const rows: Array<Array<string | number>> = [[
    "Confirmation code",
    "Status",
    "Who they are registering",
    "School or home school",
    "Contact name",
    "Email",
    ...contactHeadings,
    "Number of people",
    ...columns.values(),
  ]];
  const totals = keys.map(() => 0);
  let people = 0;
  let waitlisted = 0;
  for (const registration of active) {
    const answers: Record<string, unknown> = registration.publicSubmission?.responses ?? {};
    const addressKey = (registration.publicSubmission?.definition as unknown as OrderQuantityDefinition | undefined)
      ?.sections?.flatMap((section) => section.fields)
      .find((field) => field.type === "ADDRESS" && field.scope === "REGISTRATION" && answers[field.key] !== undefined)?.key;
    const counted = registration.status !== "WAITLISTED";
    if (counted) people += registration.attendeeCount;
    else waitlisted += 1;
    rows.push([
      registration.confirmationCode,
      registration.status,
      text(answers.registrant_group),
      resolveResponsibleOrganization(answers) ?? text(answers.home_school_name),
      text(answers.contact_name) || formatPersonName(registration.accountHolder),
      registration.accountHolder.email,
      ...(options.includeContactDetails
        ? [registration.accountHolder.phone, addressKey ? formatAddressDisplay(answers[addressKey]) : ""]
        : []),
      registration.attendeeCount,
      ...keys.map((key, index) => {
        const value = quantity(answers[key]);
        if (value !== null && counted) totals[index] += value;
        return value ?? "";
      }),
    ]);
  }
  rows.push([
    waitlisted > 0 ? "TOTAL (waitlisted not counted)" : "TOTAL",
    "", "", "", "", "",
    ...contactHeadings.map(() => ""),
    people,
    ...totals,
  ]);
  return rows;
}

/** The questions of each of the event's published forms, newest version of each. */
export async function publishedFormDefinitions(eventId: string): Promise<OrderQuantityDefinition[]> {
  const forms = await getPrisma().registrationForm.findMany({
    where: { eventId },
    orderBy: { createdAt: "asc" },
    select: { versions: { where: { status: "PUBLISHED" }, orderBy: { versionNumber: "desc" }, take: 1, select: { definition: true } } },
  });
  return forms.flatMap((form) => {
    const parsed = registrationFormDefinitionSchema.safeParse(form.versions[0]?.definition);
    return parsed.success ? [parsed.data] : [];
  });
}
