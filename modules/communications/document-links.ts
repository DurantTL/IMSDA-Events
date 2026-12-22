import "server-only";

import { getPrisma } from "@/lib/prisma";
import { derivedLink } from "@/modules/access/derived-link-token";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { DeliveryFileLink } from "@/modules/communications/email-attachments";

/**
 * Expiring private links for documents sent by email (#178). A message row holds which exact file it sends, the id the
 * link is derived from and when the link ends. The link itself is never stored: delivery signs it from the id each time.
 */
const links = derivedLink("message-document:", "document links");
/** A sent link is never re-issued under a new version: it ends on its date. */
const LINK_VERSION = 1;

export function documentLinkPath(linkId: string) {
  return `/documents/${links.token({ id: linkId, linkVersion: LINK_VERSION })}`;
}

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * The block delivery adds under a message that sends files as links, in both parts. Null when it sends none. Throws
 * when a link has already ended or cannot be addressed, so a message never goes out with a dead link.
 */
export function documentLinkSection(files: readonly DeliveryFileLink[], appBaseUrl: string, now: Date) {
  const rows = files.filter((link) => link.disposition === "LINK");
  if (rows.length === 0) return null;
  const items = rows.map((row) => {
    if (!row.linkId || !row.linkExpiresAt || row.linkExpiresAt <= now) {
      throw new Error("A private document link in this message has expired or is incomplete, so it was not sent.");
    }
    return {
      filename: row.file.filename,
      url: new URL(documentLinkPath(row.linkId), appBaseUrl).toString(),
      until: formatInConferenceTime(row.linkExpiresAt, { dateStyle: "long" }),
    };
  });
  return {
    text: `Documents (private links, please do not forward):\n${items.map((item) => `${item.filename} (available through ${item.until}): ${item.url}`).join("\n")}`,
    html: `<p><strong>Documents</strong> (private links, please do not forward)</p><ul>${items
      .map((item) => `<li><a href="${escapeHtml(item.url)}">${escapeHtml(item.filename)}</a> (available through ${escapeHtml(item.until)})</li>`)
      .join("")}</ul>`,
  };
}

export function withDocumentLinks(text: string, section: string | undefined) {
  return section ? `${text}\n\n${section}` : text;
}

export type DocumentLinkState =
  | { state: "unknown" }
  | { state: "expired" }
  | { state: "available"; expiresAt: Date; file: { filename: string; contentType: string; storageKey: string; sizeBytes: number } };

/** What a link opens. A token that was not signed here reads nothing and looks the same as one that never existed. */
export async function findDocumentLink(token: string, now = new Date()): Promise<DocumentLinkState> {
  const linkId = links.idFromToken(token);
  if (!linkId || !links.matches(token, { id: linkId, linkVersion: LINK_VERSION })) return { state: "unknown" };
  const row = await getPrisma().messageOutboxFile.findUnique({
    where: { linkId },
    select: { disposition: true, linkExpiresAt: true, file: { select: { filename: true, contentType: true, storageKey: true, sizeBytes: true } } },
  });
  if (!row || row.disposition !== "LINK" || !row.linkExpiresAt) return { state: "unknown" };
  if (row.linkExpiresAt <= now) return { state: "expired" };
  return { state: "available", expiresAt: row.linkExpiresAt, file: row.file };
}
