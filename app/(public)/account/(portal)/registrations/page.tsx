import { formatCents } from "@/modules/payments/format-cents";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CircleAlert, CircleHelp, Inbox, ShieldCheck } from "lucide-react";
import { AccountRegistrationCard } from "@/components/account-registration-card";
import { AttendeeRegistrationContactForm } from "@/components/attendee-registration-contact-form";
import { AttendeeRegistrationAnswersForm } from "@/components/attendee-registration-answers-form";
import { CancellationUnavailableNote } from "@/components/cancellation-unavailable-note";
import { MerchandiseCardPurchase } from "@/components/merchandise-card-purchase";
import { merchandiseCardAvailable } from "@/modules/merchandise/card-payments";
import { CancellationRequestPanel } from "@/components/cancellation-request-panel";
import { PublicSquarePayment } from "@/components/public-square-payment";
import { RegistrationActionDisclosure } from "@/components/registration-action-disclosure";
import { getRegistrantRequestViewById } from "@/modules/cancellation-requests/repository";
import type { RegistrantRequestView } from "@/modules/cancellation-requests/views";
import { registrationViewLink } from "@/modules/attendee-accounts/registration-card";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import {
  parseHistoryFilter,
  registrationActions,
  splitRegistrationHistory,
  type HistoryFilter,
} from "@/modules/attendee-accounts/registration-history";
import {
  listRegistrationsForVerifiedEmail,
  type AttendeeRegistrationSummary,
} from "@/modules/attendee-accounts/registrations-repository";
import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE } from "@/modules/events/archived-read-only";
import { logError } from "@/lib/logger";
import { getRequestNonce } from "@/modules/security/request-nonce";
import { AccountPageBanner } from "@/components/account-page-banner";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { loadBranding } from "@/modules/system-admin/branding";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { rich } from "@/components/i18n/rich";
import { getPageLanguage } from "@/modules/i18n/server";
import { messageTemplate, translator, type Language } from "@/modules/i18n/translate";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("regs.title"),
    description: t("regs.description", { shortName: branding.shortName }),
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * The request panel for one of the signed-in attendee's own registrations. Only a signed-in attendee (not a staff user
 * looking at the portal) can ask; a failure here leaves the rest of the card alone.
 */
async function cancellationFor(registration: AttendeeRegistrationSummary, editable: boolean): Promise<RegistrantRequestView | null> {
  if (!editable) return null;
  const view = await getRegistrantRequestViewById(registration.id).catch(() => null);
  return view && (view.available || view.requests.length > 0 || view.noPolicy) ? view : null;
}

/**
 * The contextual secondary actions of one card (#1176). View registration, the clear default, is on the card itself.
 * Each action here is the existing service's own panel, shown only where `registrationActions` says it is allowed.
 */
function CardActions({
  registration,
  editable,
  cancellation,
  merchandise,
  headingLevel,
  nonce,
  language,
}: {
  registration: AttendeeRegistrationSummary;
  editable: boolean;
  cancellation: RegistrantRequestView | null;
  merchandise: boolean;
  headingLevel: 4 | 5;
  nonce: string | undefined;
  language: Language;
}) {
  const t = translator(language);
  // Server words and the panels not translated yet stay English (#2057).
  const english = language === "es" ? "en" : undefined;
  const actions = registrationActions(registration, { editable, cancellation });
  const requestCount = cancellation?.requests.length ?? 0;
  const hasAny = actions.continuePayment || actions.editContact || actions.cancellation || actions.details || merchandise;
  const noPolicyNote = actions.cancellationUnavailable ? <EnglishContent language={language}><CancellationUnavailableNote supportContact={registration.event.supportContact} /></EnglishContent> : null;
  const archivedNote = registration.event.readOnly ? <p className="attendee-reg-readonly" lang={english}>{EVENT_ARCHIVED_SELF_SERVICE_MESSAGE}</p> : null;
  if (!hasAny) {
    if (archivedNote) return archivedNote;
    if (noPolicyNote) return noPolicyNote;
    if (!actions.readOnlyHistory) return null;
    return (
      <p className="attendee-reg-readonly">
        {registrationViewLink(registration)
          ? t("regs.readOnlyOpen")
          : t("regs.readOnly")}
      </p>
    );
  }
  return (
    <>
    {archivedNote}
    <div className="attendee-reg-actions" role="group" aria-label={t("regs.moreFor", { event: registration.event.name })}>
      {actions.continuePayment && (
        <RegistrationActionDisclosure eventName={registration.event.name} label={t("regs.continuePayment")} hint={<span lang={english}>{`${formatCents(registration.balanceCents)} remaining`}</span>}>
          <EnglishContent language={language}><PublicSquarePayment manageEndpoint={`/api/attendee/registrations/${encodeURIComponent(registration.id)}`} nonce={nonce} /></EnglishContent>
        </RegistrationActionDisclosure>
      )}
      {merchandise && (
        <RegistrationActionDisclosure eventName={registration.event.name} label={t("regs.merchandise")}>
          <EnglishContent language={language}><MerchandiseCardPurchase endpoint={`/api/attendee/registrations/${encodeURIComponent(registration.id)}/merchandise`} headingLevel={5} nonce={nonce} /></EnglishContent>
        </RegistrationActionDisclosure>
      )}
      {actions.editContact && (
        <RegistrationActionDisclosure eventName={registration.event.name} label={t("regs.updateContact")}>
          <AttendeeRegistrationContactForm registrationId={registration.id} initialContact={registration.contact} />
        </RegistrationActionDisclosure>
      )}
      {actions.details && (
        <RegistrationActionDisclosure eventName={registration.event.name} label={t("regs.details")}>
          <EnglishContent language={language}>
          <AttendeeRegistrationAnswersForm
            registrationId={registration.id}
            description={registration.answerEditing.reason}
            readOnly={!editable || !registration.answerEditing.enabled || actions.readOnlyHistory}
            initialExpectedUpdatedAt={registration.answerEditing.expectedUpdatedAt}
            fields={registration.answerEditing.fields}
            initialAttendees={registration.answerEditing.attendees}
          />
          </EnglishContent>
        </RegistrationActionDisclosure>
      )}
      {cancellation && actions.cancellation && (
        <RegistrationActionDisclosure
          eventName={registration.event.name}
          label={actions.cancellation === "request" ? t("regs.requestCancellation") : t("regs.cancellationRequests")}
          hint={requestCount > 0 ? t("regs.requests", { count: requestCount }) : undefined}
        >
          <EnglishContent language={language}>
          <CancellationRequestPanel
            endpoint={`/api/attendee/registrations/${encodeURIComponent(registration.id)}/cancellation`}
            headingLevel={headingLevel}
            initialView={cancellation}
          />
          </EnglishContent>
        </RegistrationActionDisclosure>
      )}
    </div>
    {noPolicyNote}
    </>
  );
}

const filterLabels = {
  all: "regs.filter.all",
  upcoming: "regs.filter.upcoming",
  past: "regs.filter.past",
  cancelled: "regs.filter.cancelled",
} as const satisfies Record<HistoryFilter, string>;

const filterEmptyTitle = {
  upcoming: "regs.empty.upcoming",
  past: "regs.empty.past",
  cancelled: "regs.empty.cancelled",
} as const satisfies Record<Exclude<HistoryFilter, "all">, string>;

export default async function AttendeeRegistrationsPage({
  searchParams,
}: {
  searchParams?: Promise<{ show?: string | string[] }>;
} = {}) {
  await requireAttendeeSignInStep();
  const { account, via } = await getCurrentAttendee();
  if (!account) redirect("/account/sign-in");
  const nonce = await getRequestNonce();
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  const english = language === "es" ? "en" : undefined;
  const filter = parseHistoryFilter((await searchParams)?.show);
  const editable = via === "attendee";

  // A failed load is its own calm state with a retry, not "no registrations" and not a blank page.
  const loaded = await listRegistrationsForVerifiedEmail(account.verifiedEmail).then(
    (registrations) => ({ ok: true as const, registrations }),
    (error: unknown) => {
      logError("My registrations failed to load", error, { accountId: account.id });
      return { ok: false as const, registrations: [] as AttendeeRegistrationSummary[] };
    },
  );
  const registrations = loaded.registrations;
  const cancellations = new Map(
    await Promise.all(registrations.map(async (registration) => [registration.id, await cancellationFor(registration, editable)] as const)),
  );

  // Merchandise by card (#147): only the person's own session, and only where the event turned it on.
  const merchandiseOpen = new Set(
    (await Promise.all(registrations.map(async (registration) => (
      editable && await merchandiseCardAvailable(registration.id).catch(() => false) ? registration.id : null
    )))).filter(Boolean),
  );

  const { upcoming, past, cancelled } = splitRegistrationHistory(registrations);
  const counts: Record<HistoryFilter, number> = {
    all: upcoming.length + past.length + cancelled.length,
    upcoming: upcoming.length,
    past: past.length,
    cancelled: cancelled.length,
  };
  const showUpcoming = filter === "all" || filter === "upcoming";
  const showHistory = filter !== "upcoming";
  const shownPast = filter === "all" || filter === "past" ? past : [];
  const shownCancelled = filter === "all" || filter === "cancelled" ? cancelled : [];
  const historyCount = shownPast.length + shownCancelled.length;
  // History opens by itself when it is what was asked for or the only thing there; otherwise it stays folded with its counts showing.
  const historyOpen = filter !== "all" || upcoming.length === 0;
  const noRegistrations = loaded.ok && counts.all === 0;
  const filteredEmpty = loaded.ok && counts.all > 0 && counts[filter] === 0;
  // One filled primary per screen: the first card's View registration, else Find events / Try again in the empty states.
  // Only a card with a View registration link can carry the fill (a waitlisted or cancelled record has no hub page).
  const firstCardId = [...(showUpcoming ? upcoming : []), ...(historyOpen ? [...shownPast, ...shownCancelled] : [])].find((registration) => registrationViewLink(registration))?.id;

  const card = (registration: AttendeeRegistrationSummary, level: 3 | 4) => (
    <AccountRegistrationCard
      key={registration.id}
      registration={registration}
      primary={registration.id === firstCardId}
      headingLevel={level}
      showPeople
      language={language}
    >
      <CardActions
        registration={registration}
        editable={editable}
        cancellation={cancellations.get(registration.id) ?? null}
        merchandise={merchandiseOpen.has(registration.id)}
        headingLevel={level === 3 ? 4 : 5}
        nonce={nonce}
        language={language}
      />
    </AccountRegistrationCard>
  );

  return (
    <PageLanguage language={language}>
      <AccountPageBanner label={t("home.bannerLabel")} tabsLang={english} title={t("regs.title")}>
        <p>
          {rich(messageTemplate(language, "regs.registeredWith"), { email: <strong translate="no">{account.verifiedEmail}</strong> })}
        </p>
      </AccountPageBanner>

      <div className="attendee-ov-layout">
        <div className="attendee-ov-main">
          <LanguageSwitch offered={offered} />
          {!loaded.ok ? (
            <div className="attendee-ov-notice" role="alert">
              <CircleAlert size={20} aria-hidden="true" />
              <div>
                <strong>{t("regs.loadFailed")}</strong>
                <p>{t("regs.loadFailedHelp")}</p>
                <a className="primary-button attendee-ov-retry" href="/account/registrations">{t("common.tryAgain")}</a>
              </div>
            </div>
          ) : noRegistrations ? (
            <section className="attendee-ov-empty" aria-labelledby="attendee-reg-none">
              <Inbox size={22} aria-hidden="true" />
              <div>
                <h2 id="attendee-reg-none">{t("regs.noneTitle")}</h2>
                <p>
                  {rich(messageTemplate(language, "regs.noneHelp"), { email: <span translate="no">{account.verifiedEmail}</span> })}
                </p>
                <p className="attendee-ov-empty-links">
                  <Link className="primary-button" href="/events">{t("regs.findEvents")}</Link>
                  <Link className="empty-state-link" href="/recover-registration">{t("regs.findOtherEmail")}</Link>
                </p>
              </div>
            </section>
          ) : (
            <>
              <nav className="attendee-reg-filters" aria-label={t("regs.filtersLabel")}>
                <ul>
                  {(Object.keys(filterLabels) as HistoryFilter[]).map((key) => (
                    <li key={key}>
                      <Link
                        aria-current={key === filter ? "true" : undefined}
                        href={key === "all" ? "/account/registrations" : `/account/registrations?show=${key}`}
                      >
                        {t(filterLabels[key])} <span className="count-badge">({counts[key]})</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>

              {filteredEmpty && filter !== "all" && (
                <div className="attendee-ov-empty" role="status">
                  <Inbox size={22} aria-hidden="true" />
                  <div>
                    <h2>{t(filterEmptyTitle[filter])}</h2>
                    <p>{t("regs.noneFit", { count: counts.all })}</p>
                    <p className="attendee-ov-empty-links">
                      <Link className="secondary-button" href="/account/registrations">{t("regs.showAll")}</Link>
                    </p>
                  </div>
                </div>
              )}

              {showUpcoming && !filteredEmpty && (
                <section aria-labelledby="attendee-reg-upcoming">
                  <PortalSectionHeading
                    eyebrow={t("regs.eyebrow")}
                    id="attendee-reg-upcoming"
                    title={<>{t("regs.upcomingActive")} <span className="attendee-reg-count">({upcoming.length})</span></>}
                  />
                  {upcoming.length > 0 ? (
                    <ul className="attendee-ov-cards">{upcoming.map((registration) => card(registration, 3))}</ul>
                  ) : (
                    <div className="attendee-ov-empty">
                      <Inbox size={22} aria-hidden="true" />
                      <div>
                        <h3>{t("regs.nothingComing")}</h3>
                        <p>{t("regs.nothingComingHelp")}</p>
                        <p className="attendee-ov-empty-links">
                          <Link className="secondary-button" href="/events">{t("regs.findEvents")}</Link>
                        </p>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {showHistory && historyCount > 0 && (
                <section aria-label={t("regs.pastCancelledLabel")}>
                  <details className="attendee-reg-history" open={historyOpen}>
                    <summary>
                      <span className="attendee-reg-history-title">
                        {t("regs.pastCancelled")} <span className="attendee-reg-count">({historyCount})</span>
                      </span>
                      <span className="attendee-reg-history-status">
                        {[
                          shownPast.length > 0 ? t("regs.pastCount", { count: shownPast.length }) : null,
                          shownCancelled.length > 0 ? t("regs.cancelledCount", { count: shownCancelled.length }) : null,
                        ].filter(Boolean).join(" · ")}
                      </span>
                    </summary>
                    <div className="attendee-reg-history-body">
                      {shownPast.length > 0 && (
                        <section aria-labelledby="attendee-reg-past">
                          <h3 className="attendee-reg-group" id="attendee-reg-past">{t("regs.past")} <span className="attendee-reg-count">({shownPast.length})</span></h3>
                          <ul className="attendee-ov-cards">{shownPast.map((registration) => card(registration, 4))}</ul>
                        </section>
                      )}
                      {shownCancelled.length > 0 && (
                        <section aria-labelledby="attendee-reg-cancelled">
                          <h3 className="attendee-reg-group" id="attendee-reg-cancelled">{t("regs.cancelled")} <span className="attendee-reg-count">({shownCancelled.length})</span></h3>
                          <ul className="attendee-ov-cards">{shownCancelled.map((registration) => card(registration, 4))}</ul>
                        </section>
                      )}
                    </div>
                  </details>
                </section>
              )}
            </>
          )}
        </div>

        <aside className="attendee-ov-side" aria-label={t("regs.sideLabel")}>
          {/* Icon then a single block: this card is a flex row, and two loose
            * paragraphs would sit side by side rather than stack. */}
          <section className="public-manage-security-note">
            <ShieldCheck size={20} aria-hidden="true" />
            <div>
              <strong>{t("regs.whyTitle")}</strong>
              <p lang={english}>
                This account reaches every registration whose contact email is your verified
                address, and nothing else. It is never matched on your name.
              </p>
            </div>
          </section>
          <section className="public-manage-card account-overview-card">
            <p className="public-registration-eyebrow"><CircleHelp size={15} aria-hidden="true" /> {t("regs.helpEyebrow")}</p>
            <h2>{t("regs.changeTitle")}</h2>
            <p className="field-help" lang={english}>
              Contact details can be updated with a fresh emailed code. Changes to attendance, rooms,
              activities, or transfers go through the event team. A cancellation is a request the event
              team reviews; sending one does not cancel or refund anything.
            </p>
            <Link className="secondary-button account-overview-link" href="/recover-registration">
              {t("regs.findOtherEmail")} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </section>
        </aside>
      </div>
    </PageLanguage>
  );
}
