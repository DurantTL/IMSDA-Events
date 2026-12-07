import "server-only";

import type { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";

/**
 * The email that carries a club-made form's private link (#2098). Like the conference club form link email, its body
 * holds a sentinel and never a token: the token is minted when the message is delivered and only its SHA-256 is
 * stored. The email names the club and the form and never holds an answer. A definitive failure retires the link.
 */

export const CLUB_MADE_FORM_LINK_SENTINEL = "{{club_made_form_link}}";
export const CLUB_MADE_FORM_LINK_TEMPLATE_KEY = "CLUB_MADE_FORM_LINK";

export function clubMadeFormLinkPath(token: string) {
  return `/club-made-forms/${encodeURIComponent(token)}`;
}

export function clubMadeFormLinkEmailContent(input: {
  clubName: string;
  formName: string;
  days: number;
  expiresOn: string;
  productName: string;
  /** The roster member the link is for (#2146), so a parent with several children in the club can tell the emails apart. */
  personName?: string;
}) {
  const person = input.personName?.trim() ?? "";
  return {
    subject: person ? `${input.formName} for ${person} from ${input.clubName}` : `${input.formName} from ${input.clubName}`,
    bodyText: [
      "Hello,",
      "",
      person
        ? `${input.clubName} has asked you to fill in this form for ${person}: ${input.formName}.`
        : `${input.clubName} has asked you to fill in this form: ${input.formName}.`,
      ...(person ? ["", `This link is for ${person} only. If you have more than one child in the club, each child gets their own email and link.`] : []),
      "",
      "Open your private link:",
      "",
      CLUB_MADE_FORM_LINK_SENTINEL,
      "",
      `The link works once and expires in ${input.days} day${input.days === 1 ? "" : "s"} (on ${input.expiresOn}). After you send your answers it stops working.`,
      "",
      "Please don't forward this email: anyone who has the link can answer for the person it names. If you weren't expecting it, you can ignore it. Nothing happens unless you fill the form in.",
      "",
      input.productName,
    ].join("\n"),
  };
}

/** Withdraws the link a message carried when that message finally fails. A message with no such link matches nothing. */
export async function retireClubMadeFormLinkForMessage(
  client: Pick<Prisma.TransactionClient, "clubMadeFormLink">,
  messageId: string,
  now: Date,
) {
  const retired = await client.clubMadeFormLink.updateMany({
    where: { messageId, status: "OPEN" },
    data: { status: "REVOKED", revokedAt: now, tokenHash: null },
  });
  return retired.count;
}

/** Delivery-time preparation: mints the token, stores only its hash, and swaps the sentinel for the URL. */
export async function prepareClubMadeFormLinkBodyForDelivery(input: { messageId: string; bodyText: string; now: Date }) {
  if (!input.bodyText.includes(CLUB_MADE_FORM_LINK_SENTINEL)) return { bodyText: input.bodyText };
  const prisma = getPrisma();
  const link = await prisma.clubMadeFormLink.findUnique({ where: { messageId: input.messageId }, select: { id: true, status: true, expiresAt: true } });
  const gone = "A club-made form link can't be delivered: it was withdrawn, used or has expired.";
  if (!link || link.status !== "OPEN" || link.expiresAt <= input.now) throw new Error(gone);
  const token = createOpaqueToken();
  const guarded = await prisma.clubMadeFormLink.updateMany({
    where: { id: link.id, status: "OPEN", expiresAt: { gt: input.now } },
    data: { tokenHash: hashOpaqueToken(token) },
  });
  if (guarded.count === 0) throw new Error(gone);
  const url = new URL(clubMadeFormLinkPath(token), getServerEnv().APP_BASE_URL).toString();
  return {
    bodyText: input.bodyText.replaceAll(CLUB_MADE_FORM_LINK_SENTINEL, url),
    revokeOnDefinitiveFailure: async () => {
      await prisma.clubMadeFormLink.updateMany({ where: { id: link.id, status: "OPEN" }, data: { status: "REVOKED", revokedAt: input.now, tokenHash: null } });
    },
  };
}
