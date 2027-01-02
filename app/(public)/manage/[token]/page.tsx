import { formatCents } from "@/modules/payments/format-cents";
import type { Metadata } from "next";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import {
  CalendarDays,
  CircleDollarSign,
  CircleHelp,
  Clock3,
  ExternalLink,
  LockKeyhole,
  MapPin,
  ReceiptText,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { MerchandiseCardPurchase } from "@/components/merchandise-card-purchase";
import { merchandiseCardAvailable } from "@/modules/merchandise/card-payments";
import { BrandLink } from "@/components/brand-link";
import overpaidStyles from "./overpaid-notice.module.css";
import { PhotoPermissionPanel } from "@/components/photo-permission-panel";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { accountPromptVisible } from "@/modules/forms/account-prompt";
import { RegistrationAccountPrompt } from "@/components/registration-account-prompt";
import { EventRefundPolicy } from "@/components/event-refund-policy";
import { PublicAttendeePasses } from "@/components/public-attendee-passes";
import { PublicAttendeeGroups } from "@/components/public-attendee-groups";
import { loadCurrentGroups } from "@/modules/attendee-groups/repository";
import { getSelfChoiceView } from "@/modules/attendee-groups/self-choice";
import { PublicGroupChoice } from "@/components/public-group-choice";
import { OnlineSessionsCard } from "@/components/online-sessions-card";
import { loadAttendeeOnlineViewSafely } from "@/modules/online-sessions/attendee-view";
import { PublicRegistrationContactForm } from "@/components/public-registration-contact-form";
import { PublicShirtSizeConfirmation } from "@/components/public-shirt-size-confirmation";
import { AttendeeRegistrationAnswersForm } from "@/components/attendee-registration-answers-form";
import { PublicSquarePayment } from "@/components/public-square-payment";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";
import { getRequestNonce } from "@/modules/security/request-nonce";
import { PerPersonPriceNotice } from "@/components/per-person-price-notice";
import { ClubClassPicker } from "@/components/club-class-picker";
import { GroupRegistrationEditor } from "@/components/group-registration-editor";
import { formatCalendarDate } from "@/modules/club-registrations/domain";
import { getGroupRegistrationWorkspace } from "@/modules/group-registrations/repository";
import { walletProvidersForRegistration } from "@/modules/wallet/issue";
import { authorizeRegistrationAccessToken, resolveRegistrationAccessToken } from "@/modules/public-access/repository";
import { getRegistrationResponsibleAdultView } from "@/modules/guardian-authority/repository";
import { PublicRegistrationFiles } from "@/components/public-registration-files";
import { PublicSessionSignup } from "@/components/public-session-signup";
import { getRegistrantSessionView } from "@/modules/event-sessions/signups";
import { getRegistrantUploadFields } from "@/modules/form-uploads/registrant";
import { PublicResponsibleAdult } from "@/components/public-responsible-adult";
import { PublicLodgingPreferences } from "@/components/public-lodging-preferences";
import { getRegistrantLodgingView } from "@/modules/lodging/preferences-service";
import { PublicLodgingAssignment } from "@/components/public-lodging-assignment";
import { getRegistrantAssignmentView } from "@/modules/lodging/assignment-view";
import { getRegistrantWaitlistView } from "@/modules/lodging/waitlist-service";
import { CancellationRequestPanel } from "@/components/cancellation-request-panel";
import { getRegistrantRequestView } from "@/modules/cancellation-requests/repository";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { formatPersonName } from "@/lib/person-name";
import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE } from "@/modules/events/archived-read-only";
import styles from "./archived-notice.module.css";
import { sharedStatus } from "@/modules/i18n/status-words";
import { uiWordsFor } from "@/modules/i18n/ui-words";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { formatDate, translator, type Language } from "@/modules/i18n/translate";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("manage.title"),
    description: t("manage.description", { shortName: branding.shortName }),
    robots: {
      index: false,
      follow: false,
      nocache: true,
    },
  };
}

type PublicManagePageProps = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function submittedLabel(
  submittedAt: string | null,
  timeZone: string,
  language: Language,
) {
  if (!submittedAt) return translator(language)("manage.notYet");
  return formatInTimeZone(submittedAt, timeZone, { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, language === "es" ? "es-US" : "en-US");
}

function expiryLabel(expiresAt: string) {
  return formatDate("en", new Date(expiresAt), { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export default async function PublicManagePage({
  params,
  searchParams,
}: PublicManagePageProps) {
  await connection();
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  // Server words, payment and consent wording, staff content and the panels not translated yet stay English (#2057).
  const english = language === "es" ? "en" : undefined;
  const words = uiWordsFor(language);
  /** A status or money word, translated when there is a line for it. */
  const word = (text: string) => sharedStatus(words, text) ?? <span lang="en">{text}</span>;
  const { token } = await params;
  const nonce = await getRequestNonce();
  const contact = brandingContactLink(await loadBranding());
  // A balance reminder links here with `?pay=balance` (#415): it opens the pay page on the whole balance rather than
  // on the deposit the registrant chose on the form.
  const { pay } = await searchParams;
  const initialPaymentKind = pay === "balance" ? "BALANCE" : undefined;
  const view = await resolveRegistrationAccessToken(token);
  if (!view) notFound();
  // Someone already signed in has an account; the optional-account offer is for signed-out visitors (#854).
  const { account: signedInAccount } = await getCurrentAttendee();
  // A "Group" registration (#650) can be reopened by its contact from this page.
  const group = view.isGroup ? await getGroupRegistrationWorkspace(token) : null;
  // Minors on this registration and who is responsible for them (#131): the registrant can change it here.
  const responsibleAdultAccess = !view.isGroup && (
    view.registration.status === "SUBMITTED"
    || view.registration.status === "CONFIRMED"
    || view.registration.status === "WAITLISTED"
  ) ? await authorizeRegistrationAccessToken(token) : null;
  const responsibleAdults = responsibleAdultAccess ? await getRegistrationResponsibleAdultView(responsibleAdultAccess.registrationId) : null;
  // Lodging preferences (#199): only where the event collects them, for an active individual registration.
  const lodging = responsibleAdultAccess && (view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED")
    ? await getRegistrantLodgingView({ eventId: responsibleAdultAccess.eventId, registrationId: responsibleAdultAccess.registrationId })
    : null;
  // Room assignments (#200): shown only after staff publish them for the event, and the lodging waitlist.
  const lodgingActive = responsibleAdultAccess && (view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED");
  const lodgingAssignments = lodgingActive
    ? await getRegistrantAssignmentView({ eventId: responsibleAdultAccess.eventId, registrationId: responsibleAdultAccess.registrationId }).catch(() => null)
    : null;
  const lodgingWaitlist = lodgingActive
    ? await getRegistrantWaitlistView({ eventId: responsibleAdultAccess.eventId, registrationId: responsibleAdultAccess.registrationId }).catch(() => null)
    : null;
  // Cancellation requests (#170): offered for a registration the contact pays for, and always shown when one exists so a
  // request can be followed or withdrawn. A failure here must not take the page down.
  const cancellationAccess = !view.isGroup && !view.isClub && !view.perPerson ? await authorizeRegistrationAccessToken(token) : null;
  const cancellationView = cancellationAccess
    ? await getRegistrantRequestView({ registrationId: cancellationAccess.registrationId, eventId: cancellationAccess.eventId }).catch(() => null)
    : null;
  // File questions of the registration's form (#151). A failure here must not take the page down.
  const uploadAccess = !view.isGroup && !view.isClub ? await authorizeRegistrationAccessToken(token) : null;
  const uploadFields = uploadAccess
    ? await getRegistrantUploadFields({ registrationId: uploadAccess.registrationId, eventId: uploadAccess.eventId }).catch(() => [])
    : [];
  // Session sign-up (#207), for an active registration: choices while sign-up is open, and held times read-only after.
  // A failure must not take the page down.
  const sessionAccess = !view.isClub && (view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED")
    ? await authorizeRegistrationAccessToken(token)
    : null;
  const sessionView = sessionAccess
    ? await getRegistrantSessionView({ registrationId: sessionAccess.registrationId, eventId: sessionAccess.eventId }).catch(() => null)
    : null;
  // Attendee groups (#89): this registration's people only, and only group types staff marked not private. A failure must
  // not take the page down.
  const groupAccess = view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED"
    ? await authorizeRegistrationAccessToken(token)
    : null;
  const attendeeGroups = groupAccess
    ? [...await loadCurrentGroups(groupAccess.eventId, { registrationId: groupAccess.registrationId }).catch(() => new Map())]
    : [];
  const groupChoices = groupAccess
    ? await getSelfChoiceView({ eventId: groupAccess.eventId, registrationId: groupAccess.registrationId }).catch(() => [])
    : [];
  const attendeePassesAvailable = (
    view.registration.status === "SUBMITTED"
    || view.registration.status === "CONFIRMED"
  ) && view.event.attendeePassesAvailable;
  // Optional Apple and Google Wallet buttons (#267), only where the event offers them.
  const walletAccess = attendeePassesAvailable ? await authorizeRegistrationAccessToken(token) : null;
  const walletProviders = walletAccess ? await walletProvidersForRegistration(walletAccess.registrationId) : [];

  // Merchandise by card (#147): only where the event turned it on; a failure here must not take the page down.
  const merchandiseAccess = !view.isGroup && !view.isClub ? await authorizeRegistrationAccessToken(token) : null;
  const merchandiseOpen = merchandiseAccess ? await merchandiseCardAvailable(merchandiseAccess.registrationId).catch(() => false) : false;

  // Online sessions (#86): for a Submitted or Confirmed registration only, when the module is on for a published event.
  const onlineAccess = view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED"
    ? await authorizeRegistrationAccessToken(token)
    : null;
  const onlineView = onlineAccess ? await loadAttendeeOnlineViewSafely({ eventId: onlineAccess.eventId }) : null;

  return (
    <PageLanguage language={language}>
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            {t("manage.privateLink")}
          </span>
        </div>
      </header>

      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow">{t("manage.confirmationEyebrow")}</p>
          <h1>{view.event.name}</h1>
          <p>
            {t("manage.confirmation")} <strong translate="no">{view.registration.confirmationCode}</strong>
          </p>
        </div>
        <div className={`public-manage-status public-manage-status-${view.registration.statusTone}`}>
          <ShieldCheck size={22} aria-hidden="true" />
          <span>
            <small>{t("manage.currentStatus")}</small>
            <strong>{word(view.registration.statusLabel)}</strong>
          </span>
        </div>
      </section>

      <div className="public-manage-layout">
        <div className="public-manage-main">
          <LanguageSwitch offered={offered} />
          {view.readOnly && (
            <p className={styles.archivedNotice} lang={english}>{EVENT_ARCHIVED_SELF_SERVICE_MESSAGE}</p>
          )}

          <section className={`public-manage-status-card public-manage-tone-${view.registration.statusTone}`}>
            <span><ShieldCheck size={22} aria-hidden="true" /></span>
            <div>
              <p className="public-registration-eyebrow">{t("manage.registrationStatus")}</p>
              <h2>{word(view.registration.statusLabel)}</h2>
              <p lang={english}>{view.registration.statusDetail}</p>
            </div>
          </section>

          <section className="public-manage-card">
            <div className="public-manage-card-heading">
              <p className="public-registration-eyebrow">{t("manage.eventDetails")}</p>
              <h2>{t("manage.glance")}</h2>
            </div>
            <dl className="public-manage-event-grid">
              <div>
                <dt><CalendarDays size={17} aria-hidden="true" /> {t("manage.dates")}</dt>
                <dd lang={english}>{view.event.dateLabel}</dd>
              </div>
              <div>
                <dt><Clock3 size={17} aria-hidden="true" /> {t("manage.schedule")}</dt>
                <dd lang={english}>{view.event.timeLabel}</dd>
              </div>
              <div>
                <dt><MapPin size={17} aria-hidden="true" /> {t("manage.location")}</dt>
                <dd lang={view.event.location ? english : undefined}>{view.event.location ?? t("card.locationSoon")}</dd>
              </div>
              <div>
                <dt><ReceiptText size={17} aria-hidden="true" /> {t("manage.submitted")}</dt>
                <dd>{submittedLabel(view.registration.submittedAt, view.event.timezone, language)}</dd>
              </div>
            </dl>
            {view.event.detailsUrl && (
              <a
                className="public-manage-inline-link"
                href={view.event.detailsUrl}
                rel="noreferrer"
              >
                {t("manage.fullDetails")} <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
          </section>

          <section className="public-manage-card">
            <div className="public-manage-card-heading public-manage-heading-with-count">
              <div>
                <p className="public-registration-eyebrow">{t("manage.roster")}</p>
                <h2>{t("manage.people")}</h2>
              </div>
              <strong>{view.attendees.length}</strong>
            </div>
            {view.attendees.length > 0 ? (
              <ul className="public-manage-attendees">
                {view.attendees.map((attendee, index) => (
                  <li key={`${attendee.name}-${index}`}>
                    <span><UsersRound size={17} aria-hidden="true" /></span>
                    <div>
                      <small>{t("manage.attendee", { number: index + 1 })}</small>
                      <strong translate="no">{attendee.name}</strong>
                      {view.event.shirtSizesAvailable && (
                        <em>
                          {t("manage.shirt", { size: attendee.shirtSize ?? t("manage.notSelected") })}
                        </em>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="public-manage-empty">
                {t("manage.noRoster")}
              </p>
            )}
            <div className="public-manage-readonly-note">
              {!view.readOnly && view.event.shirtSizesAvailable && (
                <>{t("manage.shirtsBelow")} </>
              )}
              {view.answerEditing.enabled
                ? `${t("manage.choicesBelow")} `
                : ""}
              {t("manage.staffManaged")}
            </div>
          </section>

          {attendeeGroups.length > 0 && <PublicAttendeeGroups language={language} people={attendeeGroups} />}

          {groupChoices.length > 0 && <PublicGroupChoice initialView={groupChoices} token={token} />}

          {group && (
            <section className="public-manage-card" aria-labelledby="group-registration-title">
              <div className="public-manage-card-heading">
                <p className="public-registration-eyebrow">{t("manage.groupEyebrow")}</p>
                <h2 id="group-registration-title">{t("manage.yourGroup")}</h2>
              </div>
              <dl className="public-manage-event-grid">
                {group.registration.location && (
                  <div>
                    <dt><MapPin size={17} aria-hidden="true" /> {t("manage.registeredAt")}</dt>
                    <dd translate="no">{group.registration.location.name}</dd>
                  </div>
                )}
                <div lang={english}>
                  <dt><CircleDollarSign size={17} aria-hidden="true" /> <span lang={language}>{t("manage.estimatedTotal")}</span></dt>
                  <dd translate="no">{formatCents(group.billing.estimate.totalCents)}</dd>
                </div>
              </dl>
              <p lang={english}>
                <strong>{group.billing.notice}</strong> No payment is due online. The total is an estimate from
                the price of each person{group.billing.estimate.perPersonCents !== null ? ` (${formatCents(group.billing.estimate.perPersonCents)} each)` : ""}.
              </p>
              {group.event.registrationClosesOn && group.event.edit.open && (
                <p className="field-help">{t("manage.groupUntil", { date: language === "es" ? formatDate(language, new Date(`${group.event.registrationClosesOn}T12:00:00Z`), { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : formatCalendarDate(group.event.registrationClosesOn) })}</p>
              )}
              {group.experience && (
                <EnglishContent language={language}><GroupRegistrationEditor token={token} workspace={{ ...group, experience: group.experience }} /></EnglishContent>
              )}
              {!group.experience && !view.readOnly && <p className="field-help">{t("manage.groupNoEdit")}</p>}
            </section>
          )}

          {group?.classes && group.classes.offerings.length > 0 && (
            <EnglishContent language={language}>
            <ClubClassPicker
              endpoint={`/api/public/manage/${encodeURIComponent(token)}/group/classes`}
              initialWorkspace={group.classes}
              noun="group"
            />
            </EnglishContent>
          )}

          {!view.readOnly && view.event.shirtSizesAvailable && view.attendees.length > 0 && (
            view.registration.status === "SUBMITTED"
            || view.registration.status === "CONFIRMED"
            || view.registration.status === "WAITLISTED"
          ) && (
            <PublicShirtSizeConfirmation
              attendees={view.attendees}
              token={token}
            />
          )}

          {lodging?.enabled && <EnglishContent language={language}><PublicLodgingPreferences token={token} initialView={lodging} /></EnglishContent>}

          {lodgingAssignments && lodgingWaitlist && <EnglishContent language={language}><PublicLodgingAssignment token={token} initialAssignments={lodgingAssignments} initialWaitlist={lodgingWaitlist} lodging={lodging} readOnly={view.readOnly} /></EnglishContent>}

          {responsibleAdults && <EnglishContent language={language}><PublicResponsibleAdult token={token} view={responsibleAdults} readOnly={responsibleAdultAccess?.attendeeEditPolicy === "VERIFY_EVERY_EDIT"} archived={view.readOnly} /></EnglishContent>}

          <EnglishContent language={language}><PhotoPermissionPanel endpoint={`/api/public/manage/${encodeURIComponent(token)}/photo-permission`} /></EnglishContent>

          {view.answerEditing.fields.length > 0 && (
            <section className="public-manage-card" lang={english}>
              <AttendeeRegistrationAnswersForm
                answerEndpoint={`/api/public/manage/${encodeURIComponent(token)}/answers`}
                description={view.answerEditing.reason}
                readOnly={!view.answerEditing.enabled}
                fields={view.answerEditing.fields}
                initialAttendees={view.answerEditing.attendees}
                initialExpectedUpdatedAt={view.answerEditing.expectedUpdatedAt}
              />
            </section>
          )}

          {sessionView && <PublicSessionSignup token={token} initialView={sessionView} />}

          {uploadFields.length > 0 && <PublicRegistrationFiles token={token} initialFields={uploadFields} readOnly={view.readOnly} />}

          {attendeePassesAvailable && (
            <PublicAttendeePasses
              attendees={view.attendees}
              confirmationCode={view.registration.confirmationCode}
              token={token}
              walletProviders={walletProviders}
            />
          )}

          {onlineView && <OnlineSessionsCard endpointBase={`/api/public/manage/${encodeURIComponent(token)}/online-sessions`} view={onlineView} />}

          <section className="public-manage-card public-manage-payment-card">
            <div className="public-manage-card-heading">
              <p className="public-registration-eyebrow">{t("manage.paymentSummary")}</p>
              <h2>{word(view.payment.label)}</h2>
              <p lang={english}>{view.payment.detail}</p>
            </div>
            {/* A form's own billing wording is already the line above; show the price block only when it adds something. */}
            {view.perPerson && view.perPerson.notice !== view.payment.detail && <EnglishContent language={language}><PerPersonPriceNotice price={view.perPerson} className="public-manage-order-breakdown" /></EnglishContent>}
            {view.order && view.order.discountAmountCents > 0 && (
              <div className="public-manage-order-breakdown">
                <p className="public-registration-eyebrow">{t("manage.savedOrder")}</p>
                {view.order.lineItems.map((item, index) => (
                  <div key={`${item.label}-${index}`} lang={english}>
                    <span>{item.label}{item.pricingLabel && <small>{item.pricingLabel}</small>}</span>
                    <strong translate="no">{formatCents(item.amountCents)}</strong>
                  </div>
                ))}
                <div>
                  <span>{t("manage.subtotal")}</span>
                  <strong translate="no">{formatCents(view.order.preDiscountSubtotalCents)}</strong>
                </div>
                <div className="is-discount">
                  <span>{t("manage.promoCode")} <span translate="no">{view.order.promoCode}</span></span>
                  <strong translate="no">−{formatCents(view.order.discountAmountCents)}</strong>
                </div>
                <div>
                  <span>{t("manage.discounted")}</span>
                  <strong translate="no">{formatCents(view.order.subtotalCents)}</strong>
                </div>
                {view.order.processingFeeCents > 0 && (
                  <div>
                    <span>{t("manage.cardProcessing")}</span>
                    <strong translate="no">{formatCents(view.order.processingFeeCents)}</strong>
                  </div>
                )}
              </div>
            )}
            {view.payment.totalCents !== null && view.payment.paidCents !== null && view.payment.refundedCents !== null && view.payment.amountDueCents !== null && (
            <dl className="public-manage-payment-grid">
              <div>
                <dt>{t("manage.total")}</dt>
                <dd translate="no">{formatCents(view.payment.totalCents)}</dd>
              </div>
              <div>
                <dt lang={english}>Successful payments, net of refunds</dt>
                <dd translate="no">{formatCents(view.payment.paidCents)}</dd>
              </div>
              {view.payment.refundedCents > 0 && (
                <div>
                  <dt lang={english}>Refunds recorded</dt>
                  <dd translate="no">{formatCents(view.payment.refundedCents)}</dd>
                </div>
              )}
              <div className="is-due">
                <dt>{t("manage.amountDue")}</dt>
                <dd translate="no">{formatCents(view.payment.amountDueCents)}</dd>
              </div>
            </dl>
            )}
            {view.payment.totalCents !== null && view.payment.paidCents !== null && view.payment.paidCents > view.payment.totalCents && (
              <p className={overpaidStyles.overpaid}>You have paid <span translate="no">{formatCents(view.payment.paidCents - view.payment.totalCents)}</span> more than the total. Contact the event team.</p>
            )}
            {/* Only for an active registration, like the confirmation email: not waitlisted or cancelled. */}
            {(view.registration.status === "SUBMITTED" || view.registration.status === "CONFIRMED") && (
              <EnglishContent language={language}><EventRefundPolicy policy={view.event.refundPolicy} headingLevel={3} /></EnglishContent>
            )}
            {/* Only when online payment is offered (#1405): the summary above says "pay below" only then. */}
            {!view.perPerson && !view.isGroup && view.payment.paymentPanelShown && <EnglishContent language={language}><PublicSquarePayment token={token} initialKind={initialPaymentKind} nonce={nonce} /></EnglishContent>}
          </section>

          {merchandiseOpen && (
            <section className="public-manage-card" aria-labelledby="manage-merchandise-title">
              <div className="public-manage-card-heading">
                <p className="public-registration-eyebrow">{t("manage.merchandise")}</p>
                <h2 id="manage-merchandise-title">{t("manage.shop")}</h2>
              </div>
              <EnglishContent language={language}><MerchandiseCardPurchase endpoint={`/api/public/manage/${encodeURIComponent(token)}/merchandise`} nonce={nonce} /></EnglishContent>
            </section>
          )}

          {cancellationView && (cancellationView.available || cancellationView.requests.length > 0) && (
            <EnglishContent language={language}>
            <CancellationRequestPanel
              endpoint={`/api/public/manage/${encodeURIComponent(token)}/cancellation`}
              initialView={cancellationView}
            />
            </EnglishContent>
          )}
        </div>

        <aside className="public-manage-side">
          {view.readOnly ? (
            <section className="public-manage-card" aria-labelledby="manage-contact-title">
              <p className="public-registration-eyebrow">{t("manage.contactEyebrow")}</p>
              <h2 id="manage-contact-title">{t("manage.onFile")}</h2>
              <p translate="no">
                {formatPersonName(view.contact)}
                <br />
                {view.contact.email}
                <br />
                {view.contact.phone}
              </p>
            </section>
          ) : (
            <PublicRegistrationContactForm
              initialContact={view.contact}
              token={token}
            />
          )}

          <section className="public-manage-help-card">
            <span><CircleHelp size={23} aria-hidden="true" /></span>
            <p className="public-registration-eyebrow">{view.readOnly ? t("manage.questions") : t("manage.differentChange")}</p>
            <h2>{t("manage.contactTeam")}</h2>
            {!view.readOnly && (
              <p>
                {t("manage.teamHelp")}
              </p>
            )}
            {view.event.supportContact && (
              <strong>{view.event.supportContact}</strong>
            )}
            {contact && (
              <a href={contact.href} rel="noreferrer">
                {english ? <span lang={english}>{contact.label}</span> : contact.label} <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
          </section>

          {accountPromptVisible({ signedIn: Boolean(signedInAccount), clubRegistration: view.isClub }) && (
            <RegistrationAccountPrompt
              email={view.contact.email}
              embedded={false}
              returnTo={`/manage/${token}`}
            />
          )}

          <section className="public-manage-security-note">
            <CircleDollarSign size={20} aria-hidden="true" />
            <div>
              <strong lang={english}>Keep this link private</strong>
              <p lang={english}>
                Anyone with this link can view this registration{view.readOnly ? "" : <> and update its
                contact details{group ? ", people, locations, and classes" : ""}</>}. It expires {expiryLabel(view.access.expiresAt)}.
              </p>
            </div>
          </section>
        </aside>
      </div>
    </main>
    </PageLanguage>
  );
}
