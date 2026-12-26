import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicDayPassesForm } from "@/components/public-day-passes-form";
import styles from "@/components/public-day-passes-form.module.css";
import { PublicMetricsBeacon } from "@/components/public-metrics-beacon";
import { PublicSiteBar } from "@/components/public-site-bar";
import { getPublicDayPasses } from "@/modules/day-passes/repository";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ eventSlug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { eventSlug } = await params;
  const passes = await getPublicDayPasses(eventSlug);
  return passes
    ? { title: `Day passes for ${passes.event.name}`, robots: { index: false, follow: false } }
    : { title: "Day passes unavailable", robots: { index: false, follow: false } };
}

/** The public day pass order page (#1706). A 404 unless the event is public and has day passes switched on. */
export default async function PublicDayPassesPage({ params }: Props) {
  const { eventSlug } = await params;
  const passes = await getPublicDayPasses(eventSlug);
  if (!passes) notFound();
  return (
    <>
      <PublicSiteBar />
      {/* A start in the registration funnel, only while the order form is shown (#111). */}
      {passes.open && <PublicMetricsBeacon hits={[{ metric: "REGISTRATION_START", dimension: passes.event.slug }]} />}
      <main className={styles.page}>
        <h1 className={styles.title}>Day passes for {passes.event.name}</h1>
        {passes.open ? (
          <>
            <p className={styles.lead}>Buy passes for single days without naming each person. This places an unpaid order that is held for a short time; you pay the office with your order code.</p>
            <PublicDayPassesForm eventName={passes.event.name} eventSlug={passes.event.slug} passes={passes.types} securityCheck={await securityCheckConfigForPage()} />
          </>
        ) : (
          <p className={styles.lead}>Day passes are not on sale right now. Check back later or contact the office.</p>
        )}
        <p><Link className={`inline-text-link ${styles.back}`} href={`/events/${encodeURIComponent(passes.event.slug)}`}>Back to {passes.event.name}</Link></p>
      </main>
    </>
  );
}
