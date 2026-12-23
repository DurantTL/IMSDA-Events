import { readFileSync } from "node:fs";
import { z } from "zod";
import { eventSiteBaseDomain } from "@/modules/events/event-site-host";

/**
 * The single description of every variable this application reads.
 *
 * Individual modules keep their own checks (`getRateLimitConfiguration`,
 * `configuredSecrets`, `registrationLinkSigningSecret`) as belt and braces —
 * they run at first use and can be exercised in isolation. This schema exists
 * so that a deployment which is missing one of those values fails at startup
 * instead of on check-in morning.
 */

const SECRET_MIN_LENGTH = 32;

const optionalTrimmed = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

/** A key version is a positive whole number. */
const keyVersion = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,5}$/, "must be a positive whole number")
  .transform(Number);

/** `<kekVersion>.<base64url ciphertext>`: the vault key version id (hex), then the wrapped data key. */
export const WRAPPED_KEY_PATTERN = /^[0-9a-fA-F]{8,64}\.[A-Za-z0-9_-]{16,2048}$/;

type DataKeyFields = {
  NODE_ENV: string;
  SECRET_ENCRYPTION_KEY?: string;
  DATA_KEY_SOURCE?: "azure-key-vault" | "dev-env";
  DATA_ENCRYPTION_KEY_VERSION: number;
  DATA_ENCRYPTION_PREVIOUS_KEY_VERSION?: number;
  DATA_ENCRYPTION_KEY?: string;
  DATA_ENCRYPTION_PREVIOUS_KEY?: string;
  AZURE_KEY_VAULT_URL?: string;
  AZURE_KEY_VAULT_KEY_NAME?: string;
  AZURE_TENANT_ID?: string;
  AZURE_CLIENT_ID?: string;
  AZURE_CLIENT_SECRET?: string;
  DATA_ENCRYPTION_KEY_WRAPPED?: string;
  DATA_ENCRYPTION_PREVIOUS_KEY_WRAPPED?: string;
};

/** Messages name the variable and the rule, never a value. */
function validateDataKeySettings(value: DataKeyFields, context: z.RefinementCtx) {
  const issue = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  const source = value.DATA_KEY_SOURCE;
  const hasPrevious = Boolean(value.DATA_ENCRYPTION_PREVIOUS_KEY || value.DATA_ENCRYPTION_PREVIOUS_KEY_WRAPPED);
  const previousVersion = value.DATA_ENCRYPTION_PREVIOUS_KEY_VERSION;

  if (!hasPrevious && previousVersion !== undefined) {
    issue("DATA_ENCRYPTION_PREVIOUS_KEY_VERSION", "is set but no previous data key is set; remove it, or set the previous data key");
  }
  if (hasPrevious) {
    if (previousVersion === undefined) {
      issue("DATA_ENCRYPTION_PREVIOUS_KEY_VERSION", "is required when a previous data key is set");
    } else if (previousVersion >= value.DATA_ENCRYPTION_KEY_VERSION) {
      issue("DATA_ENCRYPTION_PREVIOUS_KEY_VERSION", "must be lower than DATA_ENCRYPTION_KEY_VERSION");
    }
  }

  if (source === "dev-env") {
    if (value.NODE_ENV === "production") {
      issue("DATA_KEY_SOURCE", "\"dev-env\" is for local development and CI only; use \"azure-key-vault\" in production");
    }
    if ((value.DATA_ENCRYPTION_KEY ?? "").length < SECRET_MIN_LENGTH) {
      issue("DATA_ENCRYPTION_KEY", `is required with DATA_KEY_SOURCE=dev-env and must contain at least ${SECRET_MIN_LENGTH} characters`);
    } else if (value.DATA_ENCRYPTION_KEY === value.SECRET_ENCRYPTION_KEY) {
      issue("DATA_ENCRYPTION_KEY", "must not be the same as the sign-in encryption key");
    }
    if (value.DATA_ENCRYPTION_PREVIOUS_KEY) {
      if (value.DATA_ENCRYPTION_PREVIOUS_KEY.length < SECRET_MIN_LENGTH) {
        issue("DATA_ENCRYPTION_PREVIOUS_KEY", `must contain at least ${SECRET_MIN_LENGTH} characters`);
      } else if (value.DATA_ENCRYPTION_PREVIOUS_KEY === value.DATA_ENCRYPTION_KEY) {
        issue("DATA_ENCRYPTION_PREVIOUS_KEY", "must not be the same key as the current data key");
      } else if (value.DATA_ENCRYPTION_PREVIOUS_KEY === value.SECRET_ENCRYPTION_KEY) {
        issue("DATA_ENCRYPTION_PREVIOUS_KEY", "must not be the same as the sign-in encryption key");
      }
    }
  }

  if (source === "azure-key-vault") {
    const required: [keyof DataKeyFields, string][] = [
      ["AZURE_KEY_VAULT_URL", "AZURE_KEY_VAULT_URL"],
      ["AZURE_KEY_VAULT_KEY_NAME", "AZURE_KEY_VAULT_KEY_NAME"],
      ["AZURE_TENANT_ID", "AZURE_TENANT_ID"],
      ["AZURE_CLIENT_ID", "AZURE_CLIENT_ID"],
      ["AZURE_CLIENT_SECRET", "AZURE_CLIENT_SECRET"],
      ["DATA_ENCRYPTION_KEY_WRAPPED", "DATA_ENCRYPTION_KEY_WRAPPED"],
    ];
    for (const [key, name] of required) {
      if (!value[key]) {
        issue(name, name === "AZURE_CLIENT_SECRET"
          ? "is required with DATA_KEY_SOURCE=azure-key-vault (or set AZURE_CLIENT_SECRET_FILE)"
          : "is required with DATA_KEY_SOURCE=azure-key-vault");
      }
    }
    if (value.AZURE_KEY_VAULT_URL && !isVaultUrl(value.AZURE_KEY_VAULT_URL)) {
      issue("AZURE_KEY_VAULT_URL", "must be an https address on vault.azure.net, such as https://<name>.vault.azure.net");
    }
    if (value.AZURE_KEY_VAULT_KEY_NAME && !/^[0-9A-Za-z-]{1,127}$/.test(value.AZURE_KEY_VAULT_KEY_NAME)) {
      issue("AZURE_KEY_VAULT_KEY_NAME", "must be a vault key name (letters, digits and dashes)");
    }
    if (value.AZURE_TENANT_ID && !/^[0-9A-Za-z.-]{1,255}$/.test(value.AZURE_TENANT_ID)) {
      issue("AZURE_TENANT_ID", "must be a tenant id or domain name");
    }
    for (const name of ["DATA_ENCRYPTION_KEY_WRAPPED", "DATA_ENCRYPTION_PREVIOUS_KEY_WRAPPED"] as const) {
      const wrapped = value[name];
      if (wrapped && !WRAPPED_KEY_PATTERN.test(wrapped)) {
        issue(name, "must look like <key version>.<wrapped key>, as printed by npm run data-key:wrap");
      }
    }
  }
}

/** `https://<name>.vault.azure.net`, nothing else: no credentials, port, path or query. */
export function isVaultUrl(raw: string) {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".vault.azure.net") &&
      url.hostname.length > ".vault.azure.net".length &&
      !url.username && !url.password && !url.port &&
      (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash
    );
  } catch {
    return false;
  }
}

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().url().startsWith("postgresql://"),
    APP_BASE_URL: z.string().url().default("http://localhost:3000"),
    APP_RELEASE_SHA: optionalTrimmed,
    // Event websites on their own addresses (#2330): off while unset.
    EVENT_SITE_BASE_DOMAIN: optionalTrimmed.refine(
      (value) => !value || eventSiteBaseDomain({ EVENT_SITE_BASE_DOMAIN: value }) !== null,
      "must be a domain name with a dot, such as example.org",
    ),

    // Where uploaded event files are written. A deployment points this at a
    // mounted volume so uploads outlive the container that received them.
    ASSET_STORAGE_DIR: optionalTrimmed,

    // Derives retry-stable private registration links without storing raw tokens.
    MANAGE_LINK_DERIVATION_SECRET: optionalTrimmed,
    MANAGE_LINK_DERIVATION_SECRET_PREVIOUS: optionalTrimmed,

    // Signs stateless attendee QR passes.
    ATTENDEE_PASS_SIGNING_SECRET: optionalTrimmed,
    ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS: optionalTrimmed,

    // Keyed one-way request identifiers for durable abuse protection.
    RATE_LIMIT_HASH_SECRET: optionalTrimmed,
    RATE_LIMIT_TRUSTED_PROXY_HOPS: z
      .string()
      .trim()
      .regex(/^\d+$/, "must be a whole number from 0 through 10")
      .transform(Number)
      .refine((value) => value <= 10, "must be a whole number from 0 through 10")
      .default(0),
    RATE_LIMIT_CLIENT_IP_HEADER: z
      .enum(["x-forwarded-for", "x-real-ip", "cf-connecting-ip"])
      .default("x-forwarded-for"),

    EMBED_ALLOWED_ORIGINS: optionalTrimmed,

    // Cloudflare Turnstile "Security check" on public forms and sign-in (#1399). Read at request time, never
    // NEXT_PUBLIC_. The check is enforced only when BOTH keys are set; otherwise it is skipped (and in production the
    // System report warns). ALLOWED_HOSTNAMES is a comma list; blank means the host of APP_BASE_URL. See docs/TURNSTILE.md.
    TURNSTILE_SITE_KEY: optionalTrimmed,
    TURNSTILE_SECRET_KEY: optionalTrimmed,
    TURNSTILE_ALLOWED_HOSTNAMES: optionalTrimmed,

    // External email delivery. Blank keeps event messaging on local capture —
    // but it is required in production, because account recovery email has no
    // other path and an operator cannot hand-deliver a link to every colleague.
    RESEND_API_KEY: optionalTrimmed,
    RESEND_API_URL: z.string().url().default("https://api.resend.com"),
    RESEND_WEBHOOK_SECRET: optionalTrimmed,

    // Which provider sends external email (#861). Unset keeps Resend. `ses` sends through Amazon SES over SMTP
    // with IAM SMTP credentials; the Resend variables above are then unused.
    EMAIL_PROVIDER: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
      z.enum(["resend", "ses"]).default("resend"),
    ),
    SES_REGION: z.string().trim().regex(/^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/, "must be an AWS region such as us-east-2").optional(),
    SES_SMTP_USERNAME: optionalTrimmed,
    SES_SMTP_PASSWORD: optionalTrimmed,
    // Test-only overrides and tuning; the defaults are email-smtp.<region>.amazonaws.com, 587 and 10 a second.
    SES_SMTP_HOST: optionalTrimmed,
    SES_SMTP_PORT: z.string().trim().regex(/^\d{1,5}$/, "must be a port number").optional(),
    SES_CONFIGURATION_SET: optionalTrimmed,
    SES_MAX_SEND_RATE: z.string().trim().regex(/^\d+(\.\d+)?$/, "must be a number of messages per second").optional(),
    // Bounce, complaint and delivery reports from SES through SNS (#863). Both are required for the endpoint to accept
    // anything: the one SNS topic it trusts, and the AWS account that owns it and sends the mail.
    SES_SNS_TOPIC_ARN: z.string().trim().regex(/^arn:aws:sns:[a-z]{2}(?:-[a-z]+)+-\d{1,2}:\d{12}:[A-Za-z0-9_-]{1,256}$/, "must be an SNS topic ARN such as arn:aws:sns:us-east-2:123456789012:example-ses-events").optional(),
    // "2" refuses SNS SignatureVersion 1 (SHA1). Blank accepts both; set the topic's SignatureVersion to 2 first.
    SES_SNS_SIGNATURE_VERSION: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.enum(["1", "2"]).optional()),
    SES_AWS_ACCOUNT_ID: z.string().trim().regex(/^\d{12}$/, "must be a 12-digit AWS account id").optional(),

    // Sender identity for account email. Event messages take theirs from
    // EventMessageSettings; activation and password reset belong to no event. A blank name is chosen when the email is
    // sent (`getAccountEmailSender`): the central sender name from Platform settings, then the product name, then "Events".
    // No organization is named here.
    ACCOUNT_EMAIL_SENDER_NAME: optionalTrimmed.pipe(z.string().max(100).optional()),
    ACCOUNT_EMAIL_SENDER_ADDRESS: optionalTrimmed,
    ACCOUNT_EMAIL_REPLY_TO: optionalTrimmed,

    // Google sign-in for attendee accounts. Blank hides the button entirely
    // rather than offering one that cannot work — a registrant who clicks a
    // dead sign-in button has no way to know the deployment is at fault.
    // Never used for staff: that path carries the MFA gate.
    GOOGLE_OAUTH_CLIENT_ID: optionalTrimmed,
    GOOGLE_OAUTH_CLIENT_SECRET: optionalTrimmed,

    // Square stays in Sandbox unless production is separately unlocked.
    SQUARE_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
    SQUARE_APPLICATION_ID: optionalTrimmed,
    SQUARE_ACCESS_TOKEN: optionalTrimmed,
    SQUARE_LOCATION_ID: optionalTrimmed,
    SQUARE_API_URL: optionalTrimmed,
    SQUARE_API_VERSION: optionalTrimmed,
    SQUARE_WEBHOOK_SIGNATURE_KEY: optionalTrimmed,
    SQUARE_WEBHOOK_SECRET: optionalTrimmed,
    SQUARE_WEBHOOK_NOTIFICATION_URL: optionalTrimmed,
    SQUARE_ENABLE_PRODUCTION: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    // Authorises the scheduled outbox sweep. Required in production so the
    // sweep endpoint is never reachable without a credential.
    OUTBOX_SWEEP_TOKEN: optionalTrimmed,

    // Lets the host's deploy and cleanup jobs report one heartbeat per run to the System report (#1382). Optional: unset
    // means the endpoint is always 401 and the report reads "Not reporting yet".
    HOST_JOB_HEARTBEAT_TOKEN: optionalTrimmed,

    // Lets an uptime monitor read the detailed /api/health (release, backups, outbox, sweep) without holding the sweep
    // token (#1400). Optional, at least 32 characters; unset or short means only the sweep token or a system
    // administrator sees the detail.
    HEALTH_MONITOR_TOKEN: optionalTrimmed,

    // Read-only look at the production backups xCloud writes to Cloudflare R2 (#1412). All optional: with none set the
    // System report says backups are managed outside the app. The key must be an R2 token with Object Read only; the
    // app only ever lists objects. Patterns are comma-separated case-insensitive file-name globs (`*` only).
    BACKUP_R2_READ_ACCOUNT_ID: optionalTrimmed,
    BACKUP_R2_READ_ACCESS_KEY_ID: optionalTrimmed,
    BACKUP_R2_READ_SECRET_ACCESS_KEY: optionalTrimmed,
    BACKUP_R2_READ_BUCKET: optionalTrimmed,
    BACKUP_R2_READ_PREFIX: optionalTrimmed,
    BACKUP_R2_READ_DATABASE_PATTERNS: optionalTrimmed,
    BACKUP_R2_READ_FILES_PATTERNS: optionalTrimmed,

    // The private "Automatic Cache Purge" webhook from the host panel (#1429). A SECRET: only the server-side adapter in
    // integrations/cloudflare reads it; it is never logged, shown or sent to the browser. Optional: unset, the System
    // report's "Clear Cloudflare cache" row says "Not set up".
    CLOUDFLARE_PURGE_WEBHOOK_URL: optionalTrimmed,

    // Message files (#845). The quota is the most one event may keep, in whole megabytes. The grace period is how old an
    // unreferenced upload must be before the sweep may remove it (never less than 24 hours: the reader clamps it). The
    // sweep only reports what it would remove unless MESSAGE_FILE_SWEEP_DELETE is exactly "true".
    MESSAGE_FILE_EVENT_QUOTA_MB: z
      .string()
      .trim()
      .regex(/^[1-9]\d{0,5}$/, "must be a positive whole number of megabytes")
      .transform(Number)
      .optional(),
    MESSAGE_FILE_SWEEP_GRACE_HOURS: z
      .string()
      .trim()
      .regex(/^\d{1,5}$/, "must be a whole number of hours")
      .transform(Number)
      .optional(),
    MESSAGE_FILE_SWEEP_DELETE: optionalTrimmed,

    // Encrypts the values that must be recoverable rather than hashed — today,
    // TOTP secrets. Required in production, where MFA is enforced for admins.
    // Set directly for development. Production loads it from a protected file
    // instead: SECRET_ENCRYPTION_KEY_FILE names a file (for example a read-only
    // mounted secret) whose trimmed contents are the key. Setting both is an
    // error. `resolveEncryptionKey` does the loading before this schema runs.
    SECRET_ENCRYPTION_KEY: optionalTrimmed,
    SECRET_ENCRYPTION_KEY_FILE: optionalTrimmed,
    // Key versioning and rotation (#1516). Every sealed value records the key
    // version that sealed it. New writes always use the current key and
    // version; while a rotation is under way the old key is loaded read-only as
    // SECRET_ENCRYPTION_PREVIOUS_KEY (or the file named by
    // SECRET_ENCRYPTION_PREVIOUS_KEY_FILE) with its own version, and is used
    // only to open values still sealed with it. See docs/DEPLOY-DOCKER.md.
    SECRET_ENCRYPTION_KEY_VERSION: keyVersion.default(1),
    SECRET_ENCRYPTION_PREVIOUS_KEY: optionalTrimmed,
    SECRET_ENCRYPTION_PREVIOUS_KEY_FILE: optionalTrimmed,
    SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION: keyVersion.optional(),

    // The personal-data key (#1652, docs/decisions/0017-sign-in-key-and-data-key.md). Unset: not separate yet, and
    // personal data keeps using the sign-in key above. "azure-key-vault": production; the server holds only a
    // wrapped copy of the key and asks the vault to unwrap it (docs/DATA-KEY-AZURE-KEY-VAULT.md). "dev-env": the
    // key is a plain value in the environment, for local development and CI only; refused in production.
    DATA_KEY_SOURCE: z.enum(["azure-key-vault", "dev-env"]).optional(),
    DATA_ENCRYPTION_KEY_VERSION: keyVersion.default(1),
    DATA_ENCRYPTION_PREVIOUS_KEY_VERSION: keyVersion.optional(),
    DATA_ENCRYPTION_KEY: optionalTrimmed,
    DATA_ENCRYPTION_PREVIOUS_KEY: optionalTrimmed,
    AZURE_KEY_VAULT_URL: optionalTrimmed,
    AZURE_KEY_VAULT_KEY_NAME: optionalTrimmed,
    AZURE_TENANT_ID: optionalTrimmed,
    AZURE_CLIENT_ID: optionalTrimmed,
    // Like the sign-in key, the client secret can come from a protected file (AZURE_CLIENT_SECRET_FILE).
    AZURE_CLIENT_SECRET: optionalTrimmed,
    AZURE_CLIENT_SECRET_FILE: optionalTrimmed,
    DATA_ENCRYPTION_KEY_WRAPPED: optionalTrimmed,
    DATA_ENCRYPTION_PREVIOUS_KEY_WRAPPED: optionalTrimmed,

    // Pathfinder Health Record (#611). Off unless exactly "true": with it off
    // there are no health routes, no Health tab, and nothing is stored. Do not
    // turn it on in production before ADR 0005 Addendum B is Accepted and the
    // encryption key backup has been test-restored.
    HEALTH_RECORDS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    // Church map locations (#724). Off unless exactly "true": with it off the
    // staff "Find map locations" step does nothing and sends nothing. When on,
    // staff clicking the button sends church street addresses to the U.S.
    // Census Bureau geocoder (geocoding.geo.census.gov), so production needs
    // outbound HTTPS to that host. GEOCODING_PROVIDER "fake" is a built-in
    // offline stand-in for local screenshots and must not be set in production.
    GEOCODING_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    GEOCODING_PROVIDER: z.enum(["census", "fake"]).default("census"),

    // Direct eAdventist sync (#246). Off unless exactly "true". The sign-in is
    // an eAdventist account with web service access; the mask is the
    // conference's OrgCode and limits what is asked for.
    EADVENTIST_SYNC_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    EADVENTIST_EMAIL: z.string().optional(),
    EADVENTIST_PASSWORD: z.string().optional(),
    EADVENTIST_MASK: z.string().optional(),

    // Where alerts go. Any endpoint that accepts a JSON POST — a Slack or
    // Teams incoming webhook, or a small relay. Blank means alerts are only
    // written to the log, where nothing is watching them.
    ALERT_WEBHOOK_URL: optionalTrimmed,
    // How long the same condition stays quiet after paging once.
    ALERT_REPEAT_MINUTES: z
      .string()
      .trim()
      .regex(/^\d+$/, "must be a whole number of minutes")
      .transform(Number)
      .refine((value) => value >= 1 && value <= 1440, "must be between 1 and 1440 minutes")
      .default(60),

    // Checks a chosen password against a public breach corpus, sending only a
    // five-character hash prefix. Unset means on in production, off elsewhere.
    PASSWORD_BREACH_CHECK: z.enum(["enabled", "disabled"]).optional(),
    PASSWORD_BREACH_CHECK_URL: z
      .string()
      .url()
      .default("https://api.pwnedpasswords.com/range/"),
  })
  .superRefine((value, context) => {
    const isProduction = value.NODE_ENV === "production";

    const requiredInProduction = [
      "MANAGE_LINK_DERIVATION_SECRET",
      "ATTENDEE_PASS_SIGNING_SECRET",
      "RATE_LIMIT_HASH_SECRET",
      "OUTBOX_SWEEP_TOKEN",
      "SECRET_ENCRYPTION_KEY",
    ] as const;

    for (const key of requiredInProduction) {
      const secret = value[key];
      if (isProduction && (secret ?? "").length < SECRET_MIN_LENGTH) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: `must contain at least ${SECRET_MIN_LENGTH} characters in production`,
        });
      }
    }

    // Key rotation (#1516). Messages name the variable and the rule, never a key.
    if (!value.SECRET_ENCRYPTION_PREVIOUS_KEY && value.SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION"],
        message: "is set but no previous encryption key is set; remove it, or set SECRET_ENCRYPTION_PREVIOUS_KEY (or _FILE)",
      });
    }
    if (value.SECRET_ENCRYPTION_PREVIOUS_KEY) {
      const previousVersion = value.SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION;
      if (previousVersion === undefined) {
        context.addIssue({
          code: "custom",
          path: ["SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION"],
          message: "is required when a previous encryption key is set",
        });
      } else if (previousVersion >= value.SECRET_ENCRYPTION_KEY_VERSION) {
        context.addIssue({
          code: "custom",
          path: ["SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION"],
          message: "must be lower than SECRET_ENCRYPTION_KEY_VERSION",
        });
      }
      if (value.SECRET_ENCRYPTION_PREVIOUS_KEY === value.SECRET_ENCRYPTION_KEY) {
        context.addIssue({
          code: "custom",
          path: ["SECRET_ENCRYPTION_PREVIOUS_KEY"],
          message: "must not be the same key as the current encryption key",
        });
      }
      if (isProduction && value.SECRET_ENCRYPTION_PREVIOUS_KEY.length < SECRET_MIN_LENGTH) {
        context.addIssue({
          code: "custom",
          path: ["SECRET_ENCRYPTION_PREVIOUS_KEY"],
          message: `must contain at least ${SECRET_MIN_LENGTH} characters in production`,
        });
      }
    }

    validateDataKeySettings(value, context);

    // The offline stand-in returns invented points; it must never run in production.
    if (isProduction && value.GEOCODING_PROVIDER === "fake") {
      context.addIssue({
        code: "custom",
        path: ["GEOCODING_PROVIDER"],
        message: "must not be \"fake\" in production",
      });
    }

    const rotationKeys = [
      "MANAGE_LINK_DERIVATION_SECRET_PREVIOUS",
      "ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS",
    ] as const;

    for (const key of rotationKeys) {
      const secret = value[key];
      if (secret && secret.length < SECRET_MIN_LENGTH) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: `must contain at least ${SECRET_MIN_LENGTH} characters when configured`,
        });
      }
    }

    // Account recovery is the one email path with no manual alternative: an
    // invited colleague who never receives a link cannot obtain a credential at
    // all. Production therefore has to have somewhere to send from.
    const emailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    for (const key of ["ACCOUNT_EMAIL_SENDER_ADDRESS", "ACCOUNT_EMAIL_REPLY_TO"] as const) {
      const address = value[key];
      if (address && !emailAddress.test(address)) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "must be an email address",
        });
      }
    }
    if (isProduction && !value.ACCOUNT_EMAIL_SENDER_ADDRESS) {
      context.addIssue({
        code: "custom",
        path: ["ACCOUNT_EMAIL_SENDER_ADDRESS"],
        message:
          "is required in production so activation and password reset email can be sent",
      });
    }
    if (isProduction && value.EMAIL_PROVIDER === "resend" && !value.RESEND_API_KEY) {
      context.addIssue({
        code: "custom",
        path: ["RESEND_API_KEY"],
        message: "is required in production so account recovery email can be delivered",
      });
    }
    if (value.SES_SNS_TOPIC_ARN) {
      // The topic must belong to the account named beside it, so a typo in one cannot quietly trust another account's topic.
      if (!value.SES_AWS_ACCOUNT_ID) {
        context.addIssue({ code: "custom", path: ["SES_AWS_ACCOUNT_ID"], message: "is required when SES_SNS_TOPIC_ARN is set" });
      } else if (value.SES_SNS_TOPIC_ARN.split(":")[4] !== value.SES_AWS_ACCOUNT_ID) {
        context.addIssue({ code: "custom", path: ["SES_AWS_ACCOUNT_ID"], message: "must be the account id inside SES_SNS_TOPIC_ARN" });
      }
    }
    if (value.EMAIL_PROVIDER === "ses") {
      for (const key of ["SES_REGION", "SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"] as const) {
        if (isProduction && !value[key]) {
          context.addIssue({
            code: "custom",
            path: [key],
            message: "is required in production when EMAIL_PROVIDER=ses so account recovery email can be delivered",
          });
        }
      }
    }

    // Half a client is worse than none: the button would appear and every
    // attempt would fail at the token exchange, after the registrant had
    // already handed Google their password.
    const googleHalves = [
      value.GOOGLE_OAUTH_CLIENT_ID,
      value.GOOGLE_OAUTH_CLIENT_SECRET,
    ];
    if (googleHalves.some(Boolean) && !googleHalves.every(Boolean)) {
      context.addIssue({
        code: "custom",
        path: ["GOOGLE_OAUTH_CLIENT_SECRET"],
        message:
          "GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be set together",
      });
    }

    if (
      value.RATE_LIMIT_TRUSTED_PROXY_HOPS > 1
      && value.RATE_LIMIT_CLIENT_IP_HEADER !== "x-forwarded-for"
    ) {
      context.addIssue({
        code: "custom",
        path: ["RATE_LIMIT_CLIENT_IP_HEADER"],
        message: "only x-forwarded-for can represent more than one trusted proxy hop",
      });
    }

    if (value.ALERT_WEBHOOK_URL) {
      try {
        new URL(value.ALERT_WEBHOOK_URL);
      } catch {
        context.addIssue({
          code: "custom",
          path: ["ALERT_WEBHOOK_URL"],
          message: "must be a valid URL",
        });
      }
    }

    if (value.SQUARE_API_URL) {
      try {
        new URL(value.SQUARE_API_URL);
      } catch {
        context.addIssue({
          code: "custom",
          path: ["SQUARE_API_URL"],
          message: "must be a valid URL",
        });
      }
    }

    if (value.SQUARE_ENVIRONMENT === "production" && !value.SQUARE_ENABLE_PRODUCTION) {
      context.addIssue({
        code: "custom",
        path: ["SQUARE_ENABLE_PRODUCTION"],
        message:
          "must be true before SQUARE_ENVIRONMENT may be production; Square production is a separate, explicit unlock",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/**
 * A configuration fault, not a request fault. Route handlers must let this
 * surface as a 500 — degrading it into a client-facing 4xx tells operators to
 * look in the wrong place.
 */
export class ServerEnvironmentError extends Error {
  constructor(
    message: string,
    public readonly issues: readonly string[],
  ) {
    super(message);
    this.name = "ServerEnvironmentError";
  }
}

export function isServerEnvironmentError(error: unknown): error is ServerEnvironmentError {
  return error instanceof ServerEnvironmentError;
}

export type ServerEnvValidation =
  | { ok: true; env: ServerEnv }
  | { ok: false; issues: string[] };

/**
 * The variables actually read out of the process environment.
 *
 * This list and the schema above have to agree. A variable declared in the
 * schema but missing here is silently dropped before parsing — it validates,
 * defaults, and is never populated, which looks exactly like a deployment that
 * forgot to set it. `server-env-contract.test.ts` fails when they drift.
 */
export const SERVER_ENV_KEYS = [
    "NODE_ENV",
    "DATABASE_URL",
    "APP_BASE_URL",
    "APP_RELEASE_SHA",
    "EVENT_SITE_BASE_DOMAIN",
    "ASSET_STORAGE_DIR",
    "MANAGE_LINK_DERIVATION_SECRET",
    "MANAGE_LINK_DERIVATION_SECRET_PREVIOUS",
    "ATTENDEE_PASS_SIGNING_SECRET",
    "ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS",
    "RATE_LIMIT_HASH_SECRET",
    "RATE_LIMIT_TRUSTED_PROXY_HOPS",
    "RATE_LIMIT_CLIENT_IP_HEADER",
    "EMBED_ALLOWED_ORIGINS",
    "TURNSTILE_SITE_KEY",
    "TURNSTILE_SECRET_KEY",
    "TURNSTILE_ALLOWED_HOSTNAMES",
    "RESEND_API_KEY",
    "RESEND_API_URL",
    "RESEND_WEBHOOK_SECRET",
    "EMAIL_PROVIDER",
    "SES_REGION",
    "SES_SMTP_USERNAME",
    "SES_SMTP_PASSWORD",
    "SES_SMTP_HOST",
    "SES_SMTP_PORT",
    "SES_CONFIGURATION_SET",
    "SES_MAX_SEND_RATE",
    "SES_SNS_TOPIC_ARN",
    "SES_AWS_ACCOUNT_ID",
    "SES_SNS_SIGNATURE_VERSION",
    "ACCOUNT_EMAIL_SENDER_NAME",
    "ACCOUNT_EMAIL_SENDER_ADDRESS",
    "ACCOUNT_EMAIL_REPLY_TO",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "SQUARE_ENVIRONMENT",
    "SQUARE_APPLICATION_ID",
    "SQUARE_ACCESS_TOKEN",
    "SQUARE_LOCATION_ID",
    "SQUARE_API_URL",
    "SQUARE_API_VERSION",
    "SQUARE_WEBHOOK_SIGNATURE_KEY",
    "SQUARE_WEBHOOK_SECRET",
    "SQUARE_WEBHOOK_NOTIFICATION_URL",
    "SQUARE_ENABLE_PRODUCTION",
    "OUTBOX_SWEEP_TOKEN",
    "HOST_JOB_HEARTBEAT_TOKEN",
    "HEALTH_MONITOR_TOKEN",
    "BACKUP_R2_READ_ACCOUNT_ID",
    "BACKUP_R2_READ_ACCESS_KEY_ID",
    "BACKUP_R2_READ_SECRET_ACCESS_KEY",
    "BACKUP_R2_READ_BUCKET",
    "BACKUP_R2_READ_PREFIX",
    "BACKUP_R2_READ_DATABASE_PATTERNS",
    "BACKUP_R2_READ_FILES_PATTERNS",
    "CLOUDFLARE_PURGE_WEBHOOK_URL",
    "MESSAGE_FILE_EVENT_QUOTA_MB",
    "MESSAGE_FILE_SWEEP_GRACE_HOURS",
    "MESSAGE_FILE_SWEEP_DELETE",
    "SECRET_ENCRYPTION_KEY",
    "SECRET_ENCRYPTION_KEY_FILE",
    "SECRET_ENCRYPTION_KEY_VERSION",
    "SECRET_ENCRYPTION_PREVIOUS_KEY",
    "SECRET_ENCRYPTION_PREVIOUS_KEY_FILE",
    "SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION",
    "DATA_KEY_SOURCE",
    "DATA_ENCRYPTION_KEY_VERSION",
    "DATA_ENCRYPTION_PREVIOUS_KEY_VERSION",
    "DATA_ENCRYPTION_KEY",
    "DATA_ENCRYPTION_PREVIOUS_KEY",
    "AZURE_KEY_VAULT_URL",
    "AZURE_KEY_VAULT_KEY_NAME",
    "AZURE_TENANT_ID",
    "AZURE_CLIENT_ID",
    "AZURE_CLIENT_SECRET",
    "AZURE_CLIENT_SECRET_FILE",
    "DATA_ENCRYPTION_KEY_WRAPPED",
    "DATA_ENCRYPTION_PREVIOUS_KEY_WRAPPED",
    "HEALTH_RECORDS_ENABLED",
    "GEOCODING_ENABLED",
    "GEOCODING_PROVIDER",
    "EADVENTIST_SYNC_ENABLED",
    "EADVENTIST_EMAIL",
    "EADVENTIST_PASSWORD",
    "EADVENTIST_MASK",
    "ALERT_WEBHOOK_URL",
    "ALERT_REPEAT_MINUTES",
    "PASSWORD_BREACH_CHECK",
    "PASSWORD_BREACH_CHECK_URL",
] as const;

export type EncryptionKeyResolution =
  | { ok: true; key: string | undefined; source: "file" | "env" | "none" }
  | { ok: false; issue: string };

function resolveKeyFrom(
  source: Record<string, string | undefined>,
  plainName: string,
  fileName: string,
): EncryptionKeyResolution {
  const filePath = source[fileName]?.trim();
  const plain = source[plainName]?.trim();

  if (!filePath) {
    return plain ? { ok: true, key: plain, source: "env" } : { ok: true, key: undefined, source: "none" };
  }
  if (plain) {
    return {
      ok: false,
      issue: `${fileName}: ${plainName} and ${fileName} are both set; set only one (remove ${plainName} from the environment)`,
    };
  }

  let contents: string;
  try {
    contents = readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason =
      code === "ENOENT" ? "the file does not exist"
      : code === "EACCES" || code === "EPERM" ? "the file is not readable by this process (check its owner and mode)"
      : `the file could not be read (${code ?? "unknown error"})`;
    return { ok: false, issue: `${fileName}: ${filePath}: ${reason}` };
  }

  const key = contents.trim();
  if (!key) {
    return { ok: false, issue: `${fileName}: ${filePath}: the file is empty` };
  }
  return { ok: true, key, source: "file" };
}

/**
 * Finds the encryption key: from the file named by SECRET_ENCRYPTION_KEY_FILE,
 * or from SECRET_ENCRYPTION_KEY itself. The file keeps the key out of the env
 * file and out of `docker inspect`. Messages name the variable and the path,
 * never the key or any part of the file's contents.
 */
export function resolveEncryptionKey(
  source: Record<string, string | undefined> = process.env,
): EncryptionKeyResolution {
  return resolveKeyFrom(source, "SECRET_ENCRYPTION_KEY", "SECRET_ENCRYPTION_KEY_FILE");
}

/**
 * The previous key, loaded read-only during a rotation (#1516), from
 * SECRET_ENCRYPTION_PREVIOUS_KEY or the file named by
 * SECRET_ENCRYPTION_PREVIOUS_KEY_FILE. Same rules and message style as the
 * current key.
 */
export function resolvePreviousEncryptionKey(
  source: Record<string, string | undefined> = process.env,
): EncryptionKeyResolution {
  return resolveKeyFrom(source, "SECRET_ENCRYPTION_PREVIOUS_KEY", "SECRET_ENCRYPTION_PREVIOUS_KEY_FILE");
}

/**
 * The vault client secret: from AZURE_CLIENT_SECRET or the file named by
 * AZURE_CLIENT_SECRET_FILE, with the same rules and message style as the
 * sign-in key.
 */
export function resolveAzureClientSecret(
  source: Record<string, string | undefined> = process.env,
): EncryptionKeyResolution {
  return resolveKeyFrom(source, "AZURE_CLIENT_SECRET", "AZURE_CLIENT_SECRET_FILE");
}

/**
 * Numbers, booleans and the source only: never key text. `version` is the
 * version new values are sealed with (null when SECRET_ENCRYPTION_KEY_VERSION
 * is not a valid number); `previousVersion` is null when no previous key is set.
 */
export type EncryptionKeyStatus = {
  configured: boolean;
  source: "file" | "env" | null;
  version: number | null;
  previousKeyLoaded: boolean;
  previousVersion: number | null;
};

let cachedKeyStatus: EncryptionKeyStatus | undefined;

/**
 * Non-secret summary for health and readiness: whether a key is configured and
 * how it was loaded. With no argument it describes the process environment as
 * resolved at startup (computed once, so a health poll never re-reads the key
 * file); pass a source to inspect another environment without caching.
 */
export function getEncryptionKeyStatus(source?: Record<string, string | undefined>): EncryptionKeyStatus {
  if (source) return describeEncryptionKey(source);
  cachedKeyStatus ??= describeEncryptionKey(process.env);
  return cachedKeyStatus;
}

function parseKeyVersion(raw: string | undefined, fallback: number | null): number | null {
  const text = raw?.trim();
  if (!text) return fallback;
  const parsed = keyVersion.safeParse(text);
  return parsed.success ? parsed.data : null;
}

function describeEncryptionKey(source: Record<string, string | undefined>): EncryptionKeyStatus {
  const resolved = resolveEncryptionKey(source);
  const previous = resolvePreviousEncryptionKey(source);
  const versions = {
    version: parseKeyVersion(source.SECRET_ENCRYPTION_KEY_VERSION, 1),
    previousKeyLoaded: Boolean(previous.ok && previous.key),
    previousVersion: parseKeyVersion(source.SECRET_ENCRYPTION_PREVIOUS_KEY_VERSION, null),
  };
  if (resolved.ok && resolved.key && resolved.source !== "none") {
    return { configured: true, source: resolved.source, ...versions };
  }
  // A configured-but-unusable file is still a file deployment; say so.
  const fileConfigured = Boolean(source.SECRET_ENCRYPTION_KEY_FILE?.trim());
  return { configured: false, source: fileConfigured ? "file" : null, ...versions };
}

function readSource(
  source: Record<string, string | undefined>,
  encryptionKey: string | undefined,
  previousEncryptionKey: string | undefined,
  azureClientSecret: string | undefined,
) {
  return Object.fromEntries(
    SERVER_ENV_KEYS
      .map((key) => [
        key,
        key === "SECRET_ENCRYPTION_KEY"
          ? encryptionKey
          : key === "SECRET_ENCRYPTION_PREVIOUS_KEY"
            ? previousEncryptionKey
            : key === "AZURE_CLIENT_SECRET"
              ? azureClientSecret
              : source[key]?.trim() ? source[key] : undefined,
      ])
      .filter(([, value]) => value !== undefined),
  );
}

/**
 * Validates without throwing. Issue text names the variable and the rule it
 * broke, never the value — these strings reach container logs.
 */
export function validateServerEnv(
  source: Record<string, string | undefined> = process.env,
): ServerEnvValidation {
  const encryption = resolveEncryptionKey(source);
  const previous = resolvePreviousEncryptionKey(source);
  const clientSecret = resolveAzureClientSecret(source);
  const result = serverEnvSchema.safeParse(
    readSource(
      source,
      encryption.ok ? encryption.key : undefined,
      previous.ok ? previous.key : undefined,
      clientSecret.ok ? clientSecret.key : undefined,
    ),
  );
  if (result.success && encryption.ok && previous.ok && clientSecret.ok) return { ok: true, env: result.data };

  const issues = result.success
    ? []
    : result.error.issues
        .filter((issue) => encryption.ok || issue.path[0] !== "SECRET_ENCRYPTION_KEY")
        .filter((issue) => previous.ok || issue.path[0] !== "SECRET_ENCRYPTION_PREVIOUS_KEY")
        .filter((issue) => clientSecret.ok || issue.path[0] !== "AZURE_CLIENT_SECRET")
        .map((issue) => {
          const variable = issue.path.join(".") || "environment";
          return `${variable}: ${issue.message}`;
        });
  if (!encryption.ok) issues.push(encryption.issue);
  if (!previous.ok) issues.push(previous.issue);
  if (!clientSecret.ok) issues.push(clientSecret.issue);
  return { ok: false, issues };
}

let cachedEnv: ServerEnv | undefined;

export function getServerEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;

  const result = validateServerEnv();
  if (!result.ok) {
    throw new ServerEnvironmentError(
      `Invalid server environment: ${result.issues.join("; ")}`,
      result.issues,
    );
  }

  cachedEnv = result.env;
  return result.env;
}

/** Test seam. Never called by application code. */
export function resetServerEnvCache() {
  cachedEnv = undefined;
  cachedKeyStatus = undefined;
}

/**
 * Startup contract. Called from `instrumentation.ts` before the server accepts
 * a request: in production a bad variable stops the deploy, everywhere else it
 * is a loud warning so local work is not blocked by an unset Square key.
 */
export function assertServerEnvAtStartup(
  source: Record<string, string | undefined> = process.env,
): ServerEnvValidation {
  const result = validateServerEnv(source);
  // Record how the key was loaded at startup, for /api/health.
  if (source === process.env) getEncryptionKeyStatus();
  // Development only: production already refuses to start without the key.
  // Never print the key itself.
  if (source.NODE_ENV !== "production" && !describeEncryptionKey(source).configured) {
    console.warn(
      "[env] SECRET_ENCRYPTION_KEY is not set. Staff sign-in will fail at two-factor enrolment. Set it in .env (any 32+ characters locally).",
    );
  }
  if (result.ok) return result;

  const report = result.issues.map((issue) => `  - ${issue}`).join("\n");
  if (source.NODE_ENV === "production") {
    throw new ServerEnvironmentError(
      `Refusing to start: the environment is not valid for production.\n${report}`,
      result.issues,
    );
  }
  console.warn(
    `[env] The environment is incomplete. Production would refuse to start.\n${report}`,
  );
  return result;
}
