import { escapeHtml } from "@/modules/communications/email-html";
import {
  FONT,
  GOLD,
  GOLD_SOFT,
  INK,
  INVITE_STYLE_BLOCK,
  MUTED,
  NAVY,
  NAVY_DEEP,
  button,
  eyebrow,
  featureGrid,
  paragraph,
  pills,
  step,
  type Feature,
} from "@/modules/club-imports/invite-email";

/**
 * The designed invite and account emails other than the club role invite (Area Coordinator, honors instructor, new club
 * application, visiting club, staff account activation). One model renders both the plain-text part and the HTML body,
 * so they cannot drift. The look is the club invite's (`modules/club-imports/invite-email.ts`): tables and inline
 * styles only, no remote images or fonts, escaped values.
 *
 * A button's address may be a delivery sentinel such as `{{account_action_link}}`: the stored HTML and text both carry
 * it, and delivery swaps in the one-time link it mints, in both parts, so no token is ever stored in a message.
 */

export type DesignedContactLine = { label: string; address: string | null };

export type DesignedEmailModel = {
  product: string;
  /** Small gold line in the hero, e.g. "Area Coordinator invite". */
  heroEyebrow: string;
  heroTitle: string;
  heroLead: string;
  greetingName: string;
  /** One paragraph of plain text under the greeting. */
  intro: string;
  /** Lines shown in a soft box under the intro (for example the classes someone is invited to teach). */
  listTitle?: string;
  list?: string[];
  button?: { label: string; href: string };
  /** Small print under the button. */
  buttonNote?: string;
  steps?: { heading: string; items: Array<{ title: string; text: string }> };
  sections?: Array<{ eyebrow: string; heading: string; cards?: Feature[]; pillsHeading?: string; pills?: string[] }>;
  /** A gold box near the end. */
  note?: { title: string; lines: string[] };
  /** Muted paragraphs: expiry, do-not-forward, and the like. */
  closing: string[];
  contacts: DesignedContactLine[];
  ignoreLine: string;
};

export function designedEmailText(model: DesignedEmailModel): string {
  return [
    `Hello ${model.greetingName},`,
    "",
    model.heroLead,
    "",
    model.intro,
    ...(model.list?.length ? ["", ...(model.listTitle ? [`${model.listTitle}`] : []), ...model.list.map((line) => `- ${line}`)] : []),
    ...(model.button ? ["", `${model.button.label}:`, model.button.href] : []),
    ...(model.buttonNote ? ["", model.buttonNote] : []),
    ...(model.steps ? ["", `${model.steps.heading}:`, ...model.steps.items.map((item, index) => `${index + 1}. ${item.title}. ${item.text}`)] : []),
    ...(model.sections ?? []).flatMap((section) => [
      "",
      `${section.heading}:`,
      ...(section.cards ?? []).map((card) => `- ${card.title}: ${card.text}`),
      ...(section.pills?.length ? [...(section.pillsHeading ? [`${section.pillsHeading}:`] : []), ...section.pills.map((pill) => `- ${pill}`)] : []),
    ]),
    ...(model.note ? ["", `${model.note.title}:`, ...model.note.lines.map((line) => `- ${line}`)] : []),
    "",
    ...model.closing.flatMap((line) => [line, ""]),
    ...model.contacts.map((line) => `${line.label}${line.address ?? ""}`),
    "",
    model.ignoreLine,
    "",
    model.product,
  ].join("\n");
}

export function designedEmailHtml(model: DesignedEmailModel): string {
  const contactHtml = model.contacts.map((line) => (
    line.address
      ? `${escapeHtml(line.label)}<a href="mailto:${escapeHtml(line.address)}" style="color:${NAVY};font-weight:700;">${escapeHtml(line.address)}</a>`
      : escapeHtml(line.label)
  )).join("<br />");
  const softBox = (title: string | undefined, lines: string[], background: string) => [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;"><tr>`,
    `<td class="ci-note" style="background:${background};border-radius:12px;padding:14px 16px;font-family:${FONT};font-size:14px;line-height:1.5;color:${INK};">`,
    ...(title ? [`<b class="ci-title" style="color:${NAVY_DEEP};">${escapeHtml(title)}</b><br />`] : []),
    `<span class="ci-note-text" style="color:${INK};">${lines.map((line) => escapeHtml(line)).join("<br />")}</span>`,
    `</td></tr></table>`,
  ].join("");
  return [
    INVITE_STYLE_BLOCK,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>`,
    `<td class="ci-hero" bgcolor="${NAVY}" style="background:${NAVY};background-image:linear-gradient(135deg,${NAVY_DEEP},${NAVY});border-radius:12px;border-bottom:5px solid ${GOLD};padding:28px;">`,
    eyebrow(model.heroEyebrow, GOLD),
    `<div style="margin:0 0 10px;font-family:${FONT};font-size:26px;line-height:1.2;font-weight:800;color:#ffffff;">${escapeHtml(model.heroTitle)}</div>`,
    `<div style="font-family:${FONT};font-size:15px;line-height:1.55;color:#d6e4ec;">${escapeHtml(model.heroLead)}</div>`,
    `</td></tr></table>`,
    `<p style="margin:0 0 6px;font-family:${FONT};font-size:18px;line-height:1.4;font-weight:700;color:${NAVY_DEEP};">Hello ${escapeHtml(model.greetingName)}.</p>`,
    paragraph(escapeHtml(model.intro)),
    ...(model.list?.length ? [softBox(model.listTitle, model.list, "#e6f0f9")] : []),
    ...(model.button ? [button(model.button.label, model.button.href)] : []),
    ...(model.buttonNote ? [paragraph(escapeHtml(model.buttonNote), `margin:2px 0 22px;font-size:13px;color:${MUTED};`)] : []),
    ...(model.steps
      ? [eyebrow(model.steps.heading), ...model.steps.items.map((item, index) => step(index + 1, item.title, item.text))]
      : []),
    ...(model.sections ?? []).flatMap((section) => [
      `<div style="height:14px;line-height:14px;font-size:0;">&nbsp;</div>`,
      eyebrow(section.eyebrow),
      `<p style="margin:0 0 14px;font-family:${FONT};font-size:19px;line-height:1.3;font-weight:700;color:${NAVY_DEEP};">${escapeHtml(section.heading)}</p>`,
      ...(section.cards?.length ? [featureGrid(section.cards)] : []),
      ...(section.pills?.length
        ? [
          ...(section.pillsHeading ? [`<p style="margin:10px 0 8px;font-family:${FONT};font-size:14px;line-height:1.4;font-weight:700;color:${NAVY_DEEP};">${escapeHtml(section.pillsHeading)}</p>`] : []),
          `<div>${pills(section.pills.map((title) => [title, ""] as [string, string]))}</div>`,
        ]
        : []),
    ]),
    ...(model.note ? [`<div style="height:10px;line-height:10px;font-size:0;">&nbsp;</div>`, softBox(model.note.title, model.note.lines, GOLD_SOFT)] : []),
    ...model.closing.map((line) => paragraph(escapeHtml(line), `font-size:14px;color:${MUTED};`)),
    paragraph(contactHtml, "font-size:14px;"),
    paragraph(escapeHtml(model.ignoreLine), `font-size:13px;color:${MUTED};`),
  ].join("\n");
}

/**
 * Delivery must never send a one-time-link placeholder it did not replace. These are the exact placeholders the designed
 * emails store (account action, new club application, visiting club); a typed value that merely looks like a placeholder
 * is not one, so it is not matched.
 */
export const UNREPLACED_SENTINEL = /\{\{(?:account_action_link|new_club_application_link|visiting_club_link)\}\}/;

export type DesignedContacts = { youthEmail: string | null; helpEmail: string | null };

/**
 * The "questions" lines. `club` gives the youth address for questions about the club or role and the help address for
 * trouble signing in; `support` (staff) gives only the help address. With nothing set, the old wording that names a
 * department is used.
 */
export function designedContactLines(contacts: DesignedContacts, mode: "club" | "support", fallbackLabel: string): DesignedContactLine[] {
  const lines: DesignedContactLine[] = [];
  if (mode === "club") {
    if (contacts.youthEmail) lines.push({ label: "Questions about your club or your role: ", address: contacts.youthEmail });
    if (contacts.helpEmail) lines.push({ label: "Trouble signing in or setting up two-step sign-in: ", address: contacts.helpEmail });
  } else if (contacts.helpEmail) {
    lines.push({ label: "Questions or trouble signing in: ", address: contacts.helpEmail });
  }
  return lines.length ? lines : [{ label: `Questions? Contact ${fallbackLabel}.`, address: null }];
}

export function designedEmail(model: DesignedEmailModel) {
  return { bodyText: designedEmailText(model), bodyHtml: designedEmailHtml(model) };
}
