import {
  designedContactLines,
  designedEmail,
  type DesignedContacts,
  type DesignedEmailModel,
} from "@/modules/communications/designed-email";
import type { Feature } from "@/modules/club-imports/invite-email";

/**
 * The words of the designed invite and account emails other than the club role invite. Pure (no database, no
 * environment), so a test reads exactly what is sent. Callers pass the names already neutralized for `{{...}}`
 * placeholders where a stranger typed them; the HTML renderer escapes everything else.
 */

const NO_CONTACTS: DesignedContacts = { youthEmail: null, helpEmail: null };
const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

const TWO_STEP_TEXT = "Club pages hold young people's records, so it's required. Choose \"This phone or computer\" (easiest: your fingerprint, face or PIN) or an authenticator app such as Google Authenticator or Microsoft Authenticator, then follow the steps on the screen.";

type Common = { product: string; name: string; contacts?: DesignedContacts; departmentLabel: string };

export function areaCoordinatorDesigned(input: Common & { email: string; invitedBy: string; signUpUrl: string; signInUrl: string; expiryDays: number }) {
  const cards: Feature[] = [
    { title: "Your clubs", text: "See the clubs of your ministry, view only, with ages but not birth dates.", tint: "#e6f0f9", mark: "&#128203;" },
    { title: "Monthly Records and points", text: "Each club's Monthly Records and points, all in one place.", tint: "#f1eaf7", mark: "&#128221;" },
    { title: "Club events", text: "See each club's event registrations, all in one place.", tint: "#e5f3ed", mark: "&#9989;" },
  ];
  const model: DesignedEmailModel = {
    product: input.product,
    heroEyebrow: "Area Coordinator invite",
    heroTitle: `Welcome to ${input.product}`,
    heroLead: "Everything your clubs share with you, in one place.",
    greetingName: input.name.trim() || "there",
    intro: `${input.invitedBy} Setting up takes about 10 minutes. Have your phone with you. You'll use it for the last step.`,
    button: { label: "Create your account", href: input.signUpUrl },
    buttonNote: `Use ${input.email}. Your invite is tied to it. Already have ${article(input.product)} ${input.product} account? Sign in at ${input.signInUrl}, then do steps 3 and 4. If you're asked for an emailed code, choose Send a new code.`,
    steps: {
      heading: "Your 4 steps",
      items: [
        { title: "Create your account", text: "Your password needs at least 14 characters. A short sentence works well." },
        { title: "Enter the six-digit code we email you", text: "It works for 20 minutes, in the same browser where you signed up." },
        { title: "Accept the invite", text: "On your account page, find \"You're invited to be an Area Coordinator\" and choose Accept." },
        { title: "Turn on two-step sign-in when asked", text: TWO_STEP_TEXT },
      ],
    },
    sections: [{
      eyebrow: "What you'll see",
      heading: "Club coordination",
      cards,
      pillsHeading: "Also in your coordinator menu",
      pills: ["Team approvals", "New clubs", "Waitlists"],
    }],
    closing: [`This invite expires in ${input.expiryDays} days.`, "Help guides with pictures are under Help on your account page."],
    contacts: designedContactLines(input.contacts ?? NO_CONTACTS, "club", input.departmentLabel),
    ignoreLine: "If you weren't expecting this, you can ignore it. Nothing happens unless you accept.",
  };
  return designedEmail(model);
}

export function instructorDesigned(input: Common & { email: string; eventName: string; classNames: readonly string[]; trackOnly?: boolean; invitedBy: string; signUpUrl: string; signInUrl: string }) {
  const model: DesignedEmailModel = {
    product: input.product,
    heroEyebrow: "Instructor invite",
    heroTitle: `Teach at ${input.eventName}`,
    heroLead: `You're invited to teach on ${input.product}, where your ${input.trackOnly ? "training tracks and rosters" : "classes and roster"} are in one place.`,
    greetingName: input.name.trim() || "there",
    intro: input.invitedBy,
    listTitle: input.trackOnly ? "Your tracks" : "Your classes",
    list: [...input.classNames],
    button: { label: "Create your account", href: input.signUpUrl },
    buttonNote: `New to ${input.product}? Create your account with ${input.email}. Already have one? Sign in at ${input.signInUrl}.`,
    steps: {
      heading: "To accept",
      items: [
        { title: "Create your account or sign in", text: `Use this email address: ${input.email}.` },
        { title: "Open your account page", text: "Choose Accept next to the instructor invite." },
      ],
    },
    note: {
      title: "Once you accept",
      lines: [
        input.trackOnly ? "You'll see only your own tracks." : "You'll see only your own classes.",
        `If your Sterling Volunteers check isn't current on file you'll see a reminder to contact the conference office; you can still see your roster${input.trackOnly ? "" : " and mark attendance"}.`,
      ],
    },
    closing: [],
    contacts: designedContactLines(input.contacts ?? NO_CONTACTS, "club", input.departmentLabel),
    ignoreLine: "If you weren't expecting this, you can ignore it. Nothing happens unless you accept.",
  };
  return designedEmail(model);
}

/** A private one-time link email: the link address is a delivery sentinel that delivery replaces in both parts. */
function linkInvite(input: Common & {
  eyebrow: string;
  title: string;
  lead: string;
  intro: string;
  buttonLabel: string;
  linkSentinel: string;
  days: number;
  afterUse: string;
  steps: Array<{ title: string; text: string }>;
}) {
  const model: DesignedEmailModel = {
    product: input.product,
    heroEyebrow: input.eyebrow,
    heroTitle: input.title,
    heroLead: input.lead,
    greetingName: input.name.trim() || "there",
    intro: input.intro,
    button: { label: input.buttonLabel, href: input.linkSentinel },
    buttonNote: `This is your private link. It works once and expires in ${input.days} days. ${input.afterUse}`,
    steps: { heading: "What happens next", items: input.steps },
    closing: ["Please don't forward this email: anyone who has the link can use it."],
    contacts: designedContactLines(input.contacts ?? NO_CONTACTS, "club", input.departmentLabel),
    ignoreLine: "If you weren't expecting this, you can ignore it. Nothing happens unless you open the link and fill in the form.",
  };
  return designedEmail(model);
}

export function newClubApplicationDesigned(input: Common & { invitedBy: string; linkSentinel: string; days: number }) {
  return linkInvite({
    ...input,
    eyebrow: "New club invite",
    title: "Start a new club",
    lead: `Apply once, online, on ${input.product}.`,
    intro: `${input.invitedBy} Open your private link to fill in the application.`,
    buttonLabel: "Open your application",
    afterUse: "After you submit the application, it stops working.",
    steps: [
      { title: "Open your private link", text: "Fill in the application for your new club." },
      { title: "Submit it", text: "Conference staff review it. After you submit, the link stops working." },
    ],
  });
}

export function visitingClubDesigned(input: Common & { invitedBy: string; eventName: string; linkSentinel: string; days: number }) {
  return linkInvite({
    ...input,
    eyebrow: "Visiting club invite",
    title: `Bring your club to ${input.eventName}`,
    lead: `Tell us about your club once, online, on ${input.product}.`,
    intro: `${input.invitedBy} Open your private link, sign in or create an account with this email address, and tell us about your club.`,
    buttonLabel: "Tell us about your club",
    afterUse: "After you send your request, conference staff review it before your club can register.",
    steps: [
      { title: "Open your private link", text: "Sign in or create an account with this email address." },
      { title: "Tell us about your club", text: "Send your request." },
      { title: "Staff review it", text: "Your club can register once the request is approved." },
    ],
  });
}

const STAFF_CARDS: Feature[] = [
  { title: "Home", text: "\"Needs you\" and \"Coming up\" show what is waiting and what is next.", tint: "#e6f0f9", mark: "&#127968;" },
  { title: "Events", text: "Event setup, all registrations, balances due, refunds, money, name badges, attendee passes, arrivals and check-in, keys and items, announcements and reminders, and event reports.", tint: "#e5f3ed", mark: "&#128197;" },
  { title: "Clubs", text: "Club overview and all clubs, new club applications, club leaders and invites, Monthly Records review, points, and awards.", tint: "#fff5d7", mark: "&#127942;" },
  { title: "People", text: "Staff and access: who has an account and what each person can do.", tint: "#f1eaf7", mark: "&#128101;" },
  { title: "Reports", text: "Public analytics and the system report.", tint: "#e6f0f9", mark: "&#128202;" },
  { title: "Admin", text: "System administration, forms, and catalogs and settings.", tint: "#fff1e0", mark: "&#9881;" },
];

export function staffActivationDesigned(input: { product: string; name: string; contacts?: DesignedContacts; linkSentinel: string; lifetime: string }) {
  const model: DesignedEmailModel = {
    product: input.product,
    heroEyebrow: "Your staff account",
    heroTitle: `Welcome to ${input.product}`,
    heroLead: "Everything the conference runs, in one place.",
    greetingName: input.name.trim() || "there",
    intro: `${article(input.product).replace(/^a/, "A")} ${input.product} account has been created for you. Choose a password to activate it.`,
    button: { label: "Choose your password", href: input.linkSentinel },
    buttonNote: `This link works once and expires in ${input.lifetime}. If it has expired, use "Forgot password" on the sign-in page to request another.`,
    sections: [{
      eyebrow: "What the system does",
      heading: "Everything in one place. You see the areas your role allows.",
      cards: STAFF_CARDS,
    }],
    closing: [],
    contacts: designedContactLines(input.contacts ?? NO_CONTACTS, "support", "the conference office"),
    ignoreLine: "If you were not expecting this, you can ignore it — the account cannot be used until a password is set.",
  };
  return designedEmail(model);
}
