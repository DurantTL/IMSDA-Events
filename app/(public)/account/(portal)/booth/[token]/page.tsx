import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { BoothShareForm } from "@/components/booth-share-form";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { loadBooth } from "@/modules/exhibitor-leads/account-repository";
import { BOOTH_UNAVAILABLE_MESSAGE, SHARE_REFUSED_MESSAGE } from "@/modules/exhibitor-leads/domain";
import { checkExhibitorRateLimit } from "@/modules/rate-limit/service";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Share your contact card", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/** The page an exhibitor's booth QR code opens (#87). The signed-in person sees exactly what would be shared and decides. */
export default async function BoothPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { account } = await getCurrentAttendee();
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const limit = await checkExhibitorRateLimit(new Request("http://booth.invalid/", { headers: await headers() }), account.id, "read");
  const booth = limit.allowed ? await loadBooth(account, token) : null;

  return (
    <>
      <AccountPageBanner title="Share your contact card" />
      <div className="account-page-body">
        <section className="public-manage-card">
          {!limit.allowed ? <p role="status">Too many tries. Open this link again in a few minutes.</p>
            : !booth ? <p role="status">{BOOTH_UNAVAILABLE_MESSAGE}</p>
              : (
                <>
                  <h2 translate="no">{booth.exhibitorName}</h2>
                  <p translate="no">{booth.eventName}</p>
                  {booth.canShare || booth.shared ? (
                    <>
                      <p>This is what <strong translate="no">{booth.exhibitorName}</strong> will see. Sharing is your choice.</p>
                      <BoothShareForm card={booth.card} exhibitorName={booth.exhibitorName} shared={booth.shared} token={token} />
                    </>
                  ) : <p role="status">{SHARE_REFUSED_MESSAGE}</p>}
                </>
              )}
        </section>
      </div>
    </>
  );
}
