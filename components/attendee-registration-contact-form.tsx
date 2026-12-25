"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { SubmitRetryNotice } from "@/components/submit-retry-notice";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { KeyRound, Save } from "lucide-react";
import { FormMessage } from "@/components/form-message";
import { useTranslation } from "@/components/i18n/page-language";
import { useSavingWords } from "@/components/i18n/saving-words";
import { EmailInput, emailBlockingMessage } from "@/components/email-input";
import { PhoneInput, phoneBlocks } from "@/components/phone-input";
import { formatPersonName } from "@/lib/person-name";

type Contact = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
};

export function AttendeeRegistrationContactForm({
  registrationId,
  initialContact,
}: {
  registrationId: string;
  initialContact: Contact;
}) {
  const { language, t, serverText } = useTranslation();
  const words = useSavingWords();
  const spanish = language === "es";
  const [contact, setContact] = useState(initialContact);
  // The summary shows the last saved contact, not what is being typed.
  const [savedContact, setSavedContact] = useState(initialContact);
  const [code, setCode] = useState("");
  // Typed contact details that differ from the last saved ones; saving in place turns the warning off (#1452).
  const dirty = (Object.keys(contact) as Array<keyof Contact>).some((name) => contact[name] !== savedContact[name]);
  useUnsavedChangesGuard(dirty, t("contact.unsaved"));
  const [attempted, setAttempted] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [saving, setSaving] = useState(false);
  // The site was restarting (#1263): the fields and the typed code stay, and Try again sends them as they are.
  const [siteUpdating, setSiteUpdating] = useState<string | false>(false);
  const retryRef = useRef<(() => void) | null>(null);
  const [notice, setNotice] = useState<{ tone: "idle" | "error" | "saved"; message: ReactNode }>({
    tone: "idle",
    message: "",
  });

  function field(name: keyof Contact, value: string) {
    setContact((current) => ({ ...current, [name]: value }));
    setNotice({ tone: "idle", message: "" });
  }

  async function requestCode() {
    if (requesting) return;
    setSiteUpdating(false);
    setRequesting(true);
    setNotice({ tone: "idle", message: "" });
    try {
      const response = await submitJson("/api/attendee/step-up", {});
      if (response.unavailable) {
        setSiteUpdating(words.updating(unavailableMessage(response)));
        retryRef.current = () => void requestCode();
        setNotice({ tone: "idle", message: "" });
        return;
      }
      const payload = response.body as {
        message?: string;
        developmentCode?: string;
      } | null;
      if (!response.ok) throw new Error(payload?.message ?? t("contact.codeNotSent"));
      if (payload?.developmentCode) setCode(payload.developmentCode);
      setNotice({ tone: "saved", message: payload?.message ? serverText(payload.message) : t("contact.checkCode") });
    } catch (error) {
      setNotice({
        tone: "error",
        message: serverText(error instanceof Error ? error.message : t("contact.codeNotSent")),
      });
    } finally {
      setRequesting(false);
    }
  }

  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (saving) return;
    setSiteUpdating(false);
    setAttempted(true);
    // The saved phone is the one the server compares with (#871); the same number never blocks.
    // The browser's required and email checks are off (noValidate); the app says what is missing.
    if (!contact.firstName.trim() || !contact.lastName.trim() || !contact.email.trim()) {
      setNotice({ tone: "error", message: words.notSaved(t("contact.required")) });
      return;
    }
    if (emailBlockingMessage("Email", contact.email, savedContact.email)) {
      setNotice({ tone: "error", message: words.notSaved(t("contact.fixEmail")) });
      return;
    }
    if (phoneBlocks("Phone", contact.phone, savedContact.phone)) {
      setNotice({ tone: "error", message: words.notSaved(t("contact.fixPhone")) });
      return;
    }
    setSaving(true);
    setNotice({ tone: "idle", message: "" });
    try {
      const response = await submitJson(
        `/api/attendee/registrations/${encodeURIComponent(registrationId)}`,
        { code, contact },
        { method: "PATCH" },
      );
      if (response.unavailable) {
        setSiteUpdating(words.updating(unavailableMessage(response)));
        retryRef.current = () => void save();
        setNotice({ tone: "idle", message: "" });
        return;
      }
      const payload = response.body as {
        contact?: Contact;
        message?: string;
      } | null;
      if (!response.ok || !payload?.contact) {
        throw new Error(payload?.message ?? t("contact.failed"));
      }
      setContact(payload.contact);
      setSavedContact(payload.contact);
      setCode("");
      setNotice({ tone: "saved", message: words.saved(t("contact.codeUsed")) });
    } catch (error) {
      setNotice({
        tone: "error",
        message: words.notSaved(error instanceof Error ? error.message : t("contact.failed")),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="public-manage-contact-card">
      <summary>
        {t("contact.summary")}
        <small className="public-manage-contact-current" translate="no">
          {[formatPersonName(savedContact), savedContact.email].filter(Boolean).join(" · ")}
        </small>
      </summary>
      <form noValidate onSubmit={save}>
        <p>{t("contact.codeNeeded")}</p>
        <div className="public-manage-contact-grid">
          <label className="public-registration-field">
            <span className="public-registration-field-label">{t("common.firstName")}</span>
            <input required maxLength={80} value={contact.firstName} onChange={(event) => field("firstName", event.target.value)} />
          </label>
          <label className="public-registration-field">
            <span className="public-registration-field-label">{t("common.lastName")}</span>
            <input required maxLength={80} value={contact.lastName} onChange={(event) => field("lastName", event.target.value)} />
          </label>
          <label className="public-registration-field public-manage-contact-wide">
            <span className="public-registration-field-label">{t("common.emailShort")}</span>
            <EmailInput label="Email" invalidMessage={spanish ? t("common.invalidEmail") : undefined} noticeMessage={spanish ? t("common.emailNeedsCorrecting") : undefined} required showNow={attempted} stored={savedContact.email} value={contact.email} onValueChange={(value) => field("email", value)} />
          </label>
          <label className="public-registration-field public-manage-contact-wide">
            <span className="public-registration-field-label">{t("common.phone")}</span>
            <PhoneInput label="Phone" invalidMessage={spanish ? t("common.invalidPhone") : undefined} noticeMessage={spanish ? t("common.phoneNeedsCorrecting") : undefined} showNow={attempted} stored={savedContact.phone} value={contact.phone} onValueChange={(value) => field("phone", value)} />
          </label>
          <label className="public-registration-field public-manage-contact-wide">
            <span className="public-registration-field-label">{t("contact.codeLabel")}</span>
            <input autoComplete="one-time-code" inputMode="numeric" maxLength={7} value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
        </div>
        <div className="public-manage-contact-actions">
          <button type="button" onClick={requestCode} disabled={requesting}>
            <KeyRound size={17} aria-hidden="true" />
            {requesting ? t("common.sending") : t("contact.emailCode")}
          </button>
          <button type="submit" disabled={saving || code.replace(/\s+/g, "").length !== 6}>
            <Save size={17} aria-hidden="true" />
            {saving ? t("common.savingShort") : t("contact.saveWithCode")}
          </button>
        </div>
        <FormMessage tone={notice.tone === "error" ? "error" : "success"} message={notice.message} alwaysMounted />
        {siteUpdating && <SubmitRetryNotice retryLabel={t("common.tryAgain")} retryingLabel={t("common.tryingAgain")} message={siteUpdating} busy={saving || requesting} onRetry={() => retryRef.current?.()} />}
      </form>
    </details>
  );
}
