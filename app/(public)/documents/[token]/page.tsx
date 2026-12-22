import type { Metadata } from "next";
import { PublicSiteBar } from "@/components/public-site-bar";
import { ExactValue } from "@/components/exact-value";
import { ExportLink } from "@/components/export-link";
import styles from "./document-link.module.css";
import { findDocumentLink } from "@/modules/communications/document-links";
import { formatFileSize } from "@/modules/communications/message-file-rules";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your document",
  robots: { index: false, follow: false, nocache: true },
};

/** The page behind an emailed private document link (#178). It names the file only while the link still works. */
export default async function DocumentLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await findDocumentLink(token);
  return (
    <>
      <PublicSiteBar hideAccount />
      <main className="auth-page">
        <section className="auth-card">
          <div className="auth-heading">
            <p className="eyebrow">Private document</p>
            <h1>{link.state === "available" ? "Your document is ready" : link.state === "expired" ? "This link has expired" : "This link didn't work"}</h1>
          </div>
          {link.state === "available" ? (
            <div className={styles.ready}>
              <p><strong><ExactValue>{link.file.filename}</ExactValue></strong> ({formatFileSize(link.file.sizeBytes)})</p>
              <ExportLink className="primary-button" href={`/api/public/documents/${encodeURIComponent(token)}`}>Download</ExportLink>
              <p className="quiet-copy">This link works through {formatInConferenceTime(link.expiresAt, { dateStyle: "long" })} (Central time). Please do not forward it.</p>
            </div>
          ) : (
            <p className="inline-notice" role="status">
              {link.state === "expired"
                ? "Ask the event team to email the document again."
                : "It may be cut off or no longer valid. Open the link from your email again, or ask the event team to send it again."}
            </p>
          )}
        </section>
      </main>
    </>
  );
}
