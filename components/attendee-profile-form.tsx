"use client";

import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { FormMessage, restoreFocusAfterSave } from "@/components/form-message";
import { useTranslation } from "@/components/i18n/page-language";
import { useSavingWords } from "@/components/i18n/saving-words";
import { SubmitButton } from "@/components/submit-button";
import { SubmitRetryNotice } from "@/components/submit-retry-notice";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { Save } from "lucide-react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { PhoneInput, phoneBlockingMessage } from "@/components/phone-input";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import type { AttendeeProfileInput } from "@/modules/attendee-accounts/profile-service";

export function AttendeeProfileForm({
  email = null,
  initialProfile,
}: {
  email?: string | null;
  initialProfile: AttendeeProfileInput;
}) {
  const { language, t } = useTranslation();
  const words = useSavingWords();
  const spanish = language === "es";
  const phoneWords = { invalidMessage: spanish ? t("common.invalidPhone") : undefined, noticeMessage: spanish ? t("common.phoneNeedsCorrecting") : undefined };
  // Health wording is not translated yet (#2057).
  const english = spanish ? "en" : undefined;
  const [profile, setProfile] = useState(initialProfile);
  // The phones as last saved (#871): a number equal to one of these is an old one left alone and never blocks.
  const [savedProfile, setSavedProfile] = useState(initialProfile);
  const [attempted, setAttempted] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // The site was restarting (#1263): the fields keep their values and Try again saves them as typed.
  const [siteUpdating, setSiteUpdating] = useState<string | false>(false);
  const [message, setMessage] = useState<ReactNode>("");
  const [needsSecondStep, setNeedsSecondStep] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  // Unsaved means the typed values differ from the last saved ones, so saving in place turns the warning off (#1452).
  const dirty = (Object.keys(profile) as Array<keyof AttendeeProfileInput>).some((name) => profile[name] !== savedProfile[name]);
  useUnsavedChangesGuard(dirty, t("profile.unsaved"));

  function field(name: keyof AttendeeProfileInput, value: string) {
    setProfile((current) => ({ ...current, [name]: value }));
    setState("idle");
    setMessage("");
  }

  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (state === "saving") return;
    setSiteUpdating(false);
    setAttempted(true);
    const problems = [
      { targetId: "profile-phone", label: "Phone", message: phoneBlockingMessage("Phone", profile.phone, savedProfile.phone) },
      { targetId: "profile-emergency-phone", label: "Emergency contact phone", message: phoneBlockingMessage("Emergency contact phone", profile.emergencyContactPhone, savedProfile.emergencyContactPhone) },
    ].filter((problem) => problem.message);
    if (problems.length > 0) {
      setState("idle");
      setMessage("");
      showSummary(problems.map((problem) => ({
        targetId: problem.targetId,
        message: spanish
          ? summaryMessage(t(problem.targetId === "profile-phone" ? "common.phone" : "profile.emergencyPhone"), t("common.invalidPhone"))
          : summaryMessage(problem.label, problem.message),
      })));
      return;
    }
    clearSummary();
    setState("saving");
    setMessage("");
    setNeedsSecondStep(false);
    try {
      const response = await submitJson("/api/attendee/profile", profile, { method: "PATCH", init: { cache: "no-store" } });
      if (response.unavailable) {
        setSiteUpdating(words.updating(unavailableMessage(response)));
        setState("idle");
        setMessage("");
        return;
      }
      const payload = response.body as {
        profile?: AttendeeProfileInput;
        message?: string;
        code?: string;
      } | null;
      if (payload?.code === "SECOND_STEP_REQUIRED") setNeedsSecondStep(true);
      if (!response.ok || !payload?.profile) {
        throw new Error(payload?.message ?? t("profile.failed"));
      }
      setProfile(payload.profile);
      setSavedProfile(payload.profile);
      setState("saved");
      setMessage(words.saved(t("profile.savedExtra")));
    } catch (error) {
      setState("error");
      setMessage(words.notSaved(error instanceof Error ? error.message : t("profile.failed")));
    } finally {
      restoreFocusAfterSave("profile-save-button");
    }
  }

  return (
    <form aria-busy={state === "saving"} className="public-manage-contact-card profile-details-form" noValidate onChange={(event) => clearSummaryField((event.target as HTMLElement).id)} onSubmit={save}>
      {summaryItems.length > 0 && <FormErrorSummary heading={spanish ? t("profile.errorSummary", { count: summaryItems.length }) : undefined} items={summaryItems} ref={summaryRef} />}
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{t("profile.reusable")}</p>
        <h2>{t("profile.usual")}</h2>
        <p>{t("profile.usualHelp")}</p>
      </div>
      {email && (
        <label className="public-registration-field profile-readonly-field">
          <span className="public-registration-field-label">{t("profile.signInEmail")} <em>{t("profile.readOnly")}</em></span>
          <input aria-describedby="profile-email-note" readOnly value={email} />
          <small className="field-help" id="profile-email-note">{t("profile.signInEmailNote")}</small>
        </label>
      )}
      <fieldset className="profile-form-group">
        <legend>{t("profile.contact")}</legend>
        <div className="public-manage-contact-grid">
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("common.firstName")}</span>
          <input autoComplete="given-name" maxLength={80} value={profile.firstName} onChange={(event) => field("firstName", event.target.value)} />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("common.lastName")}</span>
          <input autoComplete="family-name" maxLength={80} value={profile.lastName} onChange={(event) => field("lastName", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("common.phone")}</span>
          <PhoneInput {...phoneWords} id="profile-phone" label="Phone" showNow={attempted} stored={savedProfile.phone} value={profile.phone} onValueChange={(value) => field("phone", value)} />
        </label>
        </div>
      </fieldset>
      <fieldset className="profile-form-group">
        <legend>{t("profile.mailing")} <em>{t("profile.optional")}</em></legend>
        <p className="field-help" lang={english}>Only used to prefill address questions on your own registrations. Staff see an address only if you submit it on a registration. Clear every box to remove it.</p>
        <div className="public-manage-contact-grid">
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("profile.line1")}</span>
          <input autoComplete="address-line1" maxLength={200} value={profile.mailingLine1} onChange={(event) => field("mailingLine1", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("profile.line2")}</span>
          <input autoComplete="address-line2" maxLength={200} value={profile.mailingLine2} onChange={(event) => field("mailingLine2", event.target.value)} />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("profile.city")}</span>
          <input autoComplete="address-level2" maxLength={200} value={profile.mailingCity} onChange={(event) => field("mailingCity", event.target.value)} />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("profile.region")}</span>
          <input autoComplete="address-level1" maxLength={200} value={profile.mailingRegion} onChange={(event) => field("mailingRegion", event.target.value)} />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("profile.postal")}</span>
          <input autoComplete="postal-code" maxLength={200} value={profile.mailingPostalCode} onChange={(event) => field("mailingPostalCode", event.target.value)} />
        </label>
        <label className="public-registration-field">
          <span className="public-registration-field-label">{t("profile.country")}</span>
          <input autoComplete="country-name" maxLength={200} value={profile.mailingCountry} onChange={(event) => field("mailingCountry", event.target.value)} />
        </label>
        </div>
      </fieldset>
      <fieldset className="profile-form-group">
        <legend>{t("profile.emergency")} <em>{t("profile.optional")}</em></legend>
        <p className="field-help" lang={english}>Someone we can reach if you need help at an event. Used only to prefill your registrations; you can change it on each form.</p>
        <div className="public-manage-contact-grid">
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("profile.name")}</span>
          <input autoComplete="section-emergency name" maxLength={120} value={profile.emergencyContactName} onChange={(event) => field("emergencyContactName", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("profile.relationship")}</span>
          <input autoComplete="off" maxLength={80} value={profile.emergencyContactRelationship} onChange={(event) => field("emergencyContactRelationship", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("common.phone")}</span>
          <PhoneInput {...phoneWords} autoComplete="section-emergency tel" id="profile-emergency-phone" label="Emergency contact phone" showNow={attempted} stored={savedProfile.emergencyContactPhone} value={profile.emergencyContactPhone} onValueChange={(value) => field("emergencyContactPhone", value)} />
        </label>
        </div>
      </fieldset>
      <fieldset className="profile-form-group">
        <legend>{t("profile.preferences")}</legend>
        <div className="public-manage-contact-grid">
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label">{t("profile.shirt")}</span>
          <input maxLength={80} value={profile.shirtSize} onChange={(event) => field("shirtSize", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label" lang={english}>Dietary needs</span>
          <textarea maxLength={1000} rows={3} value={profile.dietaryNeeds} onChange={(event) => field("dietaryNeeds", event.target.value)} />
        </label>
        <label className="public-registration-field public-manage-contact-wide">
          <span className="public-registration-field-label" lang={english}>Accessibility needs</span>
          <textarea maxLength={1000} rows={3} value={profile.accessibilityNeeds} onChange={(event) => field("accessibilityNeeds", event.target.value)} />
        </label>
        </div>
      </fieldset>
      <div className="public-manage-contact-actions">
        <SubmitButton className="" id="profile-save-button" icon={<Save size={17} aria-hidden="true" />} label={t("profile.save")} submitting={state === "saving"} submittingLabel={t("common.savingShort")} />
        {message && state !== "idle" && state !== "saving" && (
          <FormMessage tone={state === "error" ? "error" : "success"} message={message} />
        )}
        {state === "error" && needsSecondStep && <Link href="/account/two-step">{t("profile.finishTwoStep")}</Link>}
        {siteUpdating && <SubmitRetryNotice retryLabel={t("common.tryAgain")} retryingLabel={t("common.tryingAgain")} message={siteUpdating} busy={state === "saving"} onRetry={() => void save()} />}
      </div>
    </form>
  );
}
