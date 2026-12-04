import type { Metadata } from "next";
import { Link2Off } from "lucide-react";
import { redirect } from "next/navigation";
import { loadBranding } from "@/modules/system-admin/branding";
import { BrandContactLink } from "@/components/brand-contact-link";
import { BrandLink } from "@/components/brand-link";
import { EventContentBlocks, publicEventAssetUrl } from "@/components/event-content-blocks";
import { EventInfoCards } from "@/components/event-info-cards";
import { PublicRegistrationForm, type FormResponses } from "@/components/public-registration-form";
import { listPublishedRegistrationInfoCards } from "@/modules/events/content-repository";
import { getPublicRegistrationExperience } from "@/modules/forms/public-repository";
import { passkeyOfferForPage } from "@/modules/attendee-accounts/passkey-offer-eligibility";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { getFormsHelpContact } from "@/modules/system-admin/platform-settings";
import { clubEventEntryRedirect } from "@/modules/general-link-registrations/repository";
import { RegistrationThemeScope } from "@/components/registration-theme-scope";
import { publicRegistrationBrandingImages } from "@/components/registration-branding-urls";
import { getPublishedThemeRowBySlug } from "@/modules/registration-themes/repository";
import { registrationThemeStyle, resolveRegistrationBranding, resolveRegistrationTheme } from "@/modules/registration-themes/resolve";
import { prefillAttendeesFromStaffDraft, prefillFromStaffDraft, resolveStaffDraftLink } from "@/modules/staff-registration-drafts/repository";

export const dynamic = "force-dynamic";

/** A private link: never indexed, cached or sent in a referrer (the headers are set for this path in `next.config.ts`). */
export const metadata: Metadata = {
  title: "Finish your registration",
  description: "Check your answers, add the rest and submit your event registration.",
  robots: { index: false, follow: false, nocache: true },
};

function serializeDate(value: Date | string) {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** The same page for an unknown, used, withdrawn or expired link: it never says which. */
async function LinkUnavailable() {
  const branding = await loadBranding();
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      <section className="public-registration-not-found">
        <span><Link2Off size={32} aria-hidden="true" /></span>
        <h1>This link has been used or has expired.</h1>
        <p>Contact the event office.</p>
        <BrandContactLink branding={branding} className="public-event-not-found-link" />
      </section>
    </main>
  );
}

/**
 * The page the registrant opens from the private link staff sent (#1510): the ordinary public form, prefilled with what staff
 * entered, submitted through the ordinary public submit. Its answers are the registrant's to check and change.
 */
export default async function FinishStaffRegistrationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await resolveStaffDraftLink(token);
  if (!link) return LinkUnavailable();
  const experience = await getPublicRegistrationExperience(link.eventSlug, link.formSlug);
  if (!experience) return LinkUnavailable();
  const clubEntry = await clubEventEntryRedirect(link.eventSlug);
  if (clubEntry) redirect(clubEntry);
  // The same rule as the public form: a closed, not-yet-open or full event goes to the event page.
  if (experience.lifecycle.phase !== "OPEN" || experience.lifecycle.capacityDecision === "FULL") {
    redirect(`/events/${encodeURIComponent(link.eventSlug)}`);
  }
  // Only the answers to questions the form asks now; the public submit uses the current published version.
  // The sanitizer keeps plain strings, booleans, string lists and string maps only, which is what the form's answers hold.
  const initialResponses = prefillFromStaffDraft(experience.form.definition, link.responses) as FormResponses;
  // The people staff entered on a roster form (#1510), by the same rule: names, attendee type, shirt size, paid or limited choices.
  const initialAttendees = prefillAttendeesFromStaffDraft(experience.form.definition, link.attendees, link.responses)
    .map((attendee) => ({ clientId: attendee.clientId, responses: attendee.responses as FormResponses }));
  const editableCards = await listPublishedRegistrationInfoCards(link.eventSlug);
  const themeRow = await getPublishedThemeRowBySlug(link.eventSlug);
  const themeStyle = registrationThemeStyle(resolveRegistrationTheme(themeRow));
  const themeImages = publicRegistrationBrandingImages(resolveRegistrationBranding(themeRow), link.eventSlug);
  return (
    <RegistrationThemeScope style={themeStyle} images={themeImages}>
    <PublicRegistrationForm
      formsHelpContact={await getFormsHelpContact()}
      event={{
        ...experience.event,
        startsAt: serializeDate(experience.event.startsAt),
        endsAt: serializeDate(experience.event.endsAt),
      }}
      form={experience.form}
      choiceUsage={experience.choiceUsage}
      pricingDate={experience.pricingDate}
      lifecycle={experience.lifecycle}
      lodging={experience.lodging}
      merchandise={experience.merchandise}
      initialResponses={initialResponses}
      initialAttendeeResponses={{}}
      initialAttendees={initialAttendees}
      staffDraftToken={token}
      securityCheck={await securityCheckConfigForPage()}
      disableDrafts
      passkeyOffer={await passkeyOfferForPage()}
      topContent={editableCards.length > 0 ? (
        <>
          <EventInfoCards sections={editableCards} eventSlug={link.eventSlug} placement="registration" />
          <EventContentBlocks
            sections={editableCards}
            placement="registration"
            assetUrl={(assetId) => publicEventAssetUrl(link.eventSlug, assetId)}
            idPrefix="registration-block"
          />
        </>
      ) : undefined}
    />
    </RegistrationThemeScope>
  );
}
