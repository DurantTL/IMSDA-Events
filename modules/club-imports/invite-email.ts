import { escapeHtml } from "@/modules/communications/email-html";

/**
 * The club invite email, written once and rendered twice: the plain-text part and a designed HTML body that carries the
 * site's look (navy and gold, soft info cards, numbered steps). Both come from the same model, so the two parts cannot
 * say different things. Pure: no database, no environment, so a test and a preview see exactly what is sent.
 *
 * The HTML sits inside the platform email frame (header bar, footer, dark-mode rules), in place of the plain-text
 * converter's output. It uses tables and inline styles only, with no remote images or fonts, like every other email
 * the site sends. Every value from outside (names, addresses, the product name) is escaped here.
 */

export type ClubInviteContacts = {
  /** The club help address from Platform settings, for questions about the club or the role. */
  youthEmail: string | null;
  /** The email help address from Platform settings, for trouble signing in or setting up two-step sign-in. */
  helpEmail: string | null;
};

export type ClubInviteEmailModel = {
  product: string;
  /** The first name or full name; "there" is used when blank. */
  name: string;
  clubName: string;
  email: string;
  /** The sentence that says who invited them and as what ("The conference has invited you to be director for X on Y."). */
  invitedBy: string;
  role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
  signUpUrl: string;
  signInUrl: string;
  /** Lines of "What to do first", already worded for the role and where the invite came from. */
  firstSteps: string[];
  /** Null for an invite that never expires (a staff import invite). */
  expiryDays: number | null;
  contacts: ClubInviteContacts;
  /** Name of the conference youth department for the fallback contact line, e.g. "the IMSDA youth department". */
  youthDepartmentLabel: string;
};

export type Feature = { title: string; text: string; tint: string; mark: string };

/**
 * What a role can do once it is in. Only pages that exist for that role and are on without a switch. Directors and
 * deputies also see the optional tools; registrars and reporters see a shorter list because they reach fewer pages.
 */
function featuresFor(role: ClubInviteEmailModel["role"]): Feature[] {
  const roster: Feature = { title: "One roster", text: "Add each member once. It's the one list your club works from.", tint: "#e6f0f9", mark: "&#128203;" };
  const events: Feature = { title: "Events, from the roster", text: "Pick who is going to each conference event straight from it.", tint: "#e5f3ed", mark: "&#9989;" };
  const records: Feature = { title: "Monthly Records", text: "Send your club's report online, in the same place as the rest.", tint: "#f1eaf7", mark: "&#128221;" };
  if (role === "REPORTER") return [records];
  if (role === "REGISTRAR") return [roster, events];
  return [
    roster,
    events,
    { title: "Honors and classes", text: "Keep progress with each member. No separate paper tracking.", tint: "#fff5d7", mark: "&#127942;" },
    records,
    { title: "Club forms", text: "Keep your club's forms together. Directors and deputies only. Health information isn't turned on yet but is coming soon, and we'll let you know when it's enabled.", tint: "#e6f0f9", mark: "&#128196;" },
    { title: "Extras, when you want them", text: "Switch on optional tools in Club settings.", tint: "#fff1e0", mark: "&#9881;" },
  ];
}

/** The optional Club settings tools a director or deputy can switch on. Card payments is left out until it is live for clubs. */
const OPTIONAL_TOOLS: Array<[string, string]> = [
  ["Club calendar", "meetings, outings and deadlines beside conference events"],
  ["Club messages", "email your parents or staff"],
  ["Requirement tracking", "tick off an honor's requirements for each member"],
  ["Class and honor certificates", "print them when members finish"],
  ["Letters", "templates that fill in each member's name"],
  ["Units", "split the club into units and place members in them"],
  ["Roster charts", "counts by class and grade, and this month's birthdays"],
  ["Staff training", "NAD certifications and workshops for your adults"],
  ["Master Guide tracking", "candidates and where each is in approval"],
  ["Club money", "money in and out, with a running balance"],
];

const showsOptionalTools = (role: ClubInviteEmailModel["role"]) => role === "DIRECTOR" || role === "DEPUTY";

const STEPS: Array<{ title: string; text: string }> = [
  { title: "Create your account", text: "Your password needs at least 14 characters. A short sentence works well." },
  { title: "Enter the six-digit code we email you", text: "It works for 20 minutes, in the same browser where you signed up." },
  { title: "You're added to the club automatically", text: "As soon as your email is confirmed, with your role." },
  {
    title: "Turn on two-step sign-in",
    text: "Club pages hold young people's records, so it's required. The site takes you straight to it. Choose \"This phone or computer\" (easiest: your fingerprint, face or PIN) or an authenticator app such as Google Authenticator or Microsoft Authenticator, then follow the steps on the screen.",
  },
];

/** "Questions" lines as a label and an address. With no address set anywhere, the old wording naming the youth department is used. */
function contactLines(model: ClubInviteEmailModel): Array<{ label: string; address: string | null }> {
  const { youthEmail, helpEmail } = model.contacts;
  const lines: Array<{ label: string; address: string | null }> = [];
  if (youthEmail) lines.push({ label: "Questions about your club or your role: ", address: youthEmail });
  if (helpEmail) lines.push({ label: "Trouble signing in or setting up two-step sign-in: ", address: helpEmail });
  if (lines.length === 0) lines.push({ label: `Questions? Contact ${model.youthDepartmentLabel}.`, address: null });
  return lines;
}

const greetingName = (model: ClubInviteEmailModel) => model.name.trim() || "there";

export function clubInviteSubject(model: Pick<ClubInviteEmailModel, "product" | "clubName">) {
  return `You're invited to help run ${model.clubName} on ${model.product}`;
}

export function renderClubInviteText(model: ClubInviteEmailModel): string {
  const features = featuresFor(model.role);
  const expiry = model.expiryDays === null ? [] : [`This invite expires in ${model.expiryDays} days.`, ""];
  return [
    `Hello ${greetingName(model)},`,
    "",
    `Big news for our clubs: ${model.product} is the new home for your club. It puts everything your club needs in one place, so you enter each thing once and stop rewriting it on paper and in several different spots.`,
    "",
    model.invitedBy,
    "",
    "Setting up takes about 10 minutes. Have your phone with you. You'll use it for the last step.",
    "",
    "To accept:",
    `1. Create your account: ${model.signUpUrl}`,
    `   Use this email address: ${model.email}. Your invite is tied to it.`,
    "   Your password needs at least 14 characters. A short sentence works well.",
    "2. Type in the six-digit code we email you. It works for 20 minutes, in the same browser where you signed up.",
    "3. Once your email is confirmed, you're added to the club automatically with your role.",
    "4. Turn on two-step sign-in. Club pages hold young people's records, so it's required.",
    "   After step 3 the site takes you straight to this step. Choose one:",
    "   - \"This phone or computer\" (easiest): you confirm it's you with your fingerprint, face or PIN.",
    "   - An authenticator app such as Google Authenticator or Microsoft Authenticator.",
    "   Then follow the steps on the screen.",
    "",
    `Already have ${/^[aeiou]/i.test(model.product) ? "an" : "a"} ${model.product} account? Sign in at ${model.signInUrl} with this email address, then do step 4.`,
    "If you're asked for an emailed code, choose Send a new code.",
    "",
    "Everything in one place:",
    ...features.map((feature) => `- ${feature.title}: ${feature.text}`),
    ...(showsOptionalTools(model.role)
      ? ["", "Optional tools you can turn on in Club settings, one switch each:", ...OPTIONAL_TOOLS.map(([title, text]) => `- ${title}: ${text}`)]
      : []),
    "",
    "What to do first:",
    ...model.firstSteps,
    "- Help guides with pictures are under Help on your account page.",
    "",
    ...expiry,
    ...contactLines(model).map((line) => `${line.label}${line.address ?? ""}`),
    "",
    "If you weren't expecting this, you can ignore it. Nothing happens unless you create an account with this email address.",
    "",
    model.product,
  ].join("\n");
}

export const NAVY = "#003b5c";
export const NAVY_DEEP = "#002c45";
export const GOLD = "#f0b323";
export const GOLD_SOFT = "#fff5d7";
export const INK = "#243640";
export const MUTED = "#536872";
export const PURPLE = "#582c83";
/** Phone stacking and dark-mode colors for the designed invite emails; the platform frame's own dark rules do not reach these classes. */
export const INVITE_STYLE_BLOCK = `<style>@media only screen and (max-width:480px){.ci-card{display:block!important;width:100%!important;padding-right:0!important;}.ci-hero{padding:20px!important;}}@media (prefers-color-scheme: dark){.ci-title{color:#ffffff!important;}.ci-muted{color:#a3b4bc!important;}.ci-fc,.ci-note{background:#1d2e38!important;}.ci-fc-text,.ci-note-text{color:#e3eaed!important;}.ci-pill{background:#0f2a3a!important;color:#e3eaed!important;}}</style>`;

export const FONT = "'Noto Sans','Segoe UI',Arial,Helvetica,sans-serif";

export const eyebrow = (text: string, color = PURPLE) => `<p style="margin:0 0 10px;font-family:${FONT};font-size:12px;line-height:16px;letter-spacing:1.5px;font-weight:700;color:${color};">${escapeHtml(text.toUpperCase())}</p>`;

export function button(label: string, href: string) {
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0;"><tr>`,
    `<td align="center" bgcolor="${NAVY}" style="background:${NAVY};border-radius:10px;mso-padding-alt:14px 28px;">`,
    `<a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>`,
    `</td></tr></table>`,
  ].join("");
}

export function step(index: number, title: string, text: string) {
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 12px;"><tr>`,
    `<td width="44" valign="top"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>`,
    `<td width="34" height="34" align="center" valign="middle" bgcolor="${NAVY}" style="width:34px;height:34px;border-radius:17px;background:${NAVY};font-family:${FONT};font-size:16px;font-weight:700;color:#ffffff;">${index}</td>`,
    `</tr></table></td>`,
    `<td valign="top" style="font-family:${FONT};font-size:15px;line-height:1.5;color:${INK};"><b class="ci-title" style="color:${NAVY_DEEP};">${escapeHtml(title)}</b><br /><span class="ci-muted" style="color:${MUTED};">${escapeHtml(text)}</span></td>`,
    `</tr></table>`,
  ].join("");
}

/** Cards two across on a computer; a phone stacks them because each cell is a block under the media rule in `<style>`. */
export function featureGrid(features: Feature[]) {
  const cells = features.map((feature) => [
    `<td class="ci-card" width="50%" valign="top" style="padding:0 6px 12px 0;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>`,
    `<td class="ci-fc" style="background:${feature.tint};border-radius:12px;padding:14px;font-family:${FONT};font-size:14px;line-height:1.45;color:#1f3039;">`,
    `<div style="font-size:22px;line-height:26px;">${feature.mark}</div>`,
    `<b class="ci-title" style="font-size:15px;color:${NAVY_DEEP};">${escapeHtml(feature.title)}</b><br /><span class="ci-fc-text" style="color:#1f3039;">${escapeHtml(feature.text)}</span>`,
    `</td></tr></table></td>`,
  ].join(""));
  const rows: string[] = [];
  for (let i = 0; i < cells.length; i += 2) {
    const pair = cells.slice(i, i + 2);
    rows.push(`<tr>${pair.join("")}${pair.length === 1 ? '<td class="ci-card" width="50%"></td>' : ""}</tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table>`;
}

export function pills(tools: Array<[string, string]>) {
  return tools.map(([title]) => `<span class="ci-pill" style="display:inline-block;background:#e6f0f4;color:${NAVY};border-radius:999px;padding:5px 11px;margin:0 4px 6px 0;font-family:${FONT};font-size:13px;line-height:18px;">${escapeHtml(title)}</span>`).join("");
}

export const paragraph = (html: string, extra = "") => `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:1.6;color:${INK};${extra}">${html}</p>`;

export function renderClubInviteHtml(model: ClubInviteEmailModel): string {
  const features = featuresFor(model.role);
  const product = escapeHtml(model.product);
  const contactHtml = contactLines(model).map((line) => (
    line.address
      ? `${escapeHtml(line.label)}<a href="mailto:${escapeHtml(line.address)}" style="color:${NAVY};font-weight:700;">${escapeHtml(line.address)}</a>`
      : escapeHtml(line.label)
  )).join("<br />");
  return [
    // On a phone the feature cards stack. Clients that ignore this rule keep two columns, which still fits.
    INVITE_STYLE_BLOCK,
    // Hero
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>`,
    `<td class="ci-hero" bgcolor="${NAVY}" style="background:${NAVY};background-image:linear-gradient(135deg,${NAVY_DEEP},${NAVY});border-radius:12px;border-bottom:5px solid ${GOLD};padding:28px;">`,
    eyebrow("New for our clubs", GOLD),
    `<div style="margin:0 0 10px;font-family:${FONT};font-size:26px;line-height:1.2;font-weight:800;color:#ffffff;">Welcome to ${product}</div>`,
    `<div style="font-family:${FONT};font-size:15px;line-height:1.55;color:#d6e4ec;">Everything your club needs, in one place. Enter it once, and stop rewriting it on paper and in several different spots.</div>`,
    `</td></tr></table>`,
    // Personal invite
    `<p style="margin:0 0 6px;font-family:${FONT};font-size:18px;line-height:1.4;font-weight:700;color:${NAVY_DEEP};">Hello ${escapeHtml(greetingName(model))}, you're invited.</p>`,
    paragraph(`${escapeHtml(model.invitedBy)} Setting up takes about 10 minutes. Have your phone with you. You'll use it for the last step.`),
    button("Create your account", model.signUpUrl),
    paragraph(`Use <b>${escapeHtml(model.email)}</b>. Your invite is tied to it. Already have ${/^[aeiou]/i.test(model.product) ? "an" : "a"} ${product} account? <a href="${escapeHtml(model.signInUrl)}" style="color:${NAVY};text-decoration:underline;">Sign in instead</a>, then do step 4. If you're asked for an emailed code, choose Send a new code.`, `margin:2px 0 22px;font-size:13px;color:${MUTED};`),
    // Steps
    eyebrow("Your 4 steps"),
    ...STEPS.map((item, index) => step(index + 1, item.title, item.text)),
    // Features
    `<div style="height:14px;line-height:14px;font-size:0;">&nbsp;</div>`,
    eyebrow("What you can do"),
    `<p style="margin:0 0 14px;font-family:${FONT};font-size:19px;line-height:1.3;font-weight:700;color:${NAVY_DEEP};">Everything in one place</p>`,
    featureGrid(features),
    ...(showsOptionalTools(model.role)
      ? [
        `<p style="margin:10px 0 8px;font-family:${FONT};font-size:14px;line-height:1.4;font-weight:700;color:${NAVY_DEEP};">Optional tools, one switch each in Club settings</p>`,
        `<div>${pills(OPTIONAL_TOOLS)}</div>`,
      ]
      : []),
    // What to do first
    `<div style="height:10px;line-height:10px;font-size:0;">&nbsp;</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;"><tr>`,
    `<td class="ci-note" style="background:${GOLD_SOFT};border-radius:12px;padding:14px 16px;font-family:${FONT};font-size:14px;line-height:1.5;color:${INK};">`,
    `<b class="ci-title" style="color:${NAVY_DEEP};">What to do first</b><br /><span class="ci-note-text" style="color:${INK};">${model.firstSteps.map((line) => escapeHtml(line.replace(/^-\s*/, ""))).join("<br />")}<br />Help guides with pictures are under Help on your account page.</span>`,
    `</td></tr></table>`,
    ...(model.expiryDays === null ? [] : [paragraph(`This invite expires in ${model.expiryDays} days.`, `font-size:14px;color:${MUTED};`)]),
    paragraph(contactHtml, "font-size:14px;"),
    paragraph("If you weren't expecting this, you can ignore it. Nothing happens unless you create an account with this email address.", `font-size:13px;color:${MUTED};`),
  ].join("\n");
}

export function buildClubInviteEmail(model: ClubInviteEmailModel) {
  return { subject: clubInviteSubject(model), bodyText: renderClubInviteText(model), bodyHtml: renderClubInviteHtml(model) };
}
