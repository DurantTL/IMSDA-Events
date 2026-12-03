import type { Metadata } from "next";
import { NewClubApplicationPage } from "@/components/new-club-application-page";
import { loadBranding } from "@/modules/system-admin/branding";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  return {
    title: "Register a new club",
    description: `Apply to start a new Pathfinder club with ${branding.shortName}. Open all year.`,
    alternates: { canonical: "/clubs/register" },
    robots: { index: true, follow: true },
  };
}

/** The public "Register a new club" page (#817): open all year, nothing is created until staff approve it. */
export default function RegisterNewClubPage() {
  return <NewClubApplicationPage />;
}
