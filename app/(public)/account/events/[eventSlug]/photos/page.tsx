import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { AttendeeEventPhotos } from "@/components/attendee-event-photos";
import { BrandLink } from "@/components/brand-link";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { getAttendeePhotoPage } from "@/modules/event-photos/repository";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Event photos",
  robots: { index: false, follow: false, nocache: true },
};

/** Photos shared by people registered for the event (#314). Signed-in attendees only; never public. */
export default async function AttendeeEventPhotosPage({ params }: { params: Promise<{ eventSlug: string }> }) {
  const [{ eventSlug }, session] = await Promise.all([params, getCurrentAttendee()]);
  if (!session.account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(session.account)) notFound();
  await requireAttendeeSignInStep();
  const eventPath = `/account/events/${encodeURIComponent(eventSlug)}`;
  // Sharing is for the attendee's own session; a staff member switched into the attendee side reads nothing here.
  const view = session.via === "attendee" ? await getAttendeePhotoPage(session.account, eventSlug) : null;
  if (!view) notFound();

  return (
    <main className="public-registration-page attendee-event-hub">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <Link className="text-button" href={view.registered ? eventPath : "/account/registrations"}>
            <ArrowLeft size={15} aria-hidden="true" /> {view.registered ? "Back to your event page" : "All registrations"}
          </Link>
        </div>
      </header>
      <section className="public-registration-hero attendee-hub-hero">
        <div>
          <p className="public-registration-eyebrow">Event photos</p>
          <h1>{view.event.name}</h1>
          <p>Private to people registered for this event. Please do not copy or post other people&apos;s photos.</p>
        </div>
      </section>
      <div className="attendee-hub-layout">
        <div className="attendee-hub-main">
          <AttendeeEventPhotos
            canUpload={view.canUpload}
            eventId={view.event.id}
            helpEmail={view.helpEmail}
            mine={view.mine}
            registered={view.registered}
            shared={view.shared}
          />
        </div>
      </div>
    </main>
  );
}
