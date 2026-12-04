import { BackToEventsLink } from "@/components/back-to-events-link";
import { BrandLink } from "@/components/brand-link";
import { NewClubApplicationForm } from "@/components/new-club-application-form";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { listPublicSponsorOptions } from "@/modules/club-applications/repository";
import { BrandShortName } from "@/components/branding-provider";

/**
 * The page around the new club application (#817), shared by the public
 * "Register a new club" page and the private invite link's page.
 */
export async function NewClubApplicationPage({ invite }: { invite?: { token: string; email: string; name: string } }) {
  const churches = await listPublicSponsorOptions();
  const today = calendarDateInEventTimeZone(new Date(), "America/Chicago");
  const todayLabel = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          {/* A plain link, not <Link>: /clubs carries its own CSP for the map, so it is only reached by a full page load (#437). */}
          <a className="text-button back-link" href="/clubs">Find a club</a>
        </div>
      </header>
      <BackToEventsLink placement="page" />
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow"><BrandShortName /></p>
          <h1>Register a new club</h1>
          <p>
            Apply to start a Pathfinder club. This mirrors the conference&apos;s paper application. Nothing is set up until the
            conference youth department approves it, and applications are open all year.
          </p>
          {invite && <p>You opened this from a private link, so your email is filled in. The link works once.</p>}
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        <NewClubApplicationForm
          churches={churches}
          inviteToken={invite?.token}
          securityCheck={await securityCheckConfigForPage()}
          prefill={invite ? { email: invite.email, name: invite.name } : undefined}
          todayLabel={todayLabel}
        />
      </div>
    </main>
  );
}
