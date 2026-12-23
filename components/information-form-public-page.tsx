import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BrandLink } from "@/components/brand-link";
import { InformationFormFillIn } from "@/components/information-form-fill-in";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInPathFor, twoStepPathFor } from "@/modules/attendee-accounts/return-destination";
import { isArchivedPublicEventSlug } from "@/modules/events/public-repository";
import { publicInformationFormKey, publicInformationFormPath, resolvePublicInformationForm, type PublicInformationFormTarget } from "@/modules/information-forms/public";
import { checkInformationFormClientRateLimit, checkInformationFormRateLimit } from "@/modules/rate-limit/service";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { debriefFormAccess, hasAnsweredDebrief } from "@/modules/event-debriefs/access";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="public-registration-page public-manage-page information-form-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      {children}
    </main>
  );
}

function Notice({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <Shell>
      <section className="public-registration-not-found information-form-notice">
        <p className="public-registration-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {children}
      </section>
    </Shell>
  );
}

function when(date: Date) {
  return `${formatInConferenceTime(date, { dateStyle: "full", timeStyle: "short" })}`;
}

/**
 * The public fill page of an information form (#1150), shared by `/forms/[slug]` and
 * `/events/[eventSlug]/forms/[slug]`. Not found, not yet open, closed, sign-in needed, and the form itself.
 * The thank-you state is the form's own, after a successful send.
 */
export async function InformationFormPublicPage({ target }: { target: PublicInformationFormTarget }) {
  const requestLike = new Request("http://information-forms.invalid/", { headers: await headers() });
  const clientLimit = await checkInformationFormClientRateLimit(requestLike, "read");
  const pairLimit = clientLimit.allowed ? await checkInformationFormRateLimit(requestLike, publicInformationFormKey(target), "read") : clientLimit;
  if (!pairLimit.allowed) {
    return <Notice eyebrow="Please wait" title="Too many attempts"><p>Try this page again in a few minutes.</p></Notice>;
  }
  const view = await resolvePublicInformationForm(target);
  if (view.state === "NOT_FOUND") {
    // A form of an archived event goes to the events list with a notice (#1514).
    if (target.eventSlug && await isArchivedPublicEventSlug(target.eventSlug)) redirect("/events?ended=1");
    notFound();
  }
  if (view.state === "NOT_YET_OPEN") {
    return (
      <Notice eyebrow={view.eventName ?? "Not open yet"} title={view.name}>
        <p>{`This form is not open yet. It opens ${when(view.opensAt)}.`}</p>
      </Notice>
    );
  }
  if (view.state === "CLOSED") {
    return (
      <Notice eyebrow={view.eventName ?? "Closed"} title={view.name}>
        <p>This form is closed and is no longer taking answers.</p>
      </Notice>
    );
  }

  const { form } = view;
  // Signed-in visitors never get a browser draft, like the public registration form (#1263).
  const { account } = await getCurrentAttendee();
  // The Debrief's own forms (#1679) always need a sign-in, whatever their access setting says.
  if (form.fillAccess === "SIGNED_IN" || form.purpose) {
    const path = publicInformationFormPath(target);
    if (!account) {
      return (
        <Notice eyebrow={view.eventName ?? "Sign in"} title={form.name}>
          <p>You need to sign in to answer this form.</p>
          <div className="intro-actions">
            <Link className="primary-button information-form-action" href={attendeeSignInPathFor(path)}>Sign in</Link>
          </div>
        </Notice>
      );
    }
    if (await attendeeSignInStepPending()) {
      return (
        <Notice eyebrow={view.eventName ?? "Sign in"} title={form.name}>
          <p>Finish your second sign-in step to answer this form.</p>
          <div className="intro-actions">
            <Link className="primary-button information-form-action" href={twoStepPathFor(path)}>Continue sign in</Link>
          </div>
        </Notice>
      );
    }
  }

  if (form.purpose && account) {
    // Only the people the debrief was sent to, and one answer each (#1679). The same rule is enforced again when an answer is sent.
    const access = await debriefFormAccess(form.id, account.id);
    if (access.kind === "DENIED") {
      if (access.reason === "MODULE_OFF" || access.reason === "EVALUATION_OFF") notFound();
      return (
        <Notice eyebrow={view.eventName ?? "Not available"} title={form.name}>
          <p>This form is not available to your account. It was sent to the people who helped run this event.</p>
        </Notice>
      );
    }
    if (await hasAnsweredDebrief(form.id, account.id)) {
      return (
        <Notice eyebrow={view.eventName ?? "Thank you"} title={form.name}>
          <p>You have already answered this form. Thank you.</p>
        </Notice>
      );
    }
  }

  return (
    <Shell>
      <section className="public-registration-hero public-manage-hero">
        <div>
          {view.eventName && <p className="public-registration-eyebrow">{view.eventName}</p>}
          <h1 lang={form.definition.language}>{form.definition.title || form.name}</h1>
          {form.definition.description && <p lang={form.definition.language}>{form.definition.description}</p>}
          {form.closesAt && <p>{`Open until ${when(form.closesAt)}.`}</p>}
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        <InformationFormFillIn definition={form.definition} versionId={form.versionId} disableDrafts={Boolean(account)} eventSlug={target.eventSlug} securityCheck={await securityCheckConfigForPage()} slug={target.slug} />
      </div>
    </Shell>
  );
}
