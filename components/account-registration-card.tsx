import type { ReactNode } from "react";
import { NavigationLink as Link } from "@/components/navigation-link";
import { ArrowRight, CalendarDays, MapPin } from "lucide-react";
import { eventCardDates, registrationAnchorId, registrationMoneySummary, registrationStateLabel, registrationViewLink } from "@/modules/attendee-accounts/registration-card";
import type { AttendeeRegistrationSummary } from "@/modules/attendee-accounts/registrations-repository";
import { sharedStatus } from "@/modules/i18n/status-words";
import { uiWordsFor } from "@/modules/i18n/ui-words";
import { formatDate, translator, type Language, type Translate } from "@/modules/i18n/translate";

/** A waitlisted record has asked for places, not taken them, so it never says "registered" (#1111). */
function peopleLabel(t: Translate, people: number, waitlisted: boolean) {
  return t(waitlisted ? "card.requested" : "card.registered", { count: people });
}

/** The card's date tile and range. English is `eventCardDates`; Spanish is drawn with `Intl` (#2057). */
function cardDates(language: Language, event: { startsAt: string; endsAt: string; timezone: string }) {
  if (language === "en") return eventCardDates(event);
  const zone = { timeZone: event.timezone };
  const start = new Date(event.startsAt);
  return {
    month: formatDate(language, start, { month: "short", ...zone }),
    day: formatDate(language, start, { day: "numeric", ...zone }),
    range: new Intl.DateTimeFormat("es-US", { month: "short", day: "numeric", year: "numeric", ...zone }).formatRange(start, new Date(event.endsAt)),
  };
}

/** The shared `.status-chip` color for each status tone of a registration card. */
const REGISTRATION_STATUS_CHIP_TONE = { neutral: "neutral", positive: "green", waiting: "purple", cancelled: "coral" } as const;

export type AccountRegistrationCardData = Pick<
  AttendeeRegistrationSummary,
  | "id" | "confirmationCode" | "lifecycle" | "status" | "event" | "attendeeNames" | "balanceCents" | "totalCents"
  | "paidCents" | "grossPaidCents" | "refundedCents" | "payment" | "churchBilling" | "groupBilling"
>;

/**
 * One registration on the account Overview (#1175): the event, when and where, the registration's state in words,
 * its money meaning and one next action. The action is View registration, which enters the existing event hub; this
 * card adds no new authority and offers no payment link of its own. `primary` fills the button (one per screen).
 */
export function AccountRegistrationCard({
  registration,
  primary,
  headingLevel = 3,
  showPeople = false,
  viewFallback = false,
  language = "en",
  children,
}: {
  registration: AccountRegistrationCardData;
  primary: boolean;
  /** 3 on the Overview; 4 where the card sits under a group heading (My registrations history). */
  headingLevel?: 3 | 4;
  /** Name the included people (My registrations); the Overview only counts them. */
  showPeople?: boolean;
  /**
   * The Overview only: a record with no hub page (waitlisted) still needs somewhere to go, so it links to its own card on
   * My registrations. My registrations leaves this off, where that record's details are already inline.
   */
  viewFallback?: boolean;
  /** The page's language (#2057). Status and money labels are translated; payment sentences stay English. */
  language?: Language;
  /** Contextual secondary actions, below the money block (My registrations, #1176). */
  children?: ReactNode;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h4";
  const t = translator(language);
  const english = language === "es" ? "en" : undefined;
  const words = uiWordsFor(language);
  const word = (text: string) => sharedStatus(words, text) ?? <span lang="en">{text}</span>;
  const dates = cardDates(language, registration.event);
  const money = registrationMoneySummary(registration);
  const people = registration.attendeeNames.length;
  const hubView = registrationViewLink(registration);
  const view = hubView
    ? { href: hubView.href, label: t("card.view") }
    : viewFallback ? { href: `/account/registrations#${registrationAnchorId(registration.id)}`, label: t("card.viewInList") } : null;
  const headingId = `registration-card-${registration.id}`;
  return (
    <li id={registrationAnchorId(registration.id)}>
      <article className="attendee-ov-card" aria-labelledby={headingId}>
        <div className="attendee-ov-card-top">
          <div className="attendee-ov-date" aria-hidden="true">
            <span>{dates.month}</span>
            <strong>{dates.day}</strong>
          </div>
          <div className="attendee-ov-card-title">
            <Heading id={headingId} translate="no">{registration.event.name}</Heading>
            <span className={`status-chip ${REGISTRATION_STATUS_CHIP_TONE[registration.status.tone]}`}>
              {word(registrationStateLabel(registration))}
            </span>
          </div>
        </div>
        <ul className="attendee-ov-facts">
          <li><CalendarDays size={16} aria-hidden="true" /> <span>{dates.range}</span></li>
          <li><MapPin size={16} aria-hidden="true" /> <span lang={registration.event.location ? english : undefined}>{registration.event.location ?? t("card.locationSoon")}</span></li>
        </ul>
        <p className="attendee-ov-meta">
          <span>{t("card.registration")} <span translate="no">#{registration.confirmationCode}</span></span>
          {people > 0 && <span>{peopleLabel(t, people, registration.lifecycle === "WAITLISTED")}</span>}
        </p>
        {showPeople && people > 0 && (
          <p className="attendee-ov-people"><span className="attendee-ov-people-label">{t("card.included")} </span><span translate="no">{registration.attendeeNames.join(", ")}</span></p>
        )}
        <div className={`attendee-ov-money attendee-ov-money-${money.tone}`}>
          <div>
            <p className="attendee-ov-money-headline">{word(money.headline)}</p>
            {money.detail && <p className="attendee-ov-money-detail" lang={english}>{money.detail}</p>}
          </div>
          {view && (
            <Link className={`${primary ? "primary-button" : "secondary-button"} attendee-ov-action`} href={view.href}>
              {view.label}<span className="sr-only">{t("regs.forEvent", { event: registration.event.name })}</span> <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}
        </div>
        {children}
      </article>
    </li>
  );
}
