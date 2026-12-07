import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BrandLink } from "@/components/brand-link";
import { loadBranding } from "@/modules/system-admin/branding";
import { getPrisma } from "@/lib/prisma";
import { getAnnouncementOptOutState, resolveUnsubscribeToken } from "@/modules/communications/email-preferences-repository";
import { PublicSiteBar } from "@/components/public-site-bar";
import {
  maskEmailAddress,
  unsubscribeApiPath,
} from "@/modules/communications/email-preferences";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  return {
    title: "Email preferences",
    description: `Choose which ${branding.productName} announcements and reminders you receive.`,
    robots: { index: false, follow: false, nocache: true },
  };
}

function doneMessagesFor(shortName: string): Record<string, string> {
  return {
    event: "You will not get more announcements or reminders for this event.",
    club: "You will not get more messages from this club.",
    all: `You will not get announcements or reminders for any ${shortName} event.`,
    resubscribed: "You will get announcements and reminders again.",
    resubscribedclub: "You will get messages from this club again.",
  };
}

/**
 * The page behind an announcement's unsubscribe link (#838). Reading it changes nothing: each choice is a separate
 * button that POSTs to the signed endpoint. It shows the address masked and the event's name, and nothing about any
 * registration. Registration confirmations, receipts, balance reminders, waitlist and transfer notices, and safety
 * or schedule-change notices are not announcements and keep coming; the page says so.
 */
export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ done?: string | string[] }>;
}) {
  const { token } = await params;
  const branding = await loadBranding();
  const subject = await resolveUnsubscribeToken(token);
  if (!subject) notFound();
  // A club message's link names its club (#2085). A link with neither event nor club (sent before that) has only the
  // "all announcements" choice.
  const event = subject.eventId ? await getPrisma().event.findUnique({ where: { id: subject.eventId }, select: { name: true } }) : null;
  if (subject.eventId && !event) notFound();
  const club = subject.organizationId ? await getPrisma().organization.findUnique({ where: { id: subject.organizationId }, select: { name: true } }) : null;
  if (subject.organizationId && !club) notFound();
  // A calendar reminder's link (#2088) offers the one-club choice for that club's calendar reminders, not its messages.
  const calendar = Boolean(club && subject.calendar);
  const state = await getAnnouncementOptOutState(subject.email, subject.eventId, subject.organizationId, calendar);
  const requestedDone = (await searchParams).done;
  const doneKey = typeof requestedDone === "string" ? requestedDone : "";
  const clubThing = calendar ? "calendar reminders" : "messages";
  const done = doneKey === "resubscribedclub" && club
    ? `You will get ${clubThing} from ${club.name} again.`
    : doneKey === "club" && club && calendar
      ? `You will not get more calendar reminders from ${club.name}.`
      : doneMessagesFor(branding.shortName)[doneKey];
  const optedOut = state.event || state.club || state.all;
  const action = unsubscribeApiPath(token);

  return (
    <>
      <PublicSiteBar />
      <main className="auth-page">
        <section className="auth-card">
          <BrandLink className="auth-brand" wordmark />
          <div className="auth-heading">
            <p className="eyebrow">Email preferences</p>
            <h1>{event ? "Event announcements and reminders" : club ? (calendar ? "Club calendar reminders" : "Club messages") : "Club messages and announcements"}</h1>
            <p>
              Settings for <strong>{maskEmailAddress(subject.email)}</strong>, for {event ? `announcements and reminders from ${event.name}` : club ? `${clubThing} from ${club.name}` : `messages from clubs and announcements from ${branding.productName}`}.
            </p>
          </div>
          {done && <p className="inline-notice success" role="status">{done}</p>}
          <p role="status">
            {state.all
              ? (club ? `You are not getting club messages, calendar reminders or ${branding.productName} announcements.` : `You are not getting announcements or reminders for any ${branding.shortName} event.`)
              : state.event
                ? "You are not getting announcements or reminders for this event."
                : state.club && club
                  ? `You are not getting ${clubThing} from ${club.name}.`
                  : event
                    ? "You are getting announcements and reminders for this event."
                    : club
                      ? `You are getting ${clubThing} from ${club.name}.`
                      : `You are getting club messages and ${branding.productName} announcements.`}
          </p>
          {event && !state.event && !state.all && (
            <form method="post" action={action}>
              <input type="hidden" name="action" value="event" />
              <button className="primary-button" type="submit">Stop announcements and reminders for this event</button>
            </form>
          )}
          {club && !state.club && !state.all && (
            <form method="post" action={action}>
              <input type="hidden" name="action" value="club" />
              <button className="primary-button" type="submit">Stop {calendar ? "calendar reminders" : "messages"} from {club.name}</button>
            </form>
          )}
          {!state.all && (
            <form method="post" action={action}>
              <input type="hidden" name="action" value="all" />
              <button className="secondary-button" type="submit">Stop all {branding.productName} announcements and reminders</button>
            </form>
          )}
          {optedOut && (
            <form method="post" action={action}>
              <input type="hidden" name="action" value="resubscribe" />
              <button className="secondary-button" type="submit">{club && !state.all ? `Start getting ${clubThing} from ${club.name} again` : "Start getting announcements and reminders again"}</button>
            </form>
          )}
          <p className="quiet-copy">
            {event
              ? "This only covers announcements and reminders from the event team, such as a reminder to finish a club registration. "
              : club && !state.all
                ? `Stopping ${clubThing} from ${club.name} does not change anything else you get from ${branding.productName}${calendar ? ", including that club's messages" : ""}. `
                : `This covers messages from clubs and announcements from ${branding.productName}. `}
            You will still get messages about your registration: confirmations, receipts,
            balance reminders, waitlist and transfer notices, and safety or schedule changes.
          </p>
        </section>
      </main>
    </>
  );
}
