"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Save } from "lucide-react";
import { EmailInput, emailBlockingMessage } from "@/components/email-input";
import { useTranslation } from "@/components/i18n/page-language";
import { useSavingWords } from "@/components/i18n/saving-words";
import { samePhoneNumber } from "@/components/form-has-edits";
import { PhoneInput, phoneBlocks } from "@/components/phone-input";
import { SubmitRetryNotice } from "@/components/submit-retry-notice";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson, unavailableMessage } from "@/lib/submit-json";

type Contact = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
};

type PublicRegistrationContactFormProps = {
  token: string;
  initialContact: Contact;
};

type SaveState =
  | { kind: "idle"; message: "" }
  | { kind: "saving" | "saved" | "error"; message: ReactNode };

/** True when the typed contact differs from the saved one; the phone ignores formatting (#1468). */
export function contactEdited(contact: Contact, saved: Contact): boolean {
  return contact.firstName.trim() !== saved.firstName.trim()
    || contact.lastName.trim() !== saved.lastName.trim()
    || contact.email.trim() !== saved.email.trim()
    || !samePhoneNumber(contact.phone, saved.phone);
}

export function PublicRegistrationContactForm({
  token,
  initialContact,
}: PublicRegistrationContactFormProps) {
  const { language, t, serverText } = useTranslation();
  const words = useSavingWords();
  const spanish = language === "es";
  const [contact, setContact] = useState(initialContact);
  // The saved phone (#871): the same number is an old one left alone and never blocks the save.
  const [savedPhone, setSavedPhone] = useState(initialContact.phone);
  const [savedEmail, setSavedEmail] = useState(initialContact.email);
  const [savedContact, setSavedContact] = useState(initialContact);
  const [attempted, setAttempted] = useState(false);
  // The site was restarting (#1263): the fields keep their values and Try again saves them as typed.
  const [siteUpdating, setSiteUpdating] = useState<string | false>(false);
  const [saveState, setSaveState] = useState<SaveState>({
    kind: "idle",
    message: "",
  });

  // Typed contact details that differ from the saved ones count; a save makes what is shown the new baseline (#1468).
  useUnsavedChangesGuard(contactEdited(contact, savedContact));

  function updateField(field: keyof Contact, value: string) {
    setContact((current) => ({ ...current, [field]: value }));
    if (saveState.kind !== "idle" && saveState.kind !== "saving") {
      setSaveState({ kind: "idle", message: "" });
    }
  }

  async function saveContact(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (saveState.kind === "saving") return;
    setSiteUpdating(false);
    setAttempted(true);
    // The browser's required and email checks are off (noValidate); the app says what is missing.
    if (!contact.firstName.trim() || !contact.lastName.trim() || !contact.email.trim()) {
      setSaveState({ kind: "error", message: t("contact.required") });
      return;
    }
    if (emailBlockingMessage("Email", contact.email, savedEmail)) {
      setSaveState({ kind: "error", message: t("contact.fixEmail") });
      return;
    }
    if (phoneBlocks("Phone", contact.phone, savedPhone)) {
      setSaveState({ kind: "error", message: t("contact.fixPhone") });
      return;
    }
    setSaveState({ kind: "saving", message: t("manage.contact.saving") });

    try {
      const response = await submitJson(
        `/api/public/manage/${encodeURIComponent(token)}`,
        contact,
        { method: "PATCH", init: { cache: "no-store" } },
      );
      if (response.unavailable) {
        setSiteUpdating(words.updating(unavailableMessage(response)));
        setSaveState({ kind: "idle", message: "" });
        return;
      }
      const payload = response.body as {
        message?: string;
        registration?: { contact?: Contact };
      } | null;

      if (!response.ok) {
        throw new Error(
          payload?.message
          ?? t("manage.contact.failed"),
        );
      }
      if (payload?.registration?.contact) {
        setContact(payload.registration.contact);
        setSavedContact(payload.registration.contact);
        setSavedPhone(payload.registration.contact.phone);
        setSavedEmail(payload.registration.contact.email);
      } else {
        setSavedContact(contact);
      }
      setSaveState({ kind: "saved", message: words.saved() });
    } catch (error) {
      setSaveState({
        kind: "error",
        message: serverText(error instanceof Error
          ? error.message
          : t("manage.contact.failed")),
      });
    }
  }

  return (
    <form
      className="public-manage-contact-card"
      noValidate
      onSubmit={saveContact}
    >
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{t("manage.contact.eyebrow")}</p>
        <h2>{t("manage.contact.title")}</h2>
        <p>
          {t("manage.contact.help")}
        </p>
      </div>

      <div className="public-manage-contact-grid">
        <label className="public-registration-field">
          <span className="public-registration-field-label">
            {t("common.firstName")} <span aria-hidden="true">*</span>
          </span>
          <input
            autoComplete="given-name"
            maxLength={80}
            name="firstName"
            onChange={(event) => updateField("firstName", event.target.value)}
            required
            value={contact.firstName}
          />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">
            {t("common.lastName")} <span aria-hidden="true">*</span>
          </span>
          <input
            autoComplete="family-name"
            maxLength={80}
            name="lastName"
            onChange={(event) => updateField("lastName", event.target.value)}
            required
            value={contact.lastName}
          />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">
            {t("common.emailShort")} <span aria-hidden="true">*</span>
          </span>
          <EmailInput
            invalidMessage={spanish ? t("common.invalidEmail") : undefined}
            label="Email"
            name="email"
            noticeMessage={spanish ? t("common.emailNeedsCorrecting") : undefined}
            onValueChange={(value) => updateField("email", value)}
            required
            showNow={attempted}
            stored={savedEmail}
            value={contact.email}
          />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("common.phone")}</span>
          <PhoneInput
            invalidMessage={spanish ? t("common.invalidPhone") : undefined}
            label="Phone"
            name="phone"
            noticeMessage={spanish ? t("common.phoneNeedsCorrecting") : undefined}
            onValueChange={(value) => updateField("phone", value)}
            showNow={attempted}
            stored={savedPhone}
            value={contact.phone}
          />
        </label>
      </div>

      <div className="public-manage-contact-actions">
        <button disabled={saveState.kind === "saving"} type="submit">
          <Save size={17} aria-hidden="true" />
          {saveState.kind === "saving" ? t("common.savingShort") : t("manage.contact.save")}
        </button>
        <p
          className={saveState.kind === "error" ? "is-error" : saveState.kind === "saved" ? "is-saved" : ""}
          role={saveState.kind === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {saveState.kind === "error" && <AlertCircle size={16} aria-hidden="true" />}
          {saveState.kind === "saved" && <CheckCircle2 size={16} aria-hidden="true" />}
          {saveState.message}
        </p>
      </div>
      {siteUpdating && <SubmitRetryNotice retryLabel={t("common.tryAgain")} retryingLabel={t("common.tryingAgain")} message={siteUpdating} busy={saveState.kind === "saving"} onRetry={() => void saveContact()} />}
    </form>
  );
}
