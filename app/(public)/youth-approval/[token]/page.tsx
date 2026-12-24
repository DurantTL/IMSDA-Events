import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { PublicSiteBar } from "@/components/public-site-bar";
import { YouthApprovalActions } from "@/components/youth-approval-actions";
import { YouthClubChatPermission } from "@/components/youth-club-chat-permission";
import { getParentChat } from "@/modules/club-chat/parent-access";
import { checkYouthApprovalRateLimit } from "@/modules/rate-limit/service";
import { YouthAccountError } from "@/modules/youth-accounts/errors";
import { resolveParentLink } from "@/modules/youth-accounts/parent";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Your child's account",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/** Opening the page only reads; approving, declining and switching off each need a button press. */
export default async function YouthApprovalPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://youth-approval.invalid/", { headers: await headers() });
  const rateLimit = await checkYouthApprovalRateLimit(requestLike, token, "read");
  const view = rateLimit.allowed
    ? await resolveParentLink(token).catch((error: unknown) => {
      if (error instanceof YouthAccountError) return null;
      throw error;
    })
    : null;
  // Also with youth accounts switched off, so a permission on file can still be withdrawn.
  const chat = view ? (view.state === "ACTIVE" ? await getParentChat(token) : null) : rateLimit.allowed
    ? await getParentChat(token).catch((error: unknown) => {
      if (error instanceof YouthAccountError) return null;
      throw error;
    })
    : null;

  return (
    <>
      <PublicSiteBar hideAccount />
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <div className="auth-heading">
            <p className="eyebrow">{view ? <span translate="no">{view.clubName}</span> : "Private link"}</p>
            <h1>{view || chat ? "Your child's account" : rateLimit.allowed ? "This link can't be used" : "Too many attempts"}</h1>
            {view ? (
              <p>
                <strong translate="no">{view.youthName}</strong> of <span translate="no">{view.clubName}</span>{" "}
                {view.state === "ACTIVE"
                  ? "has an account you approved. You can switch it off."
                  : "wants their own account, to sign up for events themselves. It can't be used unless you approve it."}
              </p>
            ) : (
              <p>{chat ? "Youth accounts are switched off right now." : rateLimit.allowed ? "It may have expired or already been used." : "Try this link again in a few minutes."}</p>
            )}
          </div>
          {chat && <YouthClubChatPermission chat={chat} token={token} />}
          {view && <YouthApprovalActions key={view.state} active={view.state === "ACTIVE"} token={token} />}
        </section>
      </main>
    </>
  );
}
