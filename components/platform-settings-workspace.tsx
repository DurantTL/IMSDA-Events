"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { TabList, TabPanel } from "@/components/tab-list";
import { platformTabs, type PlatformTab } from "@/components/platform-settings-tabs";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { useConfirm } from "@/components/use-confirm";
import { Building2, CalendarPlus, FileText, Mail, Megaphone, Save, Wrench } from "lucide-react";
import { PhoneInput } from "@/components/phone-input";
import { inlinePhoneProblem } from "@/lib/field-validation";
import { EmailHeaderPreview } from "@/components/email-header-preview";
import { checkEmailHeaderName, checkEmailHelpEmail } from "@/modules/communications/email-layout-domain";
import {
  displayPlatformSettingValue,
  normalizePlatformSettingValue,
  platformSettingsChanges,
  platformSettingsEffects,
  platformSettingsFieldInfo,
  platformSettingsFields,
  type PlatformSettingsDraft,
  type PlatformSettingsField,
} from "@/components/platform-settings-impact";
import { DiscordAlertsPanel } from "@/components/discord-alerts-panel";
import { AiImageSettingsPanel } from "@/components/ai-image-settings-panel";
import { WalletSettingsPanel } from "@/components/wallet-settings-panel";
import type { WalletSettingsView } from "@/modules/wallet/settings";
import type { AiImageSettingsView } from "@/modules/image-generation/key-settings";
import type { DiscordAlertSettingsView } from "@/modules/operations/discord-alert-settings";
import { YouthAccountsSwitch, type YouthAccountsSwitchState } from "@/components/youth-accounts-switch";
import { ClubChatSwitch, type ClubChatSwitchState } from "@/components/club-chat-switch";
import { SpanishPagesSwitch, type SpanishPagesSwitchState } from "@/components/spanish-pages-switch";
import { SplitPaymentsSwitch, type SplitPaymentsSwitchState } from "@/components/split-payments-switch";
import { UnionCopySwitch, type UnionCopySwitchState } from "@/components/union-copy-switch";
import { LeaderDirectorySwitch, type LeaderDirectorySwitchState } from "@/components/leader-directory-switch";
import { ClubMemberPhotosSwitch, type ClubMemberPhotosSwitchState } from "@/components/club-member-photos-switch";
import { consentTextIsPlaceholder } from "@/modules/profile-photos/member-photo-domain";
import { EnvironmentStatusPanel } from "@/components/environment-status-panel";
import { classifySettingsSaveFailure, settingsSaveState } from "@/components/settings-save-state";
import { HomepageMinistriesEditor } from "@/components/homepage-ministries-editor";
import type { HomepageMinistry } from "@/modules/system-admin/homepage-ministries-domain";
import type { EnvironmentStatus } from "@/modules/system-admin/environment-status";
import type { PlatformSettingsRecord } from "@/modules/system-admin/platform-settings";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

/** Who owns each group on this page, shown as a chip on the group's heading. */
const settingOwnership = [
  { id: "platform-identity-heading", name: "Organization", owner: "Central value" },
  { id: "platform-defaults-heading", name: "New event defaults", owner: "A template copy" },
  { id: "platform-homepage-heading", name: "Homepage help contact", owner: "Central value" },
  { id: "platform-email-layout-heading", name: "Email header and footer", owner: "Central value" },
  { id: "platform-invoices-heading", name: "Invoice PDF header", owner: "Central value" },
  { id: "platform-alerts-heading", name: "Alert addresses", owner: "Owned by Email" },
  { id: "platform-advanced-heading", name: "Technical settings", owner: "Central value" },
] as const;

function OwnerChip({ id }: { id: (typeof settingOwnership)[number]["id"] }) {
  const owner = settingOwnership.find((group) => group.id === id)!.owner;
  return <span className="status-chip neutral" data-owner-chip="">{owner}</span>;
}

/**
 * The four tabs (design change 5). Every section stays mounted and is only hidden, so nothing typed is lost when you move
 * between tabs, and the one form and its one save cover all of them.
 */
const headingTab: Record<string, PlatformTab> = {
  "leader-directory-switch-heading": "organization",
  "platform-identity-heading": "organization",
  "platform-homepage-heading": "organization",
  "homepage-ministries-heading": "organization",
  "platform-defaults-heading": "events",
  "platform-email-layout-heading": "emails",
  "platform-invoices-heading": "emails",
  "platform-alerts-heading": "alerts",
  "platform-advanced-heading": "alerts",
};
const fieldTab: Partial<Record<PlatformSettingsField, PlatformTab>> = {
  defaultTimezone: "events",
  defaultAttendeeEditPolicy: "events",
  emailHeaderName: "emails",
  emailClubHeaderName: "emails",
  emailHelpEmail: "emails",
  emailHelpPhone: "emails",
  invoiceHeaderDepartment: "emails",
  invoiceHeaderOrganization: "emails",
  invoiceHeaderAddress: "emails",
  invoiceHeaderPhone: "emails",
  passkeyRpId: "alerts",
};
const tabOfField = (key: PlatformSettingsField): PlatformTab => fieldTab[key] ?? "organization";

type Draft = PlatformSettingsDraft;

function draftFrom(settings: PlatformSettingsRecord): Draft {
  return {
    organizationName: settings.organizationName,
    logoUrl: settings.logoUrl ?? "",
    shortName: settings.shortName ?? "",
    productName: settings.productName ?? "",
    productDescriptor: settings.productDescriptor ?? "",
    regionLine: settings.regionLine ?? "",
    youthOfficeMailingAddress: settings.youthOfficeMailingAddress ?? "",
    conferenceAbbreviation: settings.conferenceAbbreviation ?? "",
    clubHelpEmail: settings.clubHelpEmail ?? "",
    publicWebsiteUrl: settings.publicWebsiteUrl ?? "",
    defaultTimezone: settings.defaultTimezone,
    defaultAttendeeEditPolicy: settings.defaultAttendeeEditPolicy,
    passkeyRpId: settings.passkeyRpId ?? "",
    invoiceHeaderDepartment: settings.invoiceHeaderDepartment ?? "",
    invoiceHeaderOrganization: settings.invoiceHeaderOrganization ?? "",
    invoiceHeaderAddress: settings.invoiceHeaderAddress ?? "",
    invoiceHeaderPhone: settings.invoiceHeaderPhone ?? "",
    publicHelpPhone: settings.publicHelpPhone ?? "",
    publicHelpEmail: settings.publicHelpEmail ?? "",
    emailHeaderName: settings.emailHeaderName,
    emailClubHeaderName: settings.emailClubHeaderName,
    emailHelpEmail: settings.emailHelpEmail ?? "",
    emailHelpPhone: settings.emailHelpPhone ?? "",
  };
}

type Outcome =
  | { kind: "saved"; fields: string[]; effects: string[] }
  | { kind: "failed"; message: string }
  | { kind: "conflict"; message: string; fields: PlatformSettingsField[] };

// Server error codes that belong to one field rather than the whole form.
const serverCodeFields: Record<string, PlatformSettingsField> = {
  INVALID_SETTING: "invoiceHeaderPhone",
  PASSKEY_ONLY_STAFF_WOULD_BE_LOCKED_OUT: "passkeyRpId",
};

const fieldId = (key: PlatformSettingsField) => `platform-setting-${key}`;
const errorId = (key: PlatformSettingsField) => `platform-setting-${key}-error`;

export function PlatformSettingsWorkspace({
  initialSettings,
  initialLeaderDirectory,
  initialYouthAccounts,
  initialSpanishPages,
  initialSplitPayments,
  initialUnionCopy,
  initialClubChat,
  initialClubMemberPhotos,
  initialDiscordAlerts,
  initialAiImages,
  initialWallet,
  initialMinistries,
  environmentStatus = null,
  initialTab = "organization",
}: {
  initialSettings: PlatformSettingsRecord;
  initialLeaderDirectory: LeaderDirectorySwitchState;
  initialYouthAccounts: YouthAccountsSwitchState;
  initialSpanishPages?: SpanishPagesSwitchState;
  initialSplitPayments?: SplitPaymentsSwitchState;
  initialUnionCopy?: UnionCopySwitchState;
  initialClubChat?: ClubChatSwitchState;
  initialClubMemberPhotos: ClubMemberPhotosSwitchState;
  initialDiscordAlerts: DiscordAlertSettingsView;
  initialAiImages?: AiImageSettingsView;
  initialWallet?: WalletSettingsView;
  initialMinistries: { ministries: HomepageMinistry[]; updatedAt: string | null; updatedByName: string | null };
  /** Computed on the server for a system administrator: configured / not configured / unknown, never a value. */
  environmentStatus?: EnvironmentStatus | null;
  /** From `?tab=` in the address, so a link lands on the right tab. */
  initialTab?: PlatformTab;
}) {
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const [settings, setSettings] = useState(initialSettings);
  const [draft, setDraft] = useState(() => draftFrom(initialSettings));
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<PlatformSettingsField, string>>>({});
  // The Advanced group is closed on load. It opens by itself when the passkey domain inside it is edited, collides or fails,
  // so a problem is never hidden in a closed disclosure.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [tab, setTab] = useState<PlatformTab>(initialTab);
  function selectTab(next: PlatformTab) {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "organization") url.searchParams.delete("tab"); else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }
  // An old link to one section (#platform-alerts-heading and so on) opens the tab that holds it.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const target = headingTab[id];
    if (!target) return;
    // The address bar is only known in the browser, so the tab follows it after the first paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTab(target);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
  }, []);

  // The invoice phone gets the shared check inline (#1193); the saved phone is the one already stored, which is flagged but never blocks.
  const [phoneTouched, setPhoneTouched] = useState(false);
  const phoneProblem = inlinePhoneProblem("Phone", draft.invoiceHeaderPhone, settings.invoiceHeaderPhone, phoneTouched);
  const [helpPhoneTouched, setHelpPhoneTouched] = useState(false);
  const helpPhoneProblem = inlinePhoneProblem("Phone", draft.publicHelpPhone, settings.publicHelpPhone, helpPhoneTouched);
  // The email footer phone (#1443), judged like the other phones; the stored one is flagged but never blocks.
  const [emailPhoneTouched, setEmailPhoneTouched] = useState(false);
  const emailPhoneProblem = inlinePhoneProblem("Phone", draft.emailHelpPhone, settings.emailHelpPhone, emailPhoneTouched);
  const [emailLayoutTouched, setEmailLayoutTouched] = useState(false);
  const nameCheck = checkEmailHeaderName(draft.emailHeaderName);
  const clubNameCheck = checkEmailHeaderName(draft.emailClubHeaderName);
  const emailCheck = checkEmailHelpEmail(draft.emailHelpEmail);
  const nameProblem = emailLayoutTouched && !nameCheck.ok ? nameCheck.message : undefined;
  const clubNameProblem = emailLayoutTouched && !clubNameCheck.ok ? clubNameCheck.message : undefined;
  const emailProblem = emailLayoutTouched && !emailCheck.ok ? emailCheck.message : undefined;
  const emailLayoutBlocking = !nameCheck.ok || !clubNameCheck.ok || !emailCheck.ok;
  const changes = platformSettingsChanges(draftFrom(settings), draft);
  const dirty = changes.length > 0;
  const changedTabs = platformTabs.map((item) => item.key).filter((key) => changes.some((change) => tabOfField(change.field) === key));
  const otherTabLabels = platformTabs.filter((item) => item.key !== tab && changedTabs.includes(item.key)).map((item) => item.label);
  const shownOutcome = outcome?.kind === "conflict" && !dirty ? null : outcome;
  useUnsavedChangesGuard(dirty, "These platform settings have not been saved. Leave and discard the changes?");

  function edit(key: keyof Draft, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    if (key === "passkeyRpId") setAdvancedOpen(true);
    // A stale "Saved" must not outlive the next edit; a failure or conflict stays until the next save or Cancel.
    setOutcome((current) => (current?.kind === "saved" || current?.kind === "conflict" ? null : current));
    setFieldErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function field(key: keyof Draft) {
    return {
      id: fieldId(key),
      value: draft[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit(key, event.target.value),
    };
  }

  function invalidProps(key: PlatformSettingsField, extraMessage?: string) {
    const message = fieldErrors[key] ?? extraMessage;
    return { "aria-invalid": message ? true : undefined, "aria-describedby": message ? errorId(key) : undefined };
  }

  function fieldError(key: PlatformSettingsField, extraMessage?: string) {
    const message = fieldErrors[key] ?? extraMessage;
    return message ? <small className="field-error" id={errorId(key)} role="alert">{message}</small> : null;
  }

  // Focus waits for the fieldset to be enabled again, which is after the request settles.
  const [focusRequest, setFocusRequest] = useState<{ keys: PlatformSettingsField[] } | null>(null);
  const handledFocus = useRef<unknown>(null);
  useEffect(() => {
    if (saving || !focusRequest || handledFocus.current === focusRequest) return;
    handledFocus.current = focusRequest;
    const first = platformSettingsFields.find((key) => focusRequest.keys.includes(key));
    if (first) document.getElementById(fieldId(first))?.focus();
  }, [saving, focusRequest]);
  const focusFirstInvalid = (keys: PlatformSettingsField[]) => {
    if (keys.includes("passkeyRpId")) setAdvancedOpen(true);
    // The first problem may sit on a tab that is not showing, so show it first.
    const first = platformSettingsFields.find((key) => keys.includes(key));
    if (first) setTab(tabOfField(first));
    setFocusRequest({ keys });
  };

  function cancelChanges() {
    setDraft(draftFrom(settings));
    setOutcome(null);
    setFieldErrors({});
    setPhoneTouched(false);
    setHelpPhoneTouched(false);
    setEmailPhoneTouched(false);
    setEmailLayoutTouched(false);
  }

  async function save(submitEvent: React.FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setPhoneTouched(true);
    setHelpPhoneTouched(true);
    setEmailPhoneTouched(true);
    setEmailLayoutTouched(true);
    if (phoneProblem.blocking || helpPhoneProblem.blocking || emailPhoneProblem.blocking || emailLayoutBlocking) {
      setOutcome({ kind: "failed", message: "Check the highlighted answers and try again." });
      focusFirstInvalid([
        ...(phoneProblem.blocking ? ["invoiceHeaderPhone" as const] : []),
        ...(helpPhoneProblem.blocking ? ["publicHelpPhone" as const] : []),
        ...(!nameCheck.ok ? ["emailHeaderName" as const] : []),
        ...(!clubNameCheck.ok ? ["emailClubHeaderName" as const] : []),
        ...(!emailCheck.ok ? ["emailHelpEmail" as const] : []),
        ...(emailPhoneProblem.blocking ? ["emailHelpPhone" as const] : []),
      ]);
      return;
    }
    if (settings.passkeyRpId
      && normalizePlatformSettingValue("passkeyRpId", draft.passkeyRpId) !== normalizePlatformSettingValue("passkeyRpId", settings.passkeyRpId)) {
      const confirmed = await askConfirm({
        title: "Change the passkey domain",
        confirmLabel: "Change passkey domain",
        body: (
          <p>
            Changing the passkey domain makes every existing passkey stop working. Anyone who signs in with a passkey will need to add
            a new one. The server refuses the change if it would lock out staff who have only a passkey.
          </p>
        ),
      });
      if (!confirmed) return;
    }
    // Computed before the request, so the success message names what was actually saved.
    const saved = changes;
    // Every saved value, so the server can tell which fields this person edited and writes only those.
    const savedValues = draftFrom(settings);
    const baseline = Object.fromEntries(platformSettingsFields.map((key) => [key, normalizePlatformSettingValue(key, savedValues[key])]));
    const edited = new Set<string>(changes.map((change) => change.field));
    setSaving(true);
    setOutcome(null);
    setFieldErrors({});
    try {
      let response: Response;
      try {
        response = await fetch("/api/admin/platform-settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...draft, baseline }),
        });
      } catch {
        setOutcome({ kind: "failed", message: "Could not reach the server. Your changes are still here; try again." });
        return;
      }
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.settings) {
        setSettings(result.settings);
        setDraft(draftFrom(result.settings));
        setOutcome({ kind: "saved", fields: saved.map((change) => change.label), effects: platformSettingsEffects(saved) });
        return;
      }
      if (response.status === 409 && result.error === "PLATFORM_SETTINGS_CONFLICT") {
        // Rebase: untouched fields follow the latest saved values, this person's edits stay, so saving again is a deliberate
        // overwrite of only the fields that collided.
        if (result.settings) {
          const latest = draftFrom(result.settings);
          setSettings(result.settings);
          setDraft((current) => Object.fromEntries(
            platformSettingsFields.map((key) => [key, edited.has(key) ? current[key] : latest[key]]),
          ) as Draft);
        }
        if (Array.isArray(result.fields) && result.fields.includes("passkeyRpId")) setAdvancedOpen(true);
        const conflicting = platformSettingsFields.find((key) => Array.isArray(result.fields) && result.fields.includes(key));
        if (conflicting) setTab(tabOfField(conflicting));
        setOutcome({
          kind: "conflict",
          message: result.message ?? "Someone else saved platform settings since you opened this page.",
          fields: (result.fields ?? []).filter((key: string): key is PlatformSettingsField => key in platformSettingsFieldInfo),
        });
        return;
      }
      // Access revoked mid-edit: say so plainly. Nothing was saved and the draft is untouched.
      const failure = classifySettingsSaveFailure({
        scope: "platform",
        status: response.status,
        code: result.error,
        message: result.message,
        fallback: "The platform settings could not be saved.",
      });
      if (failure.kind === "permission") {
        setOutcome({ kind: "failed", message: failure.message });
        return;
      }
      const invalid: Partial<Record<PlatformSettingsField, string>> = {};
      if (response.status === 400 && Array.isArray(result.issues)) {
        for (const issue of result.issues as { path?: unknown[]; message?: string }[]) {
          const key = issue.path?.[0];
          if (typeof key === "string" && key in platformSettingsFieldInfo && !invalid[key as PlatformSettingsField]) {
            invalid[key as PlatformSettingsField] = issue.message ?? "Check this answer.";
          }
        }
      }
      const codeField = result.error === "INVALID_SETTING" && typeof result.message === "string" && result.message.startsWith("Email help phone")
        ? "emailHelpPhone"
        : result.error === "INVALID_SETTING" && typeof result.message === "string" && result.message.startsWith("Help phone")
          ? "publicHelpPhone"
          : serverCodeFields[result.error as string];
      if (codeField && !invalid[codeField]) invalid[codeField] = result.message ?? "Check this answer.";
      setFieldErrors(invalid);
      setOutcome({ kind: "failed", message: result.message ?? "The platform settings could not be saved." });
      focusFirstInvalid(Object.keys(invalid) as PlatformSettingsField[]);
    } finally {
      setSaving(false);
    }
  }

  const statusLabel = settingsSaveState({ saving, dirty, outcome: shownOutcome?.kind ?? null }).label;

  return (
    <div className="page-stack platform-settings-workspace">
      <p className="settings-scope-note">
        These settings are platform-wide, not tied to whichever event is open. Values that belong to one event are on{" "}
        <Link className="text-button" href="/more/event-settings">Event settings</Link>. Your own sign-in is on{" "}
        <Link className="text-button" href="/profile">My profile and security</Link>.
      </p>
      <p className="settings-scope-note">
        <strong>Central value</strong> means one setting for the whole platform, used everywhere on the site. <strong>A template copy</strong> means
        a starting value that is copied into each new event, which can then change its own. <strong>Owned by Email</strong> means the
        value is edited on the Email page, not here.
      </p>

      {confirmDialog}

      <TabList
        label="Platform settings"
        className="communications-tabs"
        selectedClassName="active"
        selectedKey={tab}
        onSelect={(key) => selectTab(key as PlatformTab)}
        tabs={platformTabs.map(({ key, label }) => ({
          key,
          id: `platform-tab-${key}`,
          panelId: `platform-panel-${key}`,
          label: <>{label}{changedTabs.includes(key) && key !== tab && <span className="unsaved-dot"><span className="sr-only"> (unsaved changes)</span></span>}</>,
        }))}
      />

      <div><LeaderDirectorySwitch initial={initialLeaderDirectory} /><YouthAccountsSwitch initial={initialYouthAccounts} />{initialSpanishPages && <SpanishPagesSwitch initial={initialSpanishPages} />}{initialSplitPayments && <SplitPaymentsSwitch initial={initialSplitPayments} />}{initialClubChat && <ClubChatSwitch initial={initialClubChat} />}{initialUnionCopy && <UnionCopySwitch initial={initialUnionCopy} />}</div>

      <div><ClubMemberPhotosSwitch initial={initialClubMemberPhotos} consentIsPlaceholder={consentTextIsPlaceholder()} /></div>

      <div><DiscordAlertsPanel initial={initialDiscordAlerts} /></div>

      {initialAiImages && <AiImageSettingsPanel initial={initialAiImages} />}

      {initialWallet && <div hidden={tab !== "alerts"}><WalletSettingsPanel initial={initialWallet} /></div>}

      <form className="form-stack" onSubmit={save}>
        <fieldset className="form-stack settings-fields" disabled={saving}>
        <TabPanel id={`platform-panel-organization`} tabId="platform-tab-organization" hidden={tab !== "organization"}>
        <section className="panel" aria-labelledby="platform-identity-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><Building2 aria-hidden="true" size={14} /> Organization</p>
              <h2 id="platform-identity-heading">Who this platform belongs to</h2><OwnerChip id="platform-identity-heading" />
            </div>
          </div>
          <p className="settings-ownership"><strong>Central value.</strong> Used everywhere the organization name and logo appear.</p>
          <label>
            Organization name
            <input required minLength={2} maxLength={120} {...field("organizationName")} {...invalidProps("organizationName")} />
            <small>The full name, such as &ldquo;Example Conference of Churches&rdquo;. Shown in the page header, emails and invoices that do not have their own name.</small>
            {fieldError("organizationName")}
          </label>
          <label>
            Short name
            <input maxLength={40} autoComplete="off" {...field("shortName")} {...invalidProps("shortName")} />
            <small>The short form people use in conversation, such as &ldquo;Example Conference&rdquo;. Up to 40 characters. Blank uses the organization name.</small>
            {fieldError("shortName")}
          </label>
          <label>
            Product name
            <input maxLength={60} autoComplete="off" {...field("productName")} {...invalidProps("productName")} />
            <small>What this site is called in page titles, the header and the saved app. Up to 60 characters. Blank uses the organization name.</small>
            {fieldError("productName")}
          </label>
          <label>
            Product descriptor
            <input maxLength={80} autoComplete="off" {...field("productDescriptor")} {...invalidProps("productDescriptor")} />
            <small>A few words under the product name, such as &ldquo;Events &amp; Club Ministry&rdquo;. Up to 80 characters. Blank leaves the line out.</small>
            {fieldError("productDescriptor")}
          </label>
          <label>
            Region line
            <input maxLength={80} autoComplete="off" {...field("regionLine")} {...invalidProps("regionLine")} />
            <small>Where the organization works, such as &ldquo;Iowa and Missouri&rdquo;. Up to 80 characters. Blank leaves the line out.</small>
            {fieldError("regionLine")}
          </label>
          <label>
            Youth office mailing address
            <input maxLength={160} autoComplete="off" {...field("youthOfficeMailingAddress")} {...invalidProps("youthOfficeMailingAddress")} />
            <small>Printed on paper forms such as the team form. Leave blank to leave it off.</small>
            {fieldError("youthOfficeMailingAddress")}
          </label>
          <label>
            Conference abbreviation
            <input maxLength={12} autoComplete="off" {...field("conferenceAbbreviation")} {...invalidProps("conferenceAbbreviation")} />
            <small>The short form your printed forms use in their wording, such as &ldquo;EX-CO&rdquo;. Up to 12 characters. Blank uses the short name without a trailing &ldquo;Conference&rdquo; (or its capitals when that is long).</small>
            {fieldError("conferenceAbbreviation")}
          </label>
          <label>
            Logo URL
            <input type="url" placeholder="https://example.org/logo.png" {...field("logoUrl")} {...invalidProps("logoUrl")} />
            <small>A link to an image already hosted somewhere you control. Leave blank to use the standard symbol.</small>
            {fieldError("logoUrl")}
          </label>
          <label>
            Public website
            <input type="url" placeholder="https://example.org" {...field("publicWebsiteUrl")} {...invalidProps("publicWebsiteUrl")} />
            <small>The organization&apos;s main website, linked from public pages.</small>
            {fieldError("publicWebsiteUrl")}
          </label>
          <label>
            Club help email
            <input autoComplete="off" maxLength={200} type="email" {...field("clubHelpEmail")} {...invalidProps("clubHelpEmail")} />
            <small>The address club directors and members write to for help. Shown as typed, saved in lower case. Blank uses the homepage help email, then the email footer help email.</small>
            {fieldError("clubHelpEmail")}
          </label>
        </section>

        <section className="panel" aria-labelledby="platform-homepage-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><Megaphone aria-hidden="true" size={14} /> Public homepage</p>
              <h2 id="platform-homepage-heading">Homepage help contact</h2><OwnerChip id="platform-homepage-heading" />
            </div>
          </div>
          <p className="settings-ownership"><strong>Central value.</strong> Shown on the public front page right away.</p>
          <p className="field-help platform-note">
            Shown at the bottom of the front page as &ldquo;Need help? Call &hellip; or email &hellip;&rdquo;. Leave a field blank to leave that part out; with both
            blank no help line shows. This is separate from the alert addresses, which are internal.
          </p>
          <label>Help phone
            <PhoneInput {...invalidProps("publicHelpPhone")} autoComplete="off" id={fieldId("publicHelpPhone")} label="Help phone" onBlur={() => setHelpPhoneTouched(true)} onValueChange={(value) => edit("publicHelpPhone", value)} showNow={helpPhoneTouched} stored={settings.publicHelpPhone} value={draft.publicHelpPhone} />
            <small>A phone number the public can call, like (515) 555-0100.</small>
            {fieldError("publicHelpPhone")}
          </label>
          <label>Help email
            <input autoComplete="off" maxLength={200} type="email" {...field("publicHelpEmail")} {...invalidProps("publicHelpEmail")} />
            <small>An address the public can write to. Shown as typed, saved in lower case.</small>
            {fieldError("publicHelpEmail")}
          </label>
        </section>

        </TabPanel>
        <TabPanel id={`platform-panel-events`} tabId="platform-tab-events" hidden={tab !== "events"}>
        <section className="panel" aria-labelledby="platform-defaults-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><CalendarPlus aria-hidden="true" size={14} /> New event defaults</p>
              <h2 id="platform-defaults-heading">What a new event starts from</h2><OwnerChip id="platform-defaults-heading" />
            </div>
          </div>
          <p className="settings-ownership">
            <strong>A template copy.</strong> These seed newly created events. Existing events keep their own values, and an
            event&apos;s own setting overrides the default.
          </p>
          <p className="field-help">
            These fill in when an event is created. Changing them here never rewrites an event that already exists.
          </p>
          <label>
            Default timezone
            <input required maxLength={60} {...field("defaultTimezone")} {...invalidProps("defaultTimezone")} />
            <small>For example America/Chicago. Each event can still choose its own timezone.</small>
            {fieldError("defaultTimezone")}
          </label>
          <label>
            Default attendee edit verification
            <select
              id={fieldId("defaultAttendeeEditPolicy")}
              value={draft.defaultAttendeeEditPolicy}
              onChange={(event) => edit("defaultAttendeeEditPolicy", event.target.value)}
              {...invalidProps("defaultAttendeeEditPolicy")}
            >
              <option value="VERIFY_EVERY_EDIT">Verify every edit</option>
              <option value="TIERED">Tiered by sensitivity</option>
            </select>
            <small>New events inherit this choice. Existing events are never rewritten.</small>
            {fieldError("defaultAttendeeEditPolicy")}
          </label>
          <p className="field-help">
            The sender name, address and reply-to every event&apos;s email uses are set on <Link className="text-button" href="/admin/email">System management → Email</Link>.
            A new event still starts on local capture, so nothing reaches a registrant until someone turns real delivery on for that event.
          </p>
        </section>

        </TabPanel>
        <TabPanel id={`platform-panel-emails`} tabId="platform-tab-emails" hidden={tab !== "emails"}>
        <section className="panel" aria-labelledby="platform-email-layout-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><Mail aria-hidden="true" size={14} /> Email</p>
              <h2 id="platform-email-layout-heading">Email header and footer</h2><OwnerChip id="platform-email-layout-heading" />
            </div>
          </div>
          <p className="settings-ownership"><strong>Central value.</strong> Every email sent after you save uses these.</p>
          <p className="field-help platform-note">
            Every email has the same header and a footer that says who sent it, why the person got it and how to get help.
            Registration and event emails keep using each event&apos;s own contact for help.
          </p>
          <EmailHeaderPreview eventName={draft.emailHeaderName} clubName={draft.emailClubHeaderName} organizationName={draft.organizationName} regionLine={draft.regionLine} />
          <label>Header name for event and general emails
            <input {...invalidProps("emailHeaderName", nameProblem)} autoComplete="off" maxLength={40} onBlur={() => setEmailLayoutTouched(true)} type="text" {...field("emailHeaderName")} />
            <small>Up to 40 characters. Shown in the header bar and in &ldquo;Sent by&rdquo;. A blank name uses the organization name.</small>
            {fieldError("emailHeaderName", nameProblem)}
          </label>
          <label>Header name for club emails
            <input {...invalidProps("emailClubHeaderName", clubNameProblem)} autoComplete="off" maxLength={40} onBlur={() => setEmailLayoutTouched(true)} type="text" {...field("emailClubHeaderName")} />
            <small>Used for club roles and invites, the club director sign-in code, club forms and club registrations. Up to 40 characters.</small>
            {fieldError("emailClubHeaderName", clubNameProblem)}
          </label>
          <label>Footer help email
            <input {...invalidProps("emailHelpEmail", emailProblem)} autoComplete="off" maxLength={200} onBlur={() => setEmailLayoutTouched(true)} type="email" {...field("emailHelpEmail")} />
            <small>Shown as &ldquo;Need help?&rdquo; in system and club emails. Leave both help fields blank and the footer says &ldquo;Reply to this email for help&rdquo; only when replies reach an inbox someone reads; otherwise it leaves the line out.</small>
            {fieldError("emailHelpEmail", emailProblem)}
          </label>
          <label>Footer help phone (optional)
            <PhoneInput {...invalidProps("emailHelpPhone")} autoComplete="off" id={fieldId("emailHelpPhone")} label="Phone" onBlur={() => setEmailPhoneTouched(true)} onValueChange={(value) => edit("emailHelpPhone", value)} showNow={emailPhoneTouched} stored={settings.emailHelpPhone} value={draft.emailHelpPhone} />
            <small>A phone number, like (515) 555-0100.</small>
            {fieldError("emailHelpPhone")}
          </label>
          <p className="field-help platform-note" style={{ margin: "4px 0 0" }}>
            Sender addresses still have to be verified with the email provider before they can send; that is set on{" "}
            <Link className="text-button" href="/admin/email">System management → Email</Link>.
          </p>
        </section>

        <section className="panel" aria-labelledby="platform-invoices-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><FileText aria-hidden="true" size={14} /> Invoices</p>
              <h2 id="platform-invoices-heading">Invoice PDF header</h2><OwnerChip id="platform-invoices-heading" />
            </div>
          </div>
          <p className="settings-ownership">
            <strong>Central value.</strong> Applies to invoice PDFs made after you save; PDFs already made keep their header.
          </p>
          <p className="field-help">
            Printed at the top of every church invoice PDF made from now on. A PDF that was already made keeps its header. Leave every
            field blank to print just the organization name above.
          </p>
          <label>
            Department line
            <input maxLength={120} placeholder="Youth Ministries Department" {...field("invoiceHeaderDepartment")} {...invalidProps("invoiceHeaderDepartment")} />
            <small>The line above the organization name, such as a department.</small>
            {fieldError("invoiceHeaderDepartment")}
          </label>
          <label>
            Organization on invoices
            <input maxLength={120} {...field("invoiceHeaderOrganization")} {...invalidProps("invoiceHeaderOrganization")} />
            <small>Blank prints the organization name from Organization above.</small>
            {fieldError("invoiceHeaderOrganization")}
          </label>
          <label>
            Mailing address
            <textarea
              id={fieldId("invoiceHeaderAddress")}
              maxLength={400}
              rows={3}
              value={draft.invoiceHeaderAddress}
              onChange={(event) => edit("invoiceHeaderAddress", event.target.value)}
              {...invalidProps("invoiceHeaderAddress")}
            />
            <small>One line per row, up to four.</small>
            {fieldError("invoiceHeaderAddress")}
          </label>
          <label>Phone
            <PhoneInput {...invalidProps("invoiceHeaderPhone")} autoComplete="off" id={fieldId("invoiceHeaderPhone")} label="Phone" onBlur={() => setPhoneTouched(true)} onValueChange={(value) => edit("invoiceHeaderPhone", value)} showNow={phoneTouched} stored={settings.invoiceHeaderPhone} value={draft.invoiceHeaderPhone} />
            <small>Printed under the address, like (515) 555-0100.</small>
            {fieldError("invoiceHeaderPhone")}
          </label>
        </section>

        </TabPanel>
        <TabPanel id={`platform-panel-alerts`} tabId="platform-tab-alerts" hidden={tab !== "alerts"}>
        <section className="panel" aria-labelledby="platform-alerts-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><Mail aria-hidden="true" size={14} /> Alerts</p>
              <h2 id="platform-alerts-heading">Alert addresses</h2><OwnerChip id="platform-alerts-heading" />
            </div>
          </div>
          <p className="settings-ownership"><strong>Owned by Email.</strong> Nothing here is edited on this page.</p>
          <p className="field-help">
            The support contact, the security alert address and the new club application address are edited, with a switch for every
            automatic alert, on <Link className="text-button" href="/admin/email">Email</Link>.
          </p>
        </section>

        <section className="panel platform-advanced" aria-labelledby="platform-advanced-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><Wrench aria-hidden="true" size={14} /> Advanced</p>
              <h2 id="platform-advanced-heading">Technical settings</h2><OwnerChip id="platform-advanced-heading" />
            </div>
          </div>
          <p className="field-help">
            Provider and technical details that most administrators never change. Open this only when you know why.
          </p>
          <details className="platform-advanced-details" open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
            <summary>Advanced settings</summary>
            <div className="form-stack">
              <p className="settings-ownership">
                <strong>Central value.</strong> Changing the passkey domain invalidates every existing passkey. The server refuses the
                change if staff who have only a passkey would be locked out.
              </p>
              <label>
                Passkey domain
                <input autoCapitalize="off" autoComplete="off" placeholder="events.example.org" spellCheck={false} {...field("passkeyRpId")} {...invalidProps("passkeyRpId")} />
                <small>
                  The site&apos;s own domain, with no https:// or path. Club directors can then use a passkey instead of an authenticator
                  code. Leave blank to keep passkeys off. Changing it later makes every existing passkey stop working.
                </small>
                {fieldError("passkeyRpId")}
              </label>
              {environmentStatus && <EnvironmentStatusPanel status={environmentStatus} />}
            </div>
          </details>
        </section>

        </TabPanel>
        </fieldset>

        {shownOutcome?.kind === "conflict" && (
          <div className="settings-conflict" role="alert">
            <p><strong>{shownOutcome.message}</strong> Your edits are still here and were not saved. These edits of yours collided with the other change:</p>
            {shownOutcome.fields.length > 0 && (
              <ul>
                {shownOutcome.fields.map((key) => (
                  <li key={key}>
                    {platformSettingsFieldInfo[key].label} is now saved as <strong>{displayPlatformSettingValue(key, draftFrom(settings)[key])}</strong>
                    {draft[key] !== draftFrom(settings)[key] && <> (you have <strong>{displayPlatformSettingValue(key, draft[key])}</strong>)</>}.
                  </li>
                ))}
              </ul>
            )}
            <p>Save again replaces the other person&apos;s value for those fields only. Cancel loads the latest saved values instead.</p>
          </div>
        )}

        {dirty && (
          <div className="settings-changes">
            <h3>Changes to save</h3>
            {otherTabLabels.length > 0 && <p className="field-help">Also changed on: {otherTabLabels.join(", ")}.</p>}
            <ul>
              {changes.map((change) => (
                <li key={change.field}>
                  <strong>{change.label}:</strong> {change.from} → {change.to}
                  <span>{change.effect}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="form-actions settings-save-row">
          <div className="settings-save-status" role="status">
            {statusLabel && <span className={dirty && !saving ? "unsaved-dot" : undefined}>{statusLabel}</span>}
            {outcome?.kind === "saved" && !dirty && (
              <span className="settings-saved-detail">
                Saved {outcome.fields.length > 0 ? outcome.fields.join(", ") : "platform settings"}. {outcome.effects.join(" ")}
              </span>
            )}
          </div>
          {outcome?.kind === "failed" && <p className="form-error" role="alert">{outcome.message}</p>}
          {dirty && (
            <button className="secondary-button" type="button" disabled={saving} onClick={cancelChanges}>Cancel</button>
          )}
          <button className="primary-button" type="submit" disabled={saving || !dirty}>
            <Save aria-hidden="true" size={16} /> {saving ? "Saving…" : "Save platform settings"}
          </button>
        </div>
        <p className="field-help">
          Last changed {formatInConferenceTime(settings.updatedAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
          {settings.updatedByName ? ` by ${settings.updatedByName}` : ""}.
        </p>
      </form>

      <p className="field-help" style={{ margin: "4px 0 0" }}>
        Notices, announcements, featured events, header links and the footer are edited, previewed and published on <Link className="text-button" href="/admin/site-content">Homepage &amp; site content</Link>.
      </p>

      <div><HomepageMinistriesEditor initial={initialMinistries.ministries} updatedAt={initialMinistries.updatedAt} updatedByName={initialMinistries.updatedByName} /></div>
    </div>
  );
}
