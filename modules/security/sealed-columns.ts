/**
 * The one list of every database column that holds a value sealed with
 * `lib/secret-box.ts` (#1516). Key rotation (`npm run key:rotate`) and the key
 * health check (`npm run key:check`) walk exactly this list, so a column that is
 * missing here would silently keep the old key after a rotation. A guard test
 * (`tests/sealed-columns-registry.test.ts`) scans the source for sealing call
 * sites and the Prisma schema for `sealed*` columns and fails when one is not
 * represented here.
 *
 * Pure data: no database access and no `server-only` import, so tests and the
 * operator scripts can load it.
 */

/** The Prisma delegate names (camelCase model names) that hold a sealed column. */
export type SealedModel =
  | "userMfaEnrollment"
  | "attendeeMfaEnrollment"
  | "attendeeAccountToken"
  | "attendeeStepUpCode"
  | "securityCheckCode"
  | "clubRosterMember"
  | "youthAccount"
  | "clubParentIntake"
  | "clubParentSubmission"
  | "backgroundCheckEntry"
  | "clubFormSubmission"
  | "calendarFeed"
  | "clubPaymentConnection"
  | "healthRecordField"
  | "healthRecordSnapshotField"
  | "platformSettings"
  | "walletProviderSetting"
  | "onlineSession";

export type SealedRowFields = Record<string, unknown>;

export type SealedColumn = {
  /** `Model.column`, what the commands print. Never a value. */
  label: string;
  /**
   * Which key seals this column (#1652): the sign-in key (`sealSecret`, `openSecret`) or the personal-data key
   * (`sealData`, `openData`). A guard test checks that the column's source files use only that key's functions.
   */
  keyring: "sign-in" | "data";
  model: SealedModel;
  /** The Prisma model name as the schema spells it (used by the schema guard test). */
  schemaModel: string;
  column: string;
  /** Required columns cannot be filtered with `not: null`. */
  nullable: boolean;
  /** Other columns of the row that the purpose is built from. */
  purposeColumns: readonly string[];
  /**
   * Columns Prisma maintains on every update (`@updatedAt`). Rotation writes the
   * row's own value back so re-sealing does not change "last modified".
   */
  preserve: readonly string[];
  /**
   * The table has an immutability trigger (sealed health copies). Rotation writes its rows inside a transaction
   * that sets `imsda.key_rotation`, the one UPDATE the trigger allows (migration 20270102100000).
   */
  keyRotationGuard?: boolean;
  /** The key purpose the row's value was sealed under, exactly as the owning module spells it. */
  purpose: (row: SealedRowFields) => string;
  /**
   * A keyed fingerprint stored next to the sealed value. Rotation recomputes it
   * from the opened value in the same update as the re-sealed value.
   */
  fingerprint?: {
    column: string;
    purpose: string;
    /** Other rows that carry a copy of the old fingerprint, moved to the new one in the same transaction. */
    copies?: { model: "calendarEntry"; column: string }[];
  };
  /** Source files (repo-relative) that seal or fingerprint a value for this column. */
  sourceFiles: readonly string[];
};

function text(row: SealedRowFields, column: string) {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`Missing column ${column}`);
  return value;
}

const STEP_UP_PURPOSES: Record<string, string> = {
  // Mirrors modules/attendee-accounts/{sign-in-code-service,two-step-recovery,step-up-service}.ts.
  SIGN_IN: "attendee-sign-in-code",
  TWO_STEP_RECOVERY: "attendee-two-step-recovery",
};

export const SEALED_COLUMNS: readonly SealedColumn[] = [
  {
    label: "UserMfaEnrollment.sealedSecret",
    keyring: "sign-in",
    model: "userMfaEnrollment",
    schemaModel: "UserMfaEnrollment",
    preserve: ["updatedAt"],
    column: "sealedSecret",
    nullable: false,
    purposeColumns: [],
    purpose: () => "mfa-totp-secret",
    sourceFiles: ["modules/access/mfa-service.ts"],
  },
  {
    label: "AttendeeMfaEnrollment.sealedSecret",
    keyring: "sign-in",
    model: "attendeeMfaEnrollment",
    schemaModel: "AttendeeMfaEnrollment",
    preserve: ["updatedAt"],
    column: "sealedSecret",
    nullable: false,
    purposeColumns: [],
    purpose: () => "attendee-mfa-totp-secret",
    sourceFiles: ["modules/attendee-accounts/mfa-service.ts"],
  },
  {
    label: "AttendeeAccountToken.sealedCode",
    keyring: "sign-in",
    model: "attendeeAccountToken",
    schemaModel: "AttendeeAccountToken",
    preserve: [],
    column: "sealedCode",
    nullable: true,
    purposeColumns: [],
    purpose: () => "attendee-email-code",
    sourceFiles: ["modules/attendee-accounts/account-service.ts"],
  },
  {
    // One column, three key purposes, told apart by the row's own `purpose`.
    label: "AttendeeStepUpCode.sealedCode",
    keyring: "sign-in",
    model: "attendeeStepUpCode",
    schemaModel: "AttendeeStepUpCode",
    preserve: [],
    column: "sealedCode",
    nullable: true,
    purposeColumns: ["purpose"],
    purpose: (row) => STEP_UP_PURPOSES[text(row, "purpose")] ?? "attendee-step-up-code",
    sourceFiles: [
      "modules/attendee-accounts/step-up-service.ts",
      "modules/attendee-accounts/sign-in-code-service.ts",
      "modules/attendee-accounts/two-step-recovery.ts",
    ],
  },
  {
    label: "SecurityCheckCode.sealedCode",
    keyring: "sign-in",
    model: "securityCheckCode",
    schemaModel: "SecurityCheckCode",
    preserve: [],
    column: "sealedCode",
    nullable: true,
    purposeColumns: [],
    purpose: () => "security-check-code",
    sourceFiles: ["modules/security/security-check-code-store.ts"],
  },
  {
    label: "ClubRosterMember.sealedBirthDate",
    keyring: "data",
    model: "clubRosterMember",
    schemaModel: "ClubRosterMember",
    preserve: ["updatedAt"],
    column: "sealedBirthDate",
    nullable: true,
    purposeColumns: [],
    purpose: () => "club-roster:birth-date",
    sourceFiles: ["modules/club-rosters/birth-dates.ts"],
  },
  {
    // A parent sign-up's link and registration key (#485): sealed so the director can see them again.
    label: "ClubParentIntake.sealedToken",
    keyring: "data",
    model: "clubParentIntake",
    schemaModel: "ClubParentIntake",
    preserve: ["updatedAt"],
    column: "sealedToken",
    nullable: true,
    purposeColumns: [],
    purpose: () => "parent-signup:link",
    sourceFiles: ["modules/parent-signups/intake.ts"],
  },
  {
    label: "ClubParentIntake.sealedKey",
    keyring: "data",
    model: "clubParentIntake",
    schemaModel: "ClubParentIntake",
    preserve: ["updatedAt"],
    column: "sealedKey",
    nullable: true,
    purposeColumns: [],
    purpose: () => "parent-signup:key",
    sourceFiles: ["modules/parent-signups/intake.ts"],
  },
  {
    // A child's birth date on a parent sign-up (#485): sealed with the roster's helper.
    label: "ClubParentSubmission.sealedBirthDate",
    keyring: "data",
    model: "clubParentSubmission",
    schemaModel: "ClubParentSubmission",
    preserve: ["updatedAt"],
    column: "sealedBirthDate",
    nullable: true,
    purposeColumns: [],
    purpose: () => "club-roster:birth-date",
    sourceFiles: ["modules/club-rosters/birth-dates.ts"],
  },
  {
    // A youth account's own copy of the roster birth date, sealed with the roster's helper.
    label: "YouthAccount.sealedBirthDate",
    keyring: "data",
    model: "youthAccount",
    schemaModel: "YouthAccount",
    preserve: ["updatedAt"],
    column: "sealedBirthDate",
    nullable: true,
    purposeColumns: [],
    purpose: () => "club-roster:birth-date",
    sourceFiles: ["modules/club-rosters/birth-dates.ts"],
  },
  {
    // The Sterling Volunteers list entries: birth dates are sealed with the same helper as roster birth dates.
    label: "BackgroundCheckEntry.sealedBirthDate",
    keyring: "data",
    model: "backgroundCheckEntry",
    schemaModel: "BackgroundCheckEntry",
    preserve: ["updatedAt"],
    column: "sealedBirthDate",
    nullable: true,
    purposeColumns: [],
    purpose: () => "club-roster:birth-date",
    sourceFiles: ["modules/club-rosters/birth-dates.ts"],
  },
  {
    label: "ClubFormSubmission.sealedSensitiveAnswers",
    keyring: "data",
    model: "clubFormSubmission",
    schemaModel: "ClubFormSubmission",
    preserve: ["updatedAt"],
    column: "sealedSensitiveAnswers",
    nullable: true,
    purposeColumns: [],
    purpose: (row) => `club-form:sensitive-answers:${text(row, "id")}`,
    sourceFiles: ["modules/club-forms/sealed-answers.ts"],
  },
  {
    label: "CalendarFeed.sealedUrl",
    keyring: "data",
    model: "calendarFeed",
    schemaModel: "CalendarFeed",
    preserve: ["updatedAt"],
    column: "sealedUrl",
    nullable: false,
    purposeColumns: [],
    purpose: () => "calendar-feed-url",
    fingerprint: {
      column: "urlFingerprint",
      purpose: "calendar-feed-url",
      copies: [{ model: "calendarEntry", column: "sourceUrlFingerprint" }],
    },
    sourceFiles: ["modules/calendar/feeds.ts"],
  },
  {
    // A club's payment provider tokens (#2093), each sealed for its own connection row.
    label: "ClubPaymentConnection.sealedAccessToken",
    keyring: "data",
    model: "clubPaymentConnection",
    schemaModel: "ClubPaymentConnection",
    preserve: ["updatedAt"],
    column: "sealedAccessToken",
    nullable: true,
    purposeColumns: [],
    purpose: (row) => `club-payment:access-token:${text(row, "id")}`,
    sourceFiles: ["modules/club-payments/token-store.ts"],
  },
  {
    label: "ClubPaymentConnection.sealedRefreshToken",
    keyring: "data",
    model: "clubPaymentConnection",
    schemaModel: "ClubPaymentConnection",
    preserve: ["updatedAt"],
    column: "sealedRefreshToken",
    nullable: true,
    purposeColumns: [],
    purpose: (row) => `club-payment:refresh-token:${text(row, "id")}`,
    sourceFiles: ["modules/club-payments/token-store.ts"],
  },
  {
    label: "HealthRecordField.sealedValue",
    keyring: "data",
    model: "healthRecordField",
    schemaModel: "HealthRecordField",
    preserve: ["updatedAt"],
    column: "sealedValue",
    nullable: false,
    purposeColumns: ["recordId", "fieldKey"],
    purpose: (row) => `health-record:${text(row, "recordId")}:${text(row, "fieldKey")}`,
    sourceFiles: ["modules/health-records/crypto.ts"],
  },
  {
    label: "HealthRecordSnapshotField.sealedValue",
    keyring: "data",
    model: "healthRecordSnapshotField",
    schemaModel: "HealthRecordSnapshotField",
    preserve: [],
    column: "sealedValue",
    nullable: false,
    purposeColumns: ["snapshotId", "fieldKey"],
    purpose: (row) => `health-snapshot:${text(row, "snapshotId")}:${text(row, "fieldKey")}`,
    keyRotationGuard: true,
    sourceFiles: ["modules/health-records/crypto.ts"],
  },
  {
    // The Discord channel webhook address for system alerts (#2048). Sealed with the sign-in key: it is a secret, not personal data.
    label: "PlatformSettings.sealedDiscordWebhook",
    keyring: "sign-in",
    model: "platformSettings",
    schemaModel: "PlatformSettings",
    preserve: ["updatedAt"],
    column: "sealedDiscordWebhook",
    nullable: true,
    purposeColumns: [],
    purpose: () => "discord-alert-webhook",
    sourceFiles: ["modules/operations/discord-alert-settings.ts"],
  },
  {
    // The OpenAI key for the AI header image generator (#1913 part 2). Sealed with the sign-in key: it is a secret, not personal data.
    label: "PlatformSettings.sealedOpenAiKey",
    keyring: "sign-in",
    model: "platformSettings",
    schemaModel: "PlatformSettings",
    preserve: ["updatedAt"],
    column: "sealedOpenAiKey",
    nullable: true,
    purposeColumns: [],
    purpose: () => "openai-image-key",
    sourceFiles: ["modules/image-generation/key-settings.ts"],
  },
  {
    // The private half of the web push key for club group alerts. Sealed with the sign-in key: it is a secret, not personal data.
    label: "PlatformSettings.sealedClubChatPushPrivateKey",
    keyring: "sign-in",
    model: "platformSettings",
    schemaModel: "PlatformSettings",
    preserve: ["updatedAt"],
    column: "sealedClubChatPushPrivateKey",
    nullable: true,
    purposeColumns: [],
    purpose: () => "club-chat-push-key",
    sourceFiles: ["modules/club-chat/push-settings.ts"],
  },
  {
    // Wallet pass signing certificate or service account (#267). A secret, not personal data, so the sign-in key.
    label: "WalletProviderSetting.sealedCredentials",
    keyring: "sign-in",
    model: "walletProviderSetting",
    schemaModel: "WalletProviderSetting",
    preserve: ["updatedAt"],
    column: "sealedCredentials",
    nullable: true,
    purposeColumns: [],
    purpose: (row) => `wallet-provider:${text(row, "id")}`,
    sourceFiles: ["modules/wallet/settings.ts"],
  },
  {
    // An online session's link (#86), sealed with the personal-data key; only the host name is stored in the clear.
    label: "OnlineSession.sealedJoinUrl",
    keyring: "data",
    model: "onlineSession",
    schemaModel: "OnlineSession",
    preserve: ["updatedAt"],
    column: "sealedJoinUrl",
    nullable: true,
    purposeColumns: [],
    purpose: () => "online-session:join-url",
    sourceFiles: ["modules/online-sessions/links.ts"],
  },
  {
    // An online session's link (#86), sealed with the personal-data key; only the host name is stored in the clear.
    label: "OnlineSession.sealedHostUrl",
    keyring: "data",
    model: "onlineSession",
    schemaModel: "OnlineSession",
    preserve: ["updatedAt"],
    column: "sealedHostUrl",
    nullable: true,
    purposeColumns: [],
    purpose: () => "online-session:host-url",
    sourceFiles: ["modules/online-sessions/links.ts"],
  },
  {
    // An online session's link (#86), sealed with the personal-data key; only the host name is stored in the clear.
    label: "OnlineSession.sealedRecordingUrl",
    keyring: "data",
    model: "onlineSession",
    schemaModel: "OnlineSession",
    preserve: ["updatedAt"],
    column: "sealedRecordingUrl",
    nullable: true,
    purposeColumns: [],
    purpose: () => "online-session:recording-url",
    sourceFiles: ["modules/online-sessions/links.ts"],
  },
];

/** Source files that seal or fingerprint through the registry's own machinery rather than owning a column. */
export const SEALING_INFRASTRUCTURE_FILES: readonly string[] = [
  "lib/secret-box.ts",
  "modules/security/key-rotation.ts",
];
