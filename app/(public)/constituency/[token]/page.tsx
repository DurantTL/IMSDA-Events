import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ConstituencyChurchForm } from "@/components/constituency-church-form";
import styles from "@/components/constituency-church.module.css";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { MEMBERS_PER_DELEGATE, allotmentSentence, allotmentStatus, majorFractionSentence } from "@/modules/constituency-session/church-domain";
import { listChurchOwnSubmissions, ownRegularCount, resolveChurchLink } from "@/modules/constituency-session/church-repository";
import { checkConstituencyChurchLinkRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed, or leaked through a referrer
// (next.config.ts sets the matching headers).
export const metadata: Metadata = {
  title: "Name your church's delegates",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page a church's private constituency session link opens (#2047, slice 4). It shows the church's name, the event's name,
 * the church's allotment and only the people this church named itself. It lists no other church and nothing from the
 * delegate list. Opening it uses nothing up; the link works until it expires or the conference secretary's office replaces it
 * or turns it off. Rate limited like the link's API.
 */
export default async function ConstituencyChurchPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://constituency.invalid/", { headers: await headers() });
  const rateLimit = await checkConstituencyChurchLinkRateLimit(requestLike, token, "read");
  if (!rateLimit.allowed) {
    return (
      <main className="public-registration-page public-manage-page">
        <section className="public-registration-not-found">
          <p className="public-registration-eyebrow">Please wait</p>
          <h1>Too many attempts</h1>
          <p>Try this link again in a few minutes.</p>
        </section>
      </main>
    );
  }
  const church = await resolveChurchLink(token);
  if (!church) notFound();
  const entries = await listChurchOwnSubmissions(church.churchId);
  const regularNamed = ownRegularCount(entries);
  const status = allotmentStatus(church.memberCount, regularNamed, church.majorFractionFrom);

  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow" translate="no">{church.churchName}</p>
          <h1>Name your church&apos;s delegates</h1>
          <p>For <span translate="no">{church.eventName}</span>. List the regular delegates and alternates your church is sending. The conference secretary&apos;s office reviews each name before it goes on the delegate list.</p>
          <p>This private link works until {formatInConferenceTime(church.linkExpiresAt, { month: "short", day: "numeric", year: "numeric" })}. Please do not share it: anyone who has it can change what your church has sent.</p>
        </div>
      </section>
      <div className="public-manage-layout">
        <section aria-labelledby="church-allotment-heading" className={`panel ${styles.allotment}`}>
          <h2 id="church-allotment-heading">Your church&apos;s allotment</h2>
          <p>{allotmentSentence(status)}</p>
          <p className={styles.note}>A church sends 1 regular delegate, plus 1 for each {MEMBERS_PER_DELEGATE} members. {majorFractionSentence(church.majorFractionFrom)} The number of members comes from the conference secretary&apos;s office.</p>
        </section>
        <ConstituencyChurchForm
          allotted={status.allotted}
          entries={entries.map((entry) => ({ id: entry.id, firstName: entry.firstName, lastName: entry.lastName, delegateType: entry.delegateType, email: entry.email, status: entry.status }))}
          regularNamed={regularNamed}
          token={token}
        />
      </div>
    </main>
  );
}
