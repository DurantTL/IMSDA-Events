import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { InitialsAvatar } from "@/components/initials-avatar";
import { PublicSiteBar } from "@/components/public-site-bar";
import styles from "@/components/youth-account.module.css";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { initials } from "@/modules/club-chat/domain";
import { readParentGroup } from "@/modules/club-chat/parent-access";
import { checkYouthApprovalRateLimit } from "@/modules/rate-limit/service";
import { YouthAccountError } from "@/modules/youth-accounts/errors";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Your child's club group",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string; groupId: string }>; searchParams: Promise<{ before?: string }> };

/** A parent reading one of their child's club groups. Read only. */
export default async function ParentClubGroupPage({ params, searchParams }: Props) {
  await connection();
  const [{ token, groupId }, { before }] = await Promise.all([params, searchParams]);
  const requestLike = new Request("http://youth-approval.invalid/", { headers: await headers() });
  if (!(await checkYouthApprovalRateLimit(requestLike, token, "read")).allowed) notFound();
  const group = await readParentGroup(token, groupId, typeof before === "string" ? before : null).catch((error: unknown) => {
    if (error instanceof YouthAccountError) return null;
    throw error;
  });
  if (!group) notFound();
  const base = `/youth-approval/${encodeURIComponent(token)}`;

  return (
    <>
      <PublicSiteBar hideAccount />
      <main className="auth-page">
        <section className="auth-card">
          <p className={styles.back}><Link className="secondary-button" href={base} prefetch={false}>Back</Link></p>
          <div className="auth-heading">
            <p className="eyebrow">Read only</p>
            <h1 translate="no">{group.name}</h1>
            <p>Messages since your child joined. Only members can post.</p>
          </div>
          {group.olderThan && <p><Link className="secondary-button" href={`${base}/groups/${encodeURIComponent(groupId)}?before=${encodeURIComponent(group.olderThan)}`} prefetch={false}>Show older messages</Link></p>}
          {before && <p><Link className="secondary-button" href={`${base}/groups/${encodeURIComponent(groupId)}`} prefetch={false}>Show newest messages</Link></p>}
          {group.messages.length === 0 ? <p>No messages yet.</p> : (
            <ul className={styles.messages}>
              {group.messages.map((message) => (
                <li key={message.id}>
                  <InitialsAvatar initials={initials(message.authorName)} name={message.authorName} small />
                  <div className={styles.bubble}>
                  <p><strong translate="no">{message.authorName}</strong> <time dateTime={message.createdAt}>{formatInConferenceTime(message.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></p>
                  {message.state === "shown" && <p className={styles.words} translate="no">{message.body}</p>}
                  {message.state === "deleted" && <p><em>Message deleted</em></p>}
                  {message.state === "hidden" && <p><em>Removed by the conference</em></p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}
