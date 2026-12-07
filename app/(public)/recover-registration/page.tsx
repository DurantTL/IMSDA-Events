import type { Metadata } from "next";
import { BrandLink } from "@/components/brand-link";
import { PublicRegistrationRecoveryForm } from "@/components/public-registration-recovery-form";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { loadBranding } from "@/modules/system-admin/branding";
import { PublicSiteBar } from "@/components/public-site-bar";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  return {
    title: "Manage your registration",
    description: `Open or recover access to an event registration with ${branding.shortName}.`,
    robots: { index: false, follow: false, nocache: true },
  };
}

export default async function RecoverRegistrationPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const requestedReturnTo = (await searchParams).returnTo;
  const returnTo = typeof requestedReturnTo === "string"
    ? requestedReturnTo
    : undefined;
  return (
    <>
      <PublicSiteBar />
      <main className="auth-page">
        <section className="auth-card">
          <BrandLink className="auth-brand" wordmark />
          <div className="auth-heading">
            <p className="eyebrow">Private registration access</p>
            <h1>Manage my registration</h1>
            <p>
              Enter the confirmation code and contact email to open your registration.
              An account is not required, and you can request a private link if you
              no longer have the code.
            </p>
          </div>
          <PublicRegistrationRecoveryForm returnTo={returnTo} securityCheck={await securityCheckConfigForPage()} />
        </section>
      </main>
    </>
  );
}
