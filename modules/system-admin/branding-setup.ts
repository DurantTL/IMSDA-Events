import { validatePhone } from "@/lib/field-validation";
import { platformSettingsInputSchema } from "@/modules/system-admin/platform-settings";

/**
 * The new-conference setup step (#2026, part 4d): `npm run branding:setup`, run once on a fresh database.
 *
 * Older migrations write the Iowa-Missouri Conference's own values into the one Platform settings row of every new
 * database (the organization and sender names, the short and product names, the region line, the club help address and the
 * footer help contact). This sets every branding field from the values given and clears each one not given, so no value of
 * another conference is left behind. Each value is checked with the same rules as the Platform settings page.
 *
 * Pure checks and one database function that takes its client; the command in `scripts/setup-branding.ts` reads the flags,
 * asks for what is missing and prints the result.
 */

export type BrandingSetupKey =
  | "organizationName" | "shortName" | "productName" | "productDescriptor" | "conferenceAbbreviation" | "regionLine"
  | "youthOfficeMailingAddress" | "logoUrl" | "publicWebsiteUrl" | "clubHelpEmail" | "helpEmail" | "helpPhone"
  | "senderName" | "emailHeaderName" | "clubEmailHeaderName" | "passkeyDomain";

export type BrandingSetupField = {
  key: BrandingSetupKey;
  /** The command-line flag, without the dashes. */
  flag: string;
  label: string;
  /** What the prompt shows after the label. */
  hint: string;
  required?: boolean;
};

export const BRANDING_SETUP_FIELDS: readonly BrandingSetupField[] = [
  { key: "organizationName", flag: "organization-name", label: "Organization name", hint: "the full name, such as \"Example Conference of Churches\"", required: true },
  { key: "shortName", flag: "short-name", label: "Short name", hint: "up to 40 characters; blank uses the organization name" },
  { key: "productName", flag: "product-name", label: "Product name", hint: "what this site is called; blank uses the organization name" },
  { key: "productDescriptor", flag: "product-descriptor", label: "Product descriptor", hint: "a few words under the product name; blank leaves it out" },
  { key: "conferenceAbbreviation", flag: "conference-abbreviation", label: "Conference abbreviation", hint: "up to 12 characters, such as \"EX-CO\"; blank uses the short name" },
  { key: "regionLine", flag: "region-line", label: "Region line", hint: "where you work, such as \"North and South\"; blank leaves it out" },
  { key: "youthOfficeMailingAddress", flag: "youth-office-mailing-address", label: "Youth office mailing address", hint: "one line for paper forms; blank leaves it off" },
  { key: "logoUrl", flag: "logo-url", label: "Logo address", hint: "a web address; blank uses the standard symbol" },
  { key: "publicWebsiteUrl", flag: "website", label: "Public website", hint: "such as https://example.org" },
  { key: "clubHelpEmail", flag: "club-help-email", label: "Club help email", hint: "blank uses the general help email" },
  { key: "helpEmail", flag: "help-email", label: "General help email", hint: "for the homepage and the email footer" },
  { key: "helpPhone", flag: "help-phone", label: "General help phone", hint: "for the homepage and the email footer, such as (515) 555-0100" },
  { key: "senderName", flag: "sender-name", label: "Email sender name", hint: "blank uses the product name" },
  { key: "emailHeaderName", flag: "email-header-name", label: "Email header name", hint: "up to 40 characters; blank uses the sender name" },
  { key: "clubEmailHeaderName", flag: "club-email-header-name", label: "Club email header name", hint: "blank uses the email header name" },
  { key: "passkeyDomain", flag: "passkey-domain", label: "Passkey domain", hint: "your site's domain with no https://, such as events.example.org; blank leaves it as it is" },
];

export type BrandingSetupValues = Partial<Record<BrandingSetupKey, string>>;

/** The Platform settings columns this writes, as stored. */
export type BrandingColumns = {
  organizationName: string;
  shortName: string | null;
  productName: string | null;
  productDescriptor: string | null;
  conferenceAbbreviation: string | null;
  regionLine: string | null;
  youthOfficeMailingAddress: string | null;
  logoUrl: string | null;
  publicWebsiteUrl: string | null;
  clubHelpEmail: string | null;
  publicHelpEmail: string | null;
  emailHelpEmail: string | null;
  publicHelpPhone: string | null;
  emailHelpPhone: string | null;
  defaultSenderName: string;
  emailHeaderName: string;
  emailClubHeaderName: string;
  passkeyRpId: string | null;
};

export const BRANDING_COLUMN_KEYS = [
  "organizationName", "shortName", "productName", "productDescriptor", "conferenceAbbreviation", "regionLine",
  "youthOfficeMailingAddress", "logoUrl", "publicWebsiteUrl", "clubHelpEmail", "publicHelpEmail", "emailHelpEmail",
  "publicHelpPhone", "emailHelpPhone", "defaultSenderName", "emailHeaderName", "emailClubHeaderName", "passkeyRpId",
] as const satisfies ReadonlyArray<keyof BrandingColumns>;

export type BrandingSetupPlan =
  | { ok: true; columns: BrandingColumns; passkeyGiven: boolean }
  | { ok: false; errors: string[] };

/** The fields, in order, with their flags: for the usage text. */
export function brandingSetupUsage(): string {
  return BRANDING_SETUP_FIELDS.map((field) => `  --${field.flag.padEnd(30)} ${field.label}: ${field.hint}`).join("\n");
}

const blank = (value: string | undefined) => (value ?? "").trim() === "";

/**
 * The columns to store for the values given, or every problem with them. A value not given is cleared (null) except the
 * sender and header names, which are never blank and default as the hints say, and the passkey domain, which is left as it is
 * when not given (it is not a value an older migration writes).
 */
export function planBrandingSetup(values: BrandingSetupValues): BrandingSetupPlan {
  const errors: string[] = [];
  const given = (key: BrandingSetupKey) => (blank(values[key]) ? undefined : values[key]!.trim());
  const label = (key: BrandingSetupKey) => BRANDING_SETUP_FIELDS.find((field) => field.key === key)!.label;

  if (!given("organizationName")) return { ok: false, errors: ["The organization name is required (--organization-name)."] };

  const phone = (key: "helpPhone"): string | null => {
    const text = given(key);
    if (!text) return null;
    const check = validatePhone(text);
    if (!check.ok) {
      errors.push(`${label(key)}: enter a phone number such as (515) 555-0100.`);
      return null;
    }
    return check.value;
  };
  const helpPhone = phone("helpPhone");

  // The same schema the Platform settings page uses checks every other value, so a name or address that page would refuse is refused here.
  const senderName = given("senderName") ?? given("productName") ?? given("shortName") ?? given("organizationName") ?? "";
  const headerName = given("emailHeaderName") ?? senderName;
  const parsed = platformSettingsInputSchema.safeParse({
    organizationName: given("organizationName") ?? "",
    shortName: given("shortName") ?? "",
    productName: given("productName") ?? "",
    productDescriptor: given("productDescriptor") ?? "",
    conferenceAbbreviation: given("conferenceAbbreviation") ?? "",
    regionLine: given("regionLine") ?? "",
    youthOfficeMailingAddress: given("youthOfficeMailingAddress") ?? "",
    logoUrl: given("logoUrl") ?? "",
    publicWebsiteUrl: given("publicWebsiteUrl") ?? "",
    clubHelpEmail: given("clubHelpEmail") ?? "",
    publicHelpEmail: given("helpEmail") ?? "",
    emailHelpEmail: given("helpEmail") ?? "",
    passkeyRpId: given("passkeyDomain") ?? "",
    emailHeaderName: headerName,
    emailClubHeaderName: given("clubEmailHeaderName") ?? headerName,
    defaultTimezone: "America/Chicago",
  });
  if (!parsed.success) {
    const names: Record<string, string> = {
      organizationName: label("organizationName"), shortName: label("shortName"), productName: label("productName"),
      productDescriptor: label("productDescriptor"), conferenceAbbreviation: label("conferenceAbbreviation"), regionLine: label("regionLine"),
      youthOfficeMailingAddress: label("youthOfficeMailingAddress"), logoUrl: label("logoUrl"), publicWebsiteUrl: label("publicWebsiteUrl"),
      clubHelpEmail: label("clubHelpEmail"), publicHelpEmail: label("helpEmail"), emailHelpEmail: label("helpEmail"),
      passkeyRpId: label("passkeyDomain"), emailHeaderName: label("emailHeaderName"), emailClubHeaderName: label("clubEmailHeaderName"),
    };
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? "");
      const isEmail = /Email$/.test(field);
      const message = /^Invalid input/.test(issue.message) ? (isEmail ? "Enter a valid email address." : "Enter a valid value.") : issue.message;
      errors.push(`${names[field] ?? field}: ${message}`);
    }
  }
  if (senderName.length > 120) errors.push(`${label("senderName")}: use 120 characters or fewer.`);
  if (errors.length > 0 || !parsed.success) return { ok: false, errors: [...new Set(errors)] };

  const data = parsed.data;
  return {
    ok: true,
    passkeyGiven: Boolean(data.passkeyRpId),
    columns: {
      organizationName: data.organizationName,
      shortName: data.shortName ?? null,
      productName: data.productName ?? null,
      productDescriptor: data.productDescriptor ?? null,
      conferenceAbbreviation: data.conferenceAbbreviation ?? null,
      regionLine: data.regionLine ?? null,
      youthOfficeMailingAddress: data.youthOfficeMailingAddress ?? null,
      logoUrl: data.logoUrl ?? null,
      publicWebsiteUrl: data.publicWebsiteUrl ?? null,
      clubHelpEmail: data.clubHelpEmail ?? null,
      publicHelpEmail: data.publicHelpEmail ?? null,
      emailHelpEmail: data.emailHelpEmail ?? null,
      publicHelpPhone: helpPhone,
      emailHelpPhone: helpPhone,
      defaultSenderName: senderName,
      emailHeaderName: data.emailHeaderName ?? headerName,
      emailClubHeaderName: data.emailClubHeaderName ?? headerName,
      passkeyRpId: data.passkeyRpId ?? null,
    },
  };
}

/** The part of Prisma the setup needs, so a test can hand in a small fake. */
export type BrandingSetupClient = {
  registration: { count: () => Promise<number> };
  user: { count: () => Promise<number> };
  attendeeAccount: { count: () => Promise<number> };
  clubFormTemplate: { count: () => Promise<number> };
  seededFormTemplate: { count: () => Promise<number> };
  platformSettings: {
    findUnique: (args: { where: { id: string } }) => Promise<Partial<Record<keyof BrandingColumns, string | null>> | null>;
    upsert: (args: { where: { id: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => Promise<unknown>;
  };
  auditLog: { create: (args: { data: BrandingSetupAuditData }) => Promise<unknown> };
  /** The settings write and its audit entry go in one transaction, so neither is left without the other. */
  $transaction: <T>(callback: (tx: BrandingSetupWriter) => Promise<T>) => Promise<T>;
};

/** What the setup writes with, inside a transaction. */
export type BrandingSetupWriter = Pick<BrandingSetupClient, "platformSettings" | "auditLog">;

/** The audit entry a forced run writes: no staff account runs the script, so the actor is named in the metadata. */
export type BrandingSetupAuditData = {
  action: string;
  entityType: string;
  entityId: string;
  correlationId: string;
  summary: string;
  metadata: { actor: string; forced: true; before: Record<string, string | null>; after: Record<string, string | null> };
};

export const BRANDING_SETUP_ACTOR = "branding setup script";

export type BrandingSetupChange = { field: keyof BrandingColumns; before: string | null; after: string | null };

export type BrandingSetupResult =
  | { status: "refused"; registrations: number; users: number; accounts: number }
  | {
    status: "applied" | "dry-run";
    changes: BrandingSetupChange[];
    unchanged: Array<keyof BrandingColumns>;
    /** Built-in form templates already stored: they keep the names they were created with. */
    existingTemplates: number;
    forced: boolean;
  };

/**
 * Writes the plan to the one Platform settings row. Refuses when the database already has a registration or an account
 * (this is a first-run step), unless `force`. Nothing is written on a dry run.
 */
export async function applyBrandingSetup(
  client: BrandingSetupClient,
  plan: Extract<BrandingSetupPlan, { ok: true }>,
  options: { force?: boolean; dryRun?: boolean } = {},
): Promise<BrandingSetupResult> {
  const [registrations, users, accounts] = await Promise.all([client.registration.count(), client.user.count(), client.attendeeAccount.count()]);
  if ((registrations > 0 || users > 0 || accounts > 0) && !options.force) return { status: "refused", registrations, users, accounts };

  const row = await client.platformSettings.findUnique({ where: { id: "platform" } });
  const data: Record<string, unknown> = {};
  const changes: BrandingSetupChange[] = [];
  const unchanged: Array<keyof BrandingColumns> = [];
  for (const key of BRANDING_COLUMN_KEYS) {
    // The passkey domain is only ever set, never cleared: a passkey is tied to it.
    if (key === "passkeyRpId" && !plan.passkeyGiven) continue;
    const after = plan.columns[key];
    const before = row?.[key] ?? null;
    data[key] = after;
    if (before === after) unchanged.push(key);
    else changes.push({ field: key, before, after });
  }
  const [clubTemplates, formTemplates] = await Promise.all([client.clubFormTemplate.count(), client.seededFormTemplate.count()]);
  if (!options.dryRun) {
    await client.$transaction(async (tx) => {
      await tx.platformSettings.upsert({ where: { id: "platform" }, create: { id: "platform", ...data }, update: data });
      // A first-run setup on a new database has no one to answer to; changing a live site's settings is recorded, like the Platform settings page does.
      if (options.force && changes.length > 0) {
        await tx.auditLog.create({
          data: {
            action: "PLATFORM_SETTINGS_UPDATED",
            entityType: "PlatformSettings",
            entityId: "platform",
            correlationId: `branding-setup:${Date.now()}`,
            summary: "Updated platform settings with the branding setup script (--force).",
            metadata: {
              actor: BRANDING_SETUP_ACTOR,
              forced: true,
              before: Object.fromEntries(changes.map((change) => [change.field, change.before])),
              after: Object.fromEntries(changes.map((change) => [change.field, change.after])),
            },
          },
        });
      }
    });
  }
  return {
    status: options.dryRun ? "dry-run" : "applied",
    changes,
    unchanged,
    existingTemplates: clubTemplates + formTemplates,
    forced: Boolean(options.force),
  };
}
