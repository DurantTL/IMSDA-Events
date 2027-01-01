/**
 * The one email layout (#1443). Every email the site sends is wrapped here: a navy header bar with the gold mark and
 * the header name, a white message card, and a footer that says who sent it, why the person got it and how to get help.
 * Table-based with inline styles and a 600px maximum width, because mail clients strip stylesheets and Outlook lays
 * out with Word's engine. There are no remote images, no web fonts and no tracking of any kind.
 *
 * Colors are inline (the light scheme), so every client shows a correct email. A `<style>` block in the head adds a
 * `prefers-color-scheme: dark` palette through class names for the clients that read it (iPhone Mail, Apple Mail,
 * Outlook for Mac); Gmail and Outlook for Windows repaint colors themselves.
 *
 * The body is always an already-rendered fragment. This file never parses Markdown and never touches the escaping
 * rules in `email-html.ts`; it escapes every value it adds itself (header name, help line, why line, links).
 * Anything that builds a full email document goes through `renderEmailLayoutDocument`, and
 * `tests/email-layout-guard-1443.test.ts` fails if a second one appears.
 */

import type { MessageTemplateKey } from "@prisma/client";
import { BRAND_EMAIL_SYMBOL_PATH } from "@/lib/brand";
import { EMAIL_LOOK_HEX, type EmailLook } from "@/modules/registration-themes/email-look";
import { escapeHtml, renderEmailBodyHtml, renderPreheaderHtml } from "@/modules/communications/email-html";
import {
  DEFAULT_EMAIL_LAYOUT_SETTINGS,
  emailHeaderSubline,
  emailSentByOrganization,
  emailHelpLine,
  type EmailLayoutSettings,
} from "@/modules/communications/email-layout-domain";

// ---------------------------------------------------------------------------------------------------------------
// Which header a template gets, and why the person got it.
// ---------------------------------------------------------------------------------------------------------------

export type EmailHeaderContext = "club" | "general";
/** "registration-dependent" is club when the registration belongs to a club, and event/general otherwise. */
export type EmailHeaderRule = EmailHeaderContext | "registration-dependent";

/**
 * Club context (Caleb, #1443): club roles and invites, the club director sign-in code, club forms, orders, monthly
 * records and year-end (no template of those exists yet; each gets "club" here when it does), and club registrations.
 * Exhaustive on purpose: TypeScript fails the build when a new template key is added without a decision here.
 */
export const EMAIL_HEADER_RULES: Record<MessageTemplateKey, EmailHeaderRule> = {
  REGISTRATION_CONFIRMATION_PAID: "registration-dependent",
  REGISTRATION_CONFIRMATION_UNPAID: "registration-dependent",
  WORKER_CONFIRMATION: "registration-dependent",
  INTERNAL_NEW_REGISTRATION: "registration-dependent",
  WAITLIST_JOINED: "registration-dependent",
  WAITLIST_PROMOTED: "registration-dependent",
  WAITLIST_REMOVED: "registration-dependent",
  REGISTRATION_CANCELLED: "registration-dependent",
  REGISTRATION_REACTIVATED: "registration-dependent",
  REGISTRATION_CONTACT_UPDATED: "registration-dependent",
  REGISTRATION_UPDATED: "registration-dependent",
  PAYMENT_RECEIPT: "registration-dependent",
  MERCHANDISE_RECEIPT: "registration-dependent",
  REFUND_NOTICE: "registration-dependent",
  BALANCE_REMINDER: "registration-dependent",
  REGISTRATION_TRANSFERRED_NEW_CONTACT: "registration-dependent",
  REGISTRATION_TRANSFERRED_PRIOR_CONTACT: "registration-dependent",
  ATTENDEE_SUBSTITUTED: "registration-dependent",
  SHIRT_SIZE_REQUEST: "registration-dependent",
  REGISTRATION_ACCESS_RECOVERY: "registration-dependent",
  EVENT_ANNOUNCEMENT: "registration-dependent",
  ACCOUNT_ACTIVATION: "general",
  ACCOUNT_PASSWORD_RESET: "general",
  ATTENDEE_EMAIL_VERIFICATION: "general",
  ATTENDEE_PASSWORD_RESET: "general",
  ATTENDEE_EDIT_VERIFICATION: "general",
  ATTENDEE_SIGN_IN_CODE: "club",
  ATTENDEE_TWO_STEP_RECOVERY_CODE: "general",
  ATTENDEE_TWO_STEP_RECOVERY_NOTICE: "general",
  SECURITY_CHECK_CODE: "general",
  REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED: "registration-dependent",
  CLUB_INVITE: "club",
  CLUB_ASSIGNMENTS: "club",
  CUSTOM_MESSAGE: "registration-dependent",
  CLUB_TEAM_ROLE_NOTIFICATION: "club",
  ACCOUNT_LOCKOUT: "general",
  ATTENDEE_LOCKOUT: "general",
  LOCATION_WAITLIST_DIGEST: "general",
  DEADLINE_REMINDER: "club",
  TEAM_PERMISSION_REQUEST: "club",
  MEMBER_TRANSFER_STARTED: "club",
  MEMBER_TRANSFER_COMPLETED: "club",
  CLUB_FORM_LINK: "club",
  CLUB_MADE_FORM_LINK: "club",
  CLUB_MADE_FORM_REPLY: "club",
  PARENT_SIGNUP_RECEIVED: "club",
  YOUTH_PARENT_APPROVAL: "club",
  PARENT_SIGNUP_DECLINED: "club",
  PARENT_SIGNUPS_HELD: "general",
  STAFF_REGISTRATION_DRAFT_LINK: "general",
  HEALTH_RECORD_LINK: "club",
  MODULE_REQUEST_SUBMITTED: "general",
  MODULE_REQUEST_DECIDED: "general",
  INVOICE_DELIVERY: "registration-dependent",
  LODGING_WAITLIST_OFFER: "registration-dependent",
  LODGING_ASSIGNMENT_NOTICE: "registration-dependent",
  LODGING_ROOMMATE_DECISION: "registration-dependent",
  NEW_CLUB_APPLICATION_SUBMITTED: "club",
  NEW_CLUB_APPLICATION_DECLINED: "club",
  NEW_CLUB_APPLICATION_INVITE: "club",
  VISITING_CLUB_INVITE: "club",
  VISITING_CLUB_APPROVED: "club",
  VISITING_CLUB_DECLINED: "club",
  HONOR_CLASS_WAITLIST_OFFER: "club",
  HONOR_CLASS_REQUIREMENTS: "club",
  HONOR_CLASS_PICKS_NOT_RESTORED: "club",
  CLUB_TEAM_ADVANCEMENT_NOTICE: "club",
  CLUB_FORM_SUBMITTED: "club",
  BAPTISM_FOLLOW_UP: "general",
  INFORMATION_FORM_SUBMITTED: "general",
  EVENT_DEBRIEF_INVITE: "general",
  EVENT_DEBRIEF_REMINDER: "general",
  CANCELLATION_REQUEST_RECEIVED: "registration-dependent",
  CANCELLATION_REQUEST_UPDATED: "registration-dependent",
  HONOR_INSTRUCTOR_CLASS_SUMMARY: "general",
  HONOR_INSTRUCTOR_CLASS_CHANGE: "general",
  HONOR_WATCH_SUMMARY: "general",
  SYSTEM_TEST_EMAIL: "general",
  CONFERENCE_CLUB_ORDER_SUBMITTED: "club",
  CONFERENCE_CLUB_ORDER_CONFIRMATION: "club",
  CONFERENCE_CLUB_ORDER_CANCELLED: "club",
  CLUB_FORM_DELETION_DECLINED: "club",
  ADVENTURER_REPORT_RETURNED: "club",
  MERCHANDISE_ORDER_CANCELLED: "registration-dependent",
  DAY_PASS_ORDER_CANCELLED: "general",
  MEAL_ORDER_CANCELLED: "registration-dependent",
  LODGING_WAITLIST_REMOVED: "registration-dependent",
  PROBLEM_REPORT_COPY: "general",
  SUPPORT_REQUEST_REPLY: "general",
  SUPPORT_REQUEST_ASSIGNED: "general",
  BLOCK_EMAIL_TEST: "general",
  STERLING_REMINDER: "club",
  MONTHLY_RECORD_REMINDER: "club",
  MONTHLY_RECORD_REMINDER_SUMMARY: "general",
  MONTHLY_REPORT_SUBMITTED_SUMMARY: "general",
  AREA_REVIEW_ITEMS_RETURNED: "club",
  AREA_REVIEW_RESUBMITTED: "general",
  CLUB_DRAFT_REMINDER: "club",
  CLUB_CALENDAR_REMINDER: "club",
  CLUB_MESSAGE: "club",
  YOUTH_DIRECTOR_MESSAGE: "club",
  CLUB_CHARGE_LINK: "club",
  CLUB_CHARGE_RECEIPT: "club",
  CLUB_CHARGE_PLAN_DUE: "club",
  CLUB_CHARGE_PLAN_REMINDER: "club",
  CLUB_AUTOPAY_CONFIRMATION: "club",
  CLUB_AUTOPAY_DECLINED: "club",
  CLUB_AUTOPAY_DIRECTOR: "club",
};

/** The header context for a template. An unknown key (a row from a newer version) is general, never an error. */
export function emailHeaderContext(
  templateKey: MessageTemplateKey | string,
  options: { clubRegistration?: boolean } = {},
): EmailHeaderContext {
  const rule = (EMAIL_HEADER_RULES as Record<string, EmailHeaderRule | undefined>)[templateKey];
  if (rule === "registration-dependent") return options.clubRegistration ? "club" : "general";
  return rule ?? "general";
}

/**
 * Whether a message is club mail beyond its template: a club registration, or an invoice sent to a club director (an
 * invoice row has no registration). Delivery and the staff previews both decide it here, so they cannot disagree.
 */
export function emailIsClubLinked(input: { clubRegistration?: boolean; recipientKind?: string | null }) {
  return Boolean(input.clubRegistration) || input.recipientKind === "CLUB_DIRECTOR";
}

/**
 * Whether an event message is club email: its header context is "club" (#283 follow-up). Delivery and the staff previews
 * both decide it here, so they cannot disagree about when the per-event "club emails use the registration look" switch applies.
 */
export function emailIsClubEmail(
  templateKey: MessageTemplateKey | string,
  input: { clubRegistration?: boolean; recipientKind?: string | null } = {},
) {
  return emailHeaderContext(templateKey, { clubRegistration: emailIsClubLinked(input) }) === "club";
}

/**
 * The look a staff email preview draws (#283). A look stamped on the message always wins (retries stay consistent). Otherwise
 * the current look applies only when the caller says the message or template would be stamped now (`useCurrentWhenUnstamped`),
 * and never to club email while the event's switch is off, as delivery decides it. Delivery and previews share
 * `emailIsClubEmail`, so they cannot disagree.
 */
export function previewEmailLookChoice<Look>(input: {
  templateKey: MessageTemplateKey | string;
  clubLinked?: boolean;
  stampedLook?: Look | null;
  currentLook?: Look | null;
  useCurrentWhenUnstamped: boolean;
  clubEmailsUseRegistrationLook?: boolean;
}): Look | null {
  if (input.stampedLook) return input.stampedLook;
  if (!input.useCurrentWhenUnstamped || !input.currentLook) return null;
  if (emailIsClubEmail(input.templateKey, { clubRegistration: input.clubLinked }) && !input.clubEmailsUseRegistrationLook) return null;
  return input.currentLook;
}

/** The header name for a context from the platform settings. */
export function emailHeaderName(settings: EmailLayoutSettings, context: EmailHeaderContext) {
  return context === "club" ? settings.clubHeaderName : settings.headerName;
}

const WHO = "{recipient}";

/**
 * "Why you got this", one plain sentence per template. `{recipient}` becomes the address the message went to where
 * that helps ("someone asked to sign in with ..."). Exhaustive for the same reason as the header rules.
 */
export const EMAIL_WHY_LINES: Record<MessageTemplateKey, string> = {
  REGISTRATION_CONFIRMATION_PAID: "You got this because you registered for an event.",
  REGISTRATION_CONFIRMATION_UNPAID: "You got this because you registered for an event.",
  WORKER_CONFIRMATION: "You got this because you signed up to help at an event.",
  INTERNAL_NEW_REGISTRATION: "You got this because you are on the staff list for an event and someone registered.",
  WAITLIST_JOINED: "You got this because you joined an event waitlist.",
  WAITLIST_PROMOTED: "You got this because you joined an event waitlist.",
  WAITLIST_REMOVED: "You got this because you joined an event waitlist.",
  REGISTRATION_CANCELLED: "You got this because a registration you are part of was cancelled.",
  REGISTRATION_REACTIVATED: "You got this because a registration you are part of was reactivated.",
  REGISTRATION_CONTACT_UPDATED: "You got this because the contact details on a registration you are part of were changed.",
  REGISTRATION_UPDATED: "You got this because a registration you are part of was changed.",
  PAYMENT_RECEIPT: "You got this because a payment was recorded on your registration.",
  MERCHANDISE_RECEIPT: "You got this because a merchandise order on your registration was paid or comped.",
  REFUND_NOTICE: "You got this because a refund was recorded on your registration.",
  BALANCE_REMINDER: "You got this because your registration still has a balance due.",
  REGISTRATION_TRANSFERRED_NEW_CONTACT: "You got this because a registration was transferred to you.",
  REGISTRATION_TRANSFERRED_PRIOR_CONTACT: "You got this because a registration you held was transferred to someone else.",
  ATTENDEE_SUBSTITUTED: "You got this because an attendee on your registration was substituted.",
  SHIRT_SIZE_REQUEST: "You got this because your registration needs a shirt size.",
  REGISTRATION_ACCESS_RECOVERY: `You got this because someone asked for a link to a registration using ${WHO}.`,
  EVENT_ANNOUNCEMENT: "You got this because you are registered for an event. Event staff send these updates to everyone registered.",
  ACCOUNT_ACTIVATION: "You got this because an account was set up for you on {product}.",
  ACCOUNT_PASSWORD_RESET: `You got this because someone asked to reset the password for ${WHO} on {product}.`,
  ATTENDEE_EMAIL_VERIFICATION: `You got this because someone asked to create an account on {product} with ${WHO}.`,
  ATTENDEE_PASSWORD_RESET: `You got this because someone asked to reset the password for ${WHO} on {product}.`,
  ATTENDEE_EDIT_VERIFICATION: "You got this because someone asked to change a registration while signed in to your {product} account.",
  ATTENDEE_SIGN_IN_CODE: `You got this because someone asked to sign in to {product} with ${WHO}.`,
  ATTENDEE_TWO_STEP_RECOVERY_CODE: `You got this because someone signed in to {product} as ${WHO} and asked to recover two-step sign-in.`,
  ATTENDEE_TWO_STEP_RECOVERY_NOTICE: `You got this because two-step sign-in was reset on the {product} account for ${WHO}.`,
  SECURITY_CHECK_CODE: `You got this because someone asked for a security code on {product} using ${WHO}.`,
  REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED: "You got this because you registered for an event and your church or organization is being billed.",
  CLUB_INVITE: "You got this because you were invited to a club role in {product}.",
  CLUB_ASSIGNMENTS: "You got this because you have a club role in {product}.",
  CUSTOM_MESSAGE: "You got this because event staff sent you a message through {product}.",
  CLUB_TEAM_ROLE_NOTIFICATION: "You got this because you were given a club role in {product}.",
  ACCOUNT_LOCKOUT: "You got this because sign-in to your {product} account was locked after too many failed tries.",
  ATTENDEE_LOCKOUT: "You got this because sign-in to your {product} account was locked after too many failed tries.",
  LOCATION_WAITLIST_DIGEST: "You got this because you coordinate or staff a location with a waitlist.",
  DEADLINE_REMINDER: "You got this because you are a club director or Area Coordinator and a conference deadline is coming up.",
  TEAM_PERMISSION_REQUEST: "You got this because you are the Area Coordinator, or event staff, for a team that needs permission.",
  MEMBER_TRANSFER_STARTED: "You got this because a member transfer involving your club was started.",
  MEMBER_TRANSFER_COMPLETED: "You got this because a member transfer involving your club was completed.",
  CLUB_FORM_LINK: "You got this because a club asked you to fill in a form.",
  CLUB_MADE_FORM_LINK: "You got this because a club asked you to fill in a form.",
  CLUB_MADE_FORM_REPLY: "You got this because the director of a club listed your address to hear when a family answers one of its forms.",
  PARENT_SIGNUP_RECEIVED: "You got this because someone used your address to sign a child up with a club.",
  YOUTH_PARENT_APPROVAL: "You got this because a child gave your address as their parent or guardian.",
  PARENT_SIGNUP_DECLINED: "You got this because you signed a child up with a club.",
  PARENT_SIGNUPS_HELD: "You got this because you are a system administrator.",
  STAFF_REGISTRATION_DRAFT_LINK: "You got this because event staff started a registration for you.",
  HEALTH_RECORD_LINK: "You got this because a club asked you to fill in a health record.",
  MODULE_REQUEST_SUBMITTED: "You got this because you are on the list for event module requests.",
  MODULE_REQUEST_DECIDED: "You got this because you asked for an event module to be turned on.",
  INVOICE_DELIVERY: "You got this because you are the billing contact, or a club director, for an invoice.",
  LODGING_WAITLIST_OFFER: "You got this because your registration is on a lodging waitlist.",
  LODGING_ASSIGNMENT_NOTICE: "You got this because lodging was assigned on your registration.",
  LODGING_ROOMMATE_DECISION: "You got this because your registration asked to room with someone and the event team decided.",
  NEW_CLUB_APPLICATION_SUBMITTED: "You got this because you are on the list for new club applications.",
  NEW_CLUB_APPLICATION_DECLINED: "You got this because you applied to start a new club.",
  NEW_CLUB_APPLICATION_INVITE: "You got this because you were invited to apply to start a new club.",
  VISITING_CLUB_INVITE: "You got this because you were invited to bring a visiting club to an event.",
  VISITING_CLUB_APPROVED: "You got this because you asked to bring a visiting club to an event.",
  VISITING_CLUB_DECLINED: "You got this because you asked to bring a visiting club to an event.",
  HONOR_CLASS_WAITLIST_OFFER: "You got this because you are the director of a club with youth on an Honors class waitlist.",
  HONOR_CLASS_REQUIREMENTS: "You got this because you registered someone for an Honors class that asks them to bring or do something.",
  HONOR_CLASS_PICKS_NOT_RESTORED: "You got this because you are the director of a club whose registration came back without some Honors class picks.",
  CLUB_TEAM_ADVANCEMENT_NOTICE: "You got this because you are the director of a team in an event with levels.",
  CLUB_FORM_SUBMITTED: "You got this because you are on the alert list for a club form.",
  BAPTISM_FOLLOW_UP: "You got this because you are the event lead for a club event that has baptism follow-up on, or the pastor of the church that sponsors a club registered for it.",
  INFORMATION_FORM_SUBMITTED: "You got this because you are on the alert list for an information form.",
  EVENT_DEBRIEF_INVITE: "You got this because you helped run, or took part in as a club director, an event whose debrief is switched on.",
  EVENT_DEBRIEF_REMINDER: "You got this because you helped run, or took part in as a club director, an event whose debrief is switched on, and have not answered it yet.",
  CANCELLATION_REQUEST_RECEIVED: "You got this because a cancellation was requested on your registration.",
  CANCELLATION_REQUEST_UPDATED: "You got this because a cancellation request on your registration changed.",
  HONOR_INSTRUCTOR_CLASS_SUMMARY: "You got this because you teach an Honors class.",
  HONOR_INSTRUCTOR_CLASS_CHANGE: "You got this because you teach an Honors class and asked to hear about changes right away.",
  HONOR_WATCH_SUMMARY: "You got this because you are on the Honors watch list for an event.",
  SYSTEM_TEST_EMAIL: "You got this because a system administrator sent a test email to this address.",
  CONFERENCE_CLUB_ORDER_SUBMITTED: "You got this because you are on the list for conference club orders (patches and pins).",
  CONFERENCE_CLUB_ORDER_CONFIRMATION: "You got this because you are the director of a club that ordered patches and pins from the conference.",
  CONFERENCE_CLUB_ORDER_CANCELLED: "You got this because you are the director or deputy of a club whose patches and pins order was cancelled.",
  CLUB_FORM_DELETION_DECLINED: "You got this because you are the director or deputy of a club that asked for a filled form to be deleted.",
  ADVENTURER_REPORT_RETURNED: "You got this because you are the director or deputy of a club, and your Area Coordinator returned its Adventurer monthly report.",
  MERCHANDISE_ORDER_CANCELLED: "You got this because you placed a merchandise order and the event team cancelled it.",
  DAY_PASS_ORDER_CANCELLED: "You got this because you ordered day passes and the event team cancelled the order.",
  MEAL_ORDER_CANCELLED: "You got this because a meal order on your registration was cancelled.",
  LODGING_WAITLIST_REMOVED: "You got this because your registration was on a lodging waitlist.",
  PROBLEM_REPORT_COPY: "You got this because this address was given when a question, problem or idea was sent to us.",
  SUPPORT_REQUEST_ASSIGNED: "You got this because you are the youth director or Clubs Administrator and a support request is for you.",
  SUPPORT_REQUEST_REPLY: "You got this because a question, problem or idea was sent with this address or from your account and our team replied, or because our team copied you, as an adult, on a reply to a young person.",
  BLOCK_EMAIL_TEST: "You got this because a staff member sent a test of an email draft to this address. It went to this one address only.",
  STERLING_REMINDER: "You got this because you are a club director, or a volunteer with a club, and conference staff sent a Sterling Volunteers reminder.",
  MONTHLY_RECORD_REMINDER: "You got this because you are the director or deputy of a club whose Monthly Record for last month is not submitted yet. The conference Clubs Administrator can turn these reminders off.",
  MONTHLY_REPORT_SUBMITTED_SUMMARY: "You got this because a conference Clubs Administrator added your address to the Monthly Record submission summary. They can remove it on the Review monthly records page.",
  MONTHLY_RECORD_REMINDER_SUMMARY: "You got this because you are an Area Coordinator and clubs were reminded about last month's Monthly Record. The conference Clubs Administrator can turn these reminders off.",
  AREA_REVIEW_ITEMS_RETURNED: "You got this because you are the director or deputy of a club, and your Area Coordinator returned items on its Monthly Record. The conference Clubs Administrator controls whether Area Coordinators review Monthly Records.",
  AREA_REVIEW_RESUBMITTED: "You got this because you are an Area Coordinator and a club you returned Monthly Record items for has submitted the record again.",
  CLUB_DRAFT_REMINDER: "You got this because you are a director or deputy of a club with an unfinished registration for an event.",
  CLUB_CALENDAR_REMINDER: "You got this because you are the director or deputy of a club that turned on calendar reminders, and a meeting, outing or deadline on its calendar is coming up. You can turn these reminders off on the club calendar page.",
  CLUB_MESSAGE: "You got this because you are a parent or guardian, or an adult, on a club's roster, and the club's director or deputy sent a message to the club's people.",
  YOUTH_DIRECTOR_MESSAGE: "You got this because your family agreed that the conference youth director may contact you directly. The parent who filled in the membership form can remove that choice from their account, or any parent can ask the club director to remove it.",
  CLUB_CHARGE_LINK: "You got this because a club's director or deputy typed your email address to send you a private link for paying the club by card.",
  CLUB_CHARGE_RECEIPT: "You got this because you paid a club by card online and gave this address for the receipt.",
  CLUB_CHARGE_PLAN_DUE: "You got this because a club\'s director or deputy set up a payment plan and typed your email address for its payment links.",
  CLUB_CHARGE_PLAN_REMINDER: "You got this because a club\'s director or deputy set up a payment plan and typed your email address for its payment links.",
  CLUB_AUTOPAY_CONFIRMATION: "You got this because you agreed to automatic charges while paying a club by card, and gave this address.",
  CLUB_AUTOPAY_DECLINED: "You got this because you agreed to automatic charges while paying a club by card, and gave this address.",
  CLUB_AUTOPAY_DIRECTOR: "You got this because you are the director or deputy of a club whose payment plan has an automatic charge that did not go through.",
};

/** The why line for a club calendar reminder sent to a registrar or reporter (#1999); the director's is in EMAIL_WHY_LINES. */
export const CLUB_CALENDAR_STAFF_WHY_LINE = "You got this because your club's director or deputy turned on calendar reminders for registrars and reporters, and something on its calendar is coming up. You can stop them from the link in this email.";

/** The why line for a club calendar reminder sent to a parent or guardian (#1999). */
export const CLUB_CALENDAR_FAMILY_WHY_LINE = "You got this because you are a parent or guardian on a club's roster, and the club's director or deputy turned on calendar reminders for families. You can stop them from the link in this email.";

const GENERIC_WHY = "You got this because of something you did on {product}.";
const PRODUCT = "{product}";

export function emailWhyLine(
  templateKey: MessageTemplateKey | string | null | undefined,
  recipientEmail?: string | null,
  productName: string = DEFAULT_EMAIL_LAYOUT_SETTINGS.productName,
) {
  const line = (templateKey ? (EMAIL_WHY_LINES as Record<string, string | undefined>)[templateKey] : undefined) ?? GENERIC_WHY;
  return line.replace(WHO, recipientEmail?.trim() || "this address").split(PRODUCT).join(productName);
}

// ---------------------------------------------------------------------------------------------------------------
// Footer content, shared by the HTML and the plain-text part so the two cannot drift.
// ---------------------------------------------------------------------------------------------------------------

export type EmailFooterContent = {
  context: EmailHeaderContext;
  headerName: string;
  whyLine: string;
  /** Null when there is nothing honest to say (see `emailHelpLine`). */
  helpLine: string | null;
  /** The organization the message is sent for, and the header's second line (null hides it); the stored logo address, if any (#2026). */
  organizationName: string;
  subline: string | null;
  logoUrl: string | null;
  /** The product's name: an account email's closing line is dropped because the footer says who sent it. */
  productName: string;
};

/**
 * Everything the footer and header need for one message. Registration and event email keep the event's own contact:
 * a message queued under an event with a reply-to address says "Questions about this event? Email ...", and falls
 * back to the platform help contact only when the event has none.
 */
export function emailLayoutContent(input: {
  templateKey?: MessageTemplateKey | string | null;
  settings?: EmailLayoutSettings;
  clubRegistration?: boolean;
  recipientEmail?: string | null;
  replyToEmail?: string | null;
  /** True when the message belongs to an event (an event outbox row), whose own contact is its reply-to address. */
  eventScoped?: boolean;
  /** Replaces the why line for a message whose reason differs by recipient. */
  whyLineOverride?: string | null;
}): EmailFooterContent {
  const settings = input.settings ?? DEFAULT_EMAIL_LAYOUT_SETTINGS;
  const context = input.templateKey ? emailHeaderContext(input.templateKey, { clubRegistration: input.clubRegistration }) : "general";
  const replyTo = input.replyToEmail?.trim() || null;
  const helpLine = input.eventScoped && replyTo
    ? `Questions about this event? Email ${replyTo}.`
    : emailHelpLine({ email: settings.helpEmail, phone: settings.helpPhone, replyToEmail: replyTo });
  const headerName = emailHeaderName(settings, context);
  return {
    context,
    headerName,
    whyLine: input.whyLineOverride ?? emailWhyLine(input.templateKey, input.recipientEmail, settings.productName),
    helpLine,
    organizationName: settings.organizationName,
    subline: emailHeaderSubline(headerName, settings),
    logoUrl: settings.logoUrl,
    productName: settings.productName,
  };
}

/**
 * The header name, why line and help line for a staff preview, decided by the same functions delivery uses
 * (`emailIsClubLinked`, `emailLayoutContent`), so a preview shows the header that is sent.
 */
export function emailPreviewLayout(
  settings: EmailLayoutSettings,
  templateKey: string,
  replyToEmail: string | null,
  recipientEmail: string,
  clubLinked = false,
) {
  const layout = emailLayoutContent({ templateKey, settings, clubRegistration: clubLinked, replyToEmail, recipientEmail, eventScoped: true });
  return {
    headerName: layout.headerName,
    whyLine: layout.whyLine,
    helpLine: layout.helpLine,
    organizationName: layout.organizationName,
    subline: layout.subline,
    logoUrl: layout.logoUrl,
    productName: layout.productName,
  };
}

/** `Sent by <name> · <organization>`; just `Sent by <name>` when the name is the organization or there is none. */
export function emailSentByLine(headerName: string, organizationName = "") {
  const organization = organizationName ? emailSentByOrganization(headerName, organizationName) : null;
  return organization ? `Sent by ${headerName} \u00b7 ${organization}` : `Sent by ${headerName}`;
}

/**
 * The block appended to the plain-text part: `--`, who sent it, why, and help. With `separator: false` the text already
 * ends in its own `--` block (an announcement's unsubscribe line), so the lines continue that one.
 */
export function emailPlainTextFooter(content: Pick<EmailFooterContent, "headerName" | "whyLine" | "helpLine"> & Partial<Pick<EmailFooterContent, "organizationName" | "productName">>, options: { separator?: boolean } = {}) {
  return [
    ...(options.separator === false ? [] : ["--"]),
    emailSentByLine(content.headerName, content.organizationName),
    content.whyLine,
    ...(content.helpLine ? [content.helpLine] : []),
  ].join("\n");
}

/** The text part with the footer block under it. */
export function appendEmailPlainTextFooter(
  bodyText: string,
  content: Pick<EmailFooterContent, "headerName" | "whyLine" | "helpLine"> & Partial<Pick<EmailFooterContent, "organizationName" | "productName">>,
  options: { separator?: boolean } = {},
) {
  // The closing "IMAdventist" line of the account emails is the footer's job now, and would contradict a renamed header.
  const closings = [...SIGNATURE_NAMES, content.productName ?? ""].filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const body = bodyText.replace(/\s+$/, "").replace(new RegExp(`(^|\\n\\n)(?:${closings.join("|")})$`), "");
  return `${body.replace(/\s+$/, "")}\n\n${emailPlainTextFooter(content, options)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// The HTML.
// ---------------------------------------------------------------------------------------------------------------

const FONT = "'Segoe UI', Arial, Helvetica, sans-serif";

/** The two palettes from the approved mockup. Light is inline in the HTML; dark is the class block in the head. */
export const EMAIL_PALETTE = {
  light: {
    bg: "#f4f7f8", card: "#ffffff", line: "#dce6ea", ink: "#243640", muted: "#536872", head: "#003b5c",
    eyebrow: "#582c83", codeBg: "#e6f0f4", codeLine: "#b9cfda", codeInk: "#003b5c", btnBg: "#003b5c", btnInk: "#ffffff",
    link: "#003b5c", bar: "#003b5c", barInk: "#ffffff", barSub: "#c9dbe4", gold: "#f0b323", markInk: "#002c45",
    noteBg: "#f1eaf7", noteLine: "#d9c7ea",
  },
  dark: {
    bg: "#0d1418", card: "#172227", line: "#2b3a42", ink: "#e3eaed", muted: "#a3b4bc", head: "#ffffff",
    eyebrow: "#c9a6ec", codeBg: "#0f2a3a", codeLine: "#2d5168", codeInk: "#ffffff", btnBg: "#1f6b94", btnInk: "#ffffff",
    link: "#8cc8ea", bar: "#002c45", barInk: "#ffffff", barSub: "#9fb8c6", gold: "#f0b323", markInk: "#002c45",
    noteBg: "#241a33", noteLine: "#45335c",
  },
} as const;

const L = EMAIL_PALETTE.light;
const D = EMAIL_PALETTE.dark;

/**
 * Dark colors for the clients that honor `prefers-color-scheme`. `!important` beats the inline light colors. An event's look
 * (`themed`) keeps its own bar and button backgrounds (its main color already passes white-text contrast), so those rules,
 * and the bar's two text colors that were chosen for the navy bar, are left out; everything else is the same.
 */
function darkModeCss(themed: boolean, callout: boolean) {
  return [
    ":root{color-scheme:light dark;supported-color-schemes:light dark;}",
    "@media (prefers-color-scheme: dark){",
    `.em-bg{background:${D.bg}!important;}`,
    `.em-card{background:${D.card}!important;border-color:${D.line}!important;}`,
    ...(themed ? [] : [
      `.em-bar{background:${D.bar}!important;}`,
      `.em-bar-name{color:${D.barInk}!important;}`,
      `.em-bar-sub{color:${D.barSub}!important;}`,
    ]),
    `.em-muted{color:${D.muted}!important;}`,
    `.em-ink{color:${D.ink}!important;}`,
    `.em-link{color:${D.link}!important;}`,
    `.em-body p,.em-body li,.em-body span{color:${D.ink}!important;}`,
    `.em-body h1,.em-body h2,.em-body h3{color:${D.head}!important;}`,
    `.em-body a{color:${D.link}!important;}`,
    `.em-body code{background:${D.codeBg}!important;color:${D.ink}!important;}`,
    `.em-body hr{border-top-color:${D.line}!important;}`,
    ...(themed ? [] : [`.em-body td[bgcolor]${callout ? ":not(.em-callout)" : ""}{background:${D.btnBg}!important;}`]),
    `.em-body a.em-btn-a{color:${D.btnInk}!important;}`,
    ...(themed ? [] : [`.em-btn{background:${D.btnBg}!important;}`]),
    `.em-code{background:${D.codeBg}!important;border-color:${D.codeLine}!important;}`,
    `.em-code-ink{color:${D.codeInk}!important;}`,
    ...(callout ? [
      `.em-body .em-callout{background:${D.noteBg}!important;border-left-color:${D.link}!important;}`,
      `.em-body .em-callout a{color:${D.link}!important;}`,
    ] : []),
    `.em-note{background:${D.noteBg}!important;border-color:${D.noteLine}!important;}`,
    `.em-note-title{color:${D.head}!important;}`,
    "}",
  ].join("\n");
}

// The highlighted-callout rules (#837) are added only to a message that has a callout, so every other email is unchanged.
const DARK_MODE_CSS = darkModeCss(false, false);
const THEMED_DARK_MODE_CSS = darkModeCss(true, false);
const DARK_MODE_CSS_CALLOUT = darkModeCss(false, true);
const THEMED_DARK_MODE_CSS_CALLOUT = darkModeCss(true, true);

const BODY_PARAGRAPH_STYLE = `margin:0 0 14px;font-size:15px;line-height:1.6;color:#22333b;`;

function renderBulletproofButton(label: string, href: string) {
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 12px;"><tr>`,
    `<td align="center" bgcolor="${L.btnBg}" class="em-btn" style="background:${L.btnBg};border-radius:10px;mso-padding-alt:14px 26px;">`,
    `<a href="${href}" target="_blank" class="em-btn-a" style="display:inline-block;padding:14px 26px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:bold;color:${L.btnInk};text-decoration:none;border-radius:10px;">${label}</a>`,
    `</td></tr></table>`,
    `<p class="em-muted" style="margin:0 0 20px;font-family:${FONT};font-size:13px;line-height:1.5;color:${L.muted};">Button not working? Paste this link into your browser:<br><a href="${href}" class="em-link" style="color:${L.link};word-break:break-all;">${href}</a></p>`,
  ].join("");
}

/**
 * The button `renderEmailBodyHtml` makes, matched by its exact shape and rewritten into the layout's button with the
 * "Button not working?" fallback. Only that exact markup is touched, so nothing a body contains can match; the URL
 * and text are carried over exactly as the renderer escaped and validated them. Only web links get a fallback.
 */
const RENDERED_BUTTON_PATTERN = /<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;"><tr><td align="center" bgcolor="#0f6f8c" style="[^"]*"><a href="([^"]*)" target="_blank" style="[^"]*">([^<]*)<\/a><\/td><\/tr><\/table>/g;

function restyleRenderedButtons(bodyHtml: string) {
  return bodyHtml.replace(RENDERED_BUTTON_PATTERN, (match, href: string, label: string) => (
    /^https?:\/\//i.test(href) ? renderBulletproofButton(label, href) : match
  ));
}

/**
 * An event's look, accepted only when both colors are exactly `#rrggbb`, and its logo only when it is an http(s) address
 * with no characters that could leave an attribute. Anything else is dropped here, so a bad value gives the platform layout.
 */
function validEventLook(look: EmailLook | null | undefined): EmailLook | null {
  if (!look || !EMAIL_LOOK_HEX.test(look.primary) || !EMAIL_LOOK_HEX.test(look.accent)) return null;
  const eventName = oneLine(look.eventName ?? "");
  if (!eventName) return null;
  const logo = look.logo && /^https?:\/\/[^\s<>"'\\]+$/i.test(look.logo.src) && oneLine(look.logo.alt ?? "")
    ? { src: look.logo.src, alt: oneLine(look.logo.alt) }
    : undefined;
  return { primary: look.primary, accent: look.accent, eventName, ...(logo ? { logo } : {}) };
}

/**
 * Gives the buttons and links the layout and the body renderers wrote the event's main color. Only the exact strings those
 * writers produce are replaced; the replacement is a validated hex color.
 */
function applyLookToBody(bodyHtml: string, primary: string) {
  return bodyHtml
    .replaceAll(`bgcolor="${L.btnBg}" class="em-btn" style="background:${L.btnBg};`, `bgcolor="${primary}" class="em-btn" style="background:${primary};`)
    .replaceAll(`class="em-link" style="color:${L.link};word-break:break-all;"`, `class="em-link" style="color:${primary};word-break:break-all;"`)
    .replaceAll("color:#0f6f8c;text-decoration:underline;", `color:${primary};text-decoration:underline;`);
}

export type EmailLayoutInput = {
  /** Shown in the client's tab and read by screen readers. */
  title: string;
  /** A Markdown body, rendered by `renderEmailBodyHtml`. */
  body?: string;
  /** An already-rendered body fragment (what delivery uses), wrapped as it is. */
  bodyHtml?: string;
  /** Extra plain line at the end of the footer. Escaped, never parsed. */
  footer?: string | null;
  /** The inbox preview line (#836), hidden in the opened email. */
  preheader?: string | null;
  /** The name in the header bar and the "Sent by" line. Defaults to the platform default. */
  headerName?: string;
  /** The organization named in "Sent by <name> for <organization>" and under the name in the header (#2026). Absent leaves both out. */
  organizationName?: string;
  /** The line under the name in the header. Undefined shows the organization name; null hides the line. */
  subline?: string | null;
  /** The organization's stored logo address (#2026): used in the header in place of the product symbol. Only a web address, or a path on the calendar's site, is used. */
  logoUrl?: string | null;
  /** The product's name, for the header link's label ("<product> calendar"); the header name when absent. */
  productName?: string;
  /** "Why you got this". Defaults to a generic line. */
  whyLine?: string | null;
  /** The help sentence. Undefined takes the platform default contact; null leaves the line out. */
  helpLine?: string | null;
  /** An announcement's unsubscribe page, as a link in the footer. Only a web address is used. */
  unsubscribeUrl?: string | null;
  /** The site's public calendar, as an absolute address (`${APP_BASE_URL}/calendar`, #1496). The header mark and name link to it. Only a web address is used. */
  calendarUrl?: string | null;
  /**
   * The event's registration look (#283): its main color on the header bar and the buttons and links, its accent under the
   * header, and its logo or event name in place of the header name. Absent, or with a value that is not a plain `#rrggbb`,
   * the platform layout is written exactly as before.
   */
  eventLook?: EmailLook | null;
};

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function footerParagraph(text: string, last = false) {
  return `<p class="em-muted" style="margin:0 0 ${last ? "0" : "6px"};">${escapeHtml(text)}</p>`;
}

/** The complete email document. The only function in the codebase that writes `<!DOCTYPE html>` for an email. */
export function renderEmailLayoutDocument(input: EmailLayoutInput) {
  const title = escapeHtml(input.title.trim());
  const headerName = oneLine(input.headerName ?? "") || DEFAULT_EMAIL_LAYOUT_SETTINGS.headerName;
  const look = validEventLook(input.eventLook);
  const barColor = look?.primary ?? L.bar;
  const barBorder = look?.accent ?? L.gold;
  const linkColor = look?.primary ?? L.link;
  const whyLine = input.whyLine === undefined || input.whyLine === null ? GENERIC_WHY.replace(PRODUCT, oneLine(input.productName ?? "") || headerName) : oneLine(input.whyLine);
  const helpLine = input.helpLine === undefined
    ? emailHelpLine({ email: DEFAULT_EMAIL_LAYOUT_SETTINGS.helpEmail, phone: DEFAULT_EMAIL_LAYOUT_SETTINGS.helpPhone })
    : input.helpLine;
  const unsubscribe = input.unsubscribeUrl && /^https?:\/\/[^\s<>"']+$/i.test(input.unsubscribeUrl.trim())
    ? input.unsubscribeUrl.trim()
    : null;
  const calendar = input.calendarUrl && /^https?:\/\/[^\s<>"']+$/i.test(input.calendarUrl.trim())
    ? escapeHtml(input.calendarUrl.trim())
    : null;
  // An explicit colour beside `inherit`, so Outlook does not paint the anchor link-blue.
  const brandLink = (inner: string, ink: string, label?: string) =>
    calendar
      ? `<a href="${calendar}"${label ? ` aria-label="${label}"` : ""} style="color:${ink};color:inherit;text-decoration:none;">${inner}</a>`
      : inner;
  // The approved symbol is served from the same site as the calendar link; without that address there is no absolute image URL, so only the name shows.
  const calendarOrigin = calendar ? new URL(calendar.replace(/&amp;/g, "&")).origin : null;
  const organizationName = oneLine(input.organizationName ?? "");
  const subline = input.subline === undefined
    ? (organizationName ? emailHeaderSubline(headerName, { organizationName, regionLine: null }) : null)
    : input.subline;
  const sentByOrganization = organizationName ? emailSentByOrganization(headerName, organizationName) : null;
  const storedLogo = input.logoUrl?.trim() ?? "";
  // A stored logo is used as it is when it is a web address; a path is served from the site's own address; the product's symbol is the fallback.
  const symbolUrl = /^https?:\/\/[^\s<>"']+$/i.test(storedLogo)
    ? escapeHtml(storedLogo)
    : calendarOrigin
      ? `${calendarOrigin}${storedLogo.startsWith("/") && !storedLogo.startsWith("//") && !/[\s<>"']/.test(storedLogo) ? escapeHtml(storedLogo) : BRAND_EMAIL_SYMBOL_PATH}`
      : null;
  // Outlook ignores a CSS width, so the default symbol (square) keeps its width attribute; a stored logo has its own shape.
  const defaultSymbol = Boolean(symbolUrl && symbolUrl.endsWith(BRAND_EMAIL_SYMBOL_PATH));
  const preheaderHtml = renderPreheaderHtml(input.preheader);
  const restyledBody = restyleRenderedButtons(input.bodyHtml ?? renderEmailBodyHtml(input.body ?? ""));
  const bodyHtml = look ? applyLookToBody(restyledBody, look.primary) : restyledBody;
  const footerLines = [
    `<p class="em-muted" style="margin:0 0 6px;">Sent by <b class="em-ink" style="color:${L.ink};">${escapeHtml(headerName)}</b>${sentByOrganization ? ` &middot; ${escapeHtml(sentByOrganization)}` : ""}</p>`,
    ...(whyLine ? [footerParagraph(whyLine)] : []),
    ...(helpLine ? [footerParagraph(helpLine, !unsubscribe && !input.footer?.trim())] : []),
    ...(unsubscribe
      ? [`<p class="em-muted" style="margin:6px 0 0;"><a href="${escapeHtml(unsubscribe)}" class="em-link" style="color:${linkColor};text-decoration:underline;">Unsubscribe or change your email preferences</a></p>`]
      : []),
    ...(input.footer?.trim() ? [`<p class="em-muted" style="margin:6px 0 0;">${escapeHtml(oneLine(input.footer))}</p>`] : []),
  ];
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="color-scheme" content="light dark" />',
    '<meta name="supported-color-schemes" content="light dark" />',
    `<title>${title}</title>`,
    `<style>${bodyHtml.includes('class="em-callout"') ? (look ? THEMED_DARK_MODE_CSS_CALLOUT : DARK_MODE_CSS_CALLOUT) : (look ? THEMED_DARK_MODE_CSS : DARK_MODE_CSS)}</style>`,
    "</head>",
    `<body class="em-bg" style="margin:0;padding:0;background:${L.bg};-webkit-font-smoothing:antialiased;">`,
    ...(preheaderHtml ? [preheaderHtml] : []),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.bg}" class="em-bg" style="background:${L.bg};">`,
    '<tr><td align="center" style="padding:28px 12px 36px;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">',
    `<tr><td bgcolor="${barColor}" class="em-bar" style="background:${barColor};border-radius:12px 12px 0 0;border-bottom:4px solid ${barBorder};padding:16px 24px;">`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>',
    ...(symbolUrl && !look?.logo ? [`<td height="34" valign="middle" style="height:34px;">${brandLink(`<img src="${symbolUrl}" ${defaultSymbol ? 'width="34" ' : ""}height="34" alt="" style="display:block;height:34px;${defaultSymbol ? "width:34px;" : "width:auto;max-width:160px;"}border:0;" />`, L.barInk, escapeHtml(`${oneLine(input.productName ?? "") || headerName} calendar`))}</td>`] : []),
    `<td style="padding-left:${symbolUrl && !look?.logo ? 12 : 0}px;font-family:${FONT};">`,
    ...(calendar ? [`<a href="${calendar}" style="color:${L.barInk};color:inherit;text-decoration:none;display:block;">`] : []),
    ...(look?.logo
      ? [`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 6px;"><tr><td bgcolor="#ffffff" style="background:#ffffff;border-radius:8px;padding:6px 10px;"><img src="${escapeHtml(look.logo.src)}" height="48" alt="${escapeHtml(look.logo.alt)}" style="display:block;height:48px;width:auto;max-width:480px;border:0;" /></td></tr></table>`]
      : [`<div class="em-bar-name" style="font-size:18px;line-height:20px;font-weight:bold;color:${L.barInk};">${escapeHtml(look ? look.eventName : headerName)}</div>`]),
    ...(subline ? [`<div class="em-bar-sub" style="font-size:12px;line-height:16px;color:${look ? L.barInk : L.barSub};">${escapeHtml(subline)}</div>`] : []),
    ...(calendar ? ["</a>"] : []),
    "</td></tr></table>",
    "</td></tr>",
    `<tr><td bgcolor="${L.card}" class="em-card em-body" style="background:${L.card};border:1px solid ${L.line};border-top:0;border-radius:0 0 12px 12px;padding:28px 28px 16px;font-family:${FONT};">`,
    bodyHtml,
    "</td></tr>",
    `<tr><td style="padding:20px 8px 0;font-family:${FONT};font-size:13px;line-height:1.55;color:${L.muted};">`,
    ...footerLines,
    "</td></tr>",
    "</table>",
    "</td></tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// A body for messages that have only text (account email and other server-written messages).
// ---------------------------------------------------------------------------------------------------------------

export type PlainBodyOptions = {
  /**
   * A server-generated block shown large in a box in place of the paragraph that is exactly `code` (the sign-in code).
   * `code` must be letters, digits and spaces only; anything else is shown as an ordinary paragraph.
   */
  codeBox?: { code: string; caption: string } | null;
  /** A line `Label: https://...` becomes a button only when its address is on one of these origins (the site's own). */
  buttonOrigins?: readonly string[];
  /** The product's name from the settings: a closing line that is just this name is dropped (the footer says who sent it). */
  productName?: string;
};

const CODE_BOX_PATTERN = /^[0-9A-Za-z ]{1,16}$/;
const URL_PATTERN = /https?:\/\/[^\s<>"'()]+/gi;
const TRAILING_URL_PUNCTUATION = /[.,;:!?]+$/;
const LABELLED_URL_LINE = /^(.{1,80}?):\s+(https?:\/\/[^\s<>"']+)$/i;
/** Closing lines of older stored messages; the current product name is added from the settings. */
const SIGNATURE_NAMES = ["IMAdventist", "IMSDA Events"];

/** A line with the site's own web addresses turned into links. Plain text only: no Markdown, nothing else is linked. */
function linkifyLine(line: string, origins: readonly string[] = []) {
  let html = "";
  let last = 0;
  for (const match of line.matchAll(URL_PATTERN)) {
    const trimmed = match[0].replace(TRAILING_URL_PUNCTUATION, "");
    const start = match.index ?? 0;
    // Only the site's own addresses are links; any other address stays plain text.
    const href = ownUrl(trimmed, origins);
    if (!href) continue;
    html += escapeHtml(line.slice(last, start));
    html += `<a href="${escapeHtml(href)}" class="em-link" style="color:#0f6f8c;text-decoration:underline;">${escapeHtml(href)}</a>`;
    last = start + trimmed.length;
  }
  return html + escapeHtml(line.slice(last));
}

/**
 * The normalized address when `raw` is an http(s) address on exactly one of the site's origins, else null. The address is
 * parsed once and the parsed `href` is what is written, so what is checked is what is linked. A backslash (which the URL
 * parser reads as a slash), a user name or a password (`https://site@evil/`) is refused.
 */
function ownUrl(raw: string, origins: readonly string[]) {
  if (raw.includes("\\")) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    return origins.includes(url.origin) ? url.href : null;
  } catch {
    return null;
  }
}

function isNoteTitle(line: string) {
  if (line.length > 70 || !/^[A-Z]/.test(line)) return false;
  const bare = line.replace(/:$/, "");
  if (/[.,;:!]$/.test(bare) || bare.includes(":") || bare.split(/\s+/).length > 12) return false;
  return true;
}

/**
 * The HTML body for a message that was written as plain text. It never reads Markdown: each paragraph is escaped as
 * text, so a name or club title typed by a person cannot become a link, an image or markup. The first short line is the
 * heading, a short title line over more text becomes a note box, and a `Label: address` line on the site's own origin
 * becomes a button. The paragraph holding the sign-in code becomes the code box.
 */
export function plainTextToEmailBodyHtml(text: string, options: PlainBodyOptions = {}) {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n{2,}/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()).filter(Boolean))
    .filter((lines) => lines.length > 0);
  while (paragraphs.length > 1) {
    const lastParagraph = paragraphs[paragraphs.length - 1];
    if (lastParagraph.length === 1 && (SIGNATURE_NAMES.includes(lastParagraph[0]) || lastParagraph[0] === options.productName)) paragraphs.pop();
    else break;
  }
  // "Open your private link:" with the address on the next line or in the next paragraph is one labelled address.
  for (let i = 0; i < paragraphs.length; i += 1) {
    const lines = paragraphs[i];
    const next = paragraphs[i + 1];
    const last = lines[lines.length - 1];
    if (last.endsWith(":") && next && /^https?:\/\/\S+$/.test(next[0])) {
      const merged = `${last} ${next[0]}`;
      const rest = next.slice(1);
      const replacement = [...(lines.length > 1 ? [lines.slice(0, -1)] : []), [merged], ...(rest.length ? [rest] : [])];
      paragraphs.splice(i, 2, ...replacement);
    } else if (lines.length > 1) {
      const at = lines.findIndex((line, j) => line.endsWith(":") && /^https?:\/\/\S+$/.test(lines[j + 1] ?? ""));
      if (at >= 0) {
        const replacement = [...(at > 0 ? [lines.slice(0, at)] : []), [`${lines[at]} ${lines[at + 1]}`], ...(lines.length > at + 2 ? [lines.slice(at + 2)] : [])];
        paragraphs.splice(i, 1, ...replacement);
      }
    }
  }
  const codeBox = options.codeBox && CODE_BOX_PATTERN.test(options.codeBox.code) ? options.codeBox : null;
  const origins = options.buttonOrigins ?? [];
  return paragraphs.map((lines, index) => {
    const joined = lines.join(" ");
    if (codeBox && joined === codeBox.code) {
      return [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>`,
        `<td align="center" class="em-code" style="background:${L.codeBg};border:1px solid ${L.codeLine};border-radius:12px;padding:20px 12px;">`,
        `<div class="em-code-ink" style="font-family:Consolas,'Courier New',monospace;font-size:36px;line-height:1.1;font-weight:bold;letter-spacing:6px;color:${L.codeInk};">${escapeHtml(codeBox.code)}</div>`,
        `<div class="em-muted" style="margin-top:8px;font-family:${FONT};font-size:14px;line-height:1.4;color:${L.muted};">${escapeHtml(codeBox.caption)}</div>`,
        `</td></tr></table>`,
      ].join("");
    }
    if (lines.length === 1) {
      const labelled = LABELLED_URL_LINE.exec(lines[0]);
      const href = labelled ? ownUrl(labelled[2].replace(TRAILING_URL_PUNCTUATION, ""), origins) : null;
      if (labelled && href) return renderBulletproofButton(escapeHtml(labelled[1]), escapeHtml(href));
      const first = index === 0 && paragraphs.length > 1;
      if (first && lines[0].length <= 80 && !/[.,;!]$/.test(lines[0]) && !lines[0].includes("http")) {
        return `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#0b2b3a;font-weight:700;">${escapeHtml(lines[0].replace(/:$/, ""))}</h1>`;
      }
    }
    if (lines.length >= 2 && lines.every((line) => /^[-*•]\s+/.test(line))) {
      const items = lines.map((line) => `<li style="margin:0 0 4px;">${linkifyLine(line.replace(/^[-*•]\s+/, ""), origins)}</li>`).join("");
      return `<ul style="margin:0 0 14px;padding-left:22px;font-size:15px;line-height:1.6;color:#22333b;">${items}</ul>`;
    }
    if (lines.length >= 2 && isNoteTitle(lines[0])) {
      return [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;"><tr>`,
        `<td class="em-note" style="background:${L.noteBg};border:1px solid ${L.noteLine};border-radius:10px;padding:14px 16px;font-size:15px;line-height:1.5;color:${L.ink};">`,
        `<b class="em-note-title" style="color:${L.head};">${escapeHtml(lines[0])}</b><br>`,
        `<span style="color:${L.ink};">${lines.slice(1).map((line) => linkifyLine(line, origins)).join("<br>")}</span>`,
        `</td></tr></table>`,
      ].join("");
    }
    return `<p style="${BODY_PARAGRAPH_STYLE}">${lines.map((line) => linkifyLine(line, origins)).join("<br />")}</p>`;
  }).join("\n");
}
