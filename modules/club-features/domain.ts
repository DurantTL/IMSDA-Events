/**
 * Optional club features (#1709), pure. A club switches an optional feature on in Club settings; every feature is off
 * by default, so a club that never switches one on sees nothing new. The keys are this typed list, not free text.
 *
 * Roster health flags: a computed list of who on the active roster is missing something or has an old record. Nothing
 * here is stored per person, and nothing here ever carries the content of a health record, a contact or a check:
 * only that something is missing or old.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_OPTIONAL_FEATURE_KEYS = ["roster-health-flags", "staff-training-records", "master-guide-tracking", "fill-in-letters", "completion-certificates", "roster-charts", "club-calendar", "club-units", "club-messages", "card-payments", "club-ledger", "requirement-tracking", "club-equipment", "club-unit-scoring", "club-documents", "club-quizzes", "club-courses"] as const;
export type ClubOptionalFeatureKey = (typeof CLUB_OPTIONAL_FEATURE_KEYS)[number];

/** One line for each switch on Club settings. The full explanation is `description`, shown on the Club tools tile. */
export const clubSwitchLines: Record<ClubOptionalFeatureKey, string> = {
  "roster-health-flags": "Shows who on your roster has something missing or out of date.",
  "staff-training-records": "Certifications, workshops and outside training for your adults.",
  "master-guide-tracking": "Candidates and where each is in the approval chain.",
  "fill-in-letters": "Letter templates that fill in each member's name.",
  "completion-certificates": "Print certificates for completed honors and classes.",
  "roster-charts": "Counts by class, grade and type; this month's birthdays.",
  "club-calendar": "Meetings, outings and deadlines beside conference events.",
  "club-units": "Split the club into units and place members in them.",
  "club-messages": "Email your parents or staff, one message a day.",
  "card-payments": "Take card payments through your church's account. Needs a payment account first.",
  "club-ledger": "Money in and out, with a running balance.",
  "requirement-tracking": "Tick off an honor's requirements one by one for each member.",
  "club-equipment": "What the club owns, who has borrowed it and what is overdue.",
  "club-unit-scoring": "Score units at meetings and see unit totals and rankings.",
  "club-documents": "Keep your club's bylaws, budgets and plans as files.",
  "club-quizzes": "Write multiple-choice quizzes, practice them, and send one-try links with scores.",
  "club-courses": "Give conference training courses to your adults by private link and see who passed.",
};

export const clubOptionalFeatureDefinitions: Record<ClubOptionalFeatureKey, { title: string; description: string }> = {
  "roster-health-flags": {
    title: "Roster health flags",
    description: "Lists the people on your roster whose record is over a year old or who are missing an emergency contact, a health record, a photo release or a Sterling Volunteers check, with counts on your club Home. The photo release check covers the Pathfinder Photo and Video Release form linked to the roster. It only says that something is missing; it never shows what is in a record.",
  },
  "master-guide-tracking": {
    title: "Master Guide tracking",
    description: "Keeps a list of your Master Guide candidates with their start date, mentor and where they are in the approval chain: the club approves, then an Area Coordinator. A candidate must be 16 or older to start and 18 or older for the club to approve. It never shows a birth date.",
  },
  "fill-in-letters": {
    title: "Fill-in letters and certificates",
    description: "Lets your director and deputy write letter or certificate templates that fill in each member's name, then print them or save them as PDF from the browser. It adds a Letters page to your club. Nothing is emailed or sent.",
  },
  "completion-certificates": {
    title: "Class and honor certificates",
    description: "Lets your director and deputy print a certificate for each completed honor or class on your roster, one landscape page each, or save them as PDF from the browser, for a batch at investiture. Each one is recorded with a verification number and a QR code, so anyone can check it on a public page that shows only what was completed, the date and your club, and you can void one printed by mistake. It adds a Certificates page to your club. Nothing is emailed or sent.",
  },
  "roster-charts": {
    title: "Roster charts and birthdays",
    description: "Adds a Charts page to your club with counts of your active roster by class, school grade and member type, and meeting attendance over the year. Your director and deputy also see age groups and a list of this month's birthdays (month and day only, never the year). Your registrar sees the counts but never ages or birthdays. Nothing is stored or sent.",
  },
  "club-calendar": {
    title: "Club calendar",
    description: "Adds a Calendar page to your club where your director and deputy add meetings, outings and deadlines, shown next to the conference's events. Everyone with a role in your club can see it. Reminder emails are off until your director or deputy turns them on there.",
  },
  "club-units": {
    title: "Units",
    description: "Lets your director and deputy split the club into units for the club year: name each unit, pick a counselor, captain and scribe from your roster, and place members in one unit each. NAD suggests about 4 to 8 members per unit. Your roster then shows each person's unit and can be filtered by it. The counselor, captain and scribe are only labels: nobody gets a login or any new access. It adds a Units page to your club.",
  },
  "club-messages": {
    title: "Club messages",
    description: "Lets your director and deputy email your club's parents or guardians and club staff, all of them or only some classes, one message a day for the whole club. You see how many people it will reach before you send, never anyone's address. People who opted out of announcements or whose address can't receive email are left out. Every message sent is kept in a history on the Messages page. It is off until you turn it on.",
  },
  "card-payments": {
    title: "Card payments",
    description: "Lets your director and deputy connect your local church's own Square, Stripe or PayPal account, so your club can take card payments. The money goes into your church's account, not the conference's, and your church treasurer should agree first. The conference has to approve each connection before it can be used, and can pause it. Connecting charges nothing; a family is charged only when you send them a pay link for a charge and they pay it. It adds a Card payments page to your club.",
  },
  "club-ledger": {
    title: "Club money",
    description: "Lets your director and deputy record the club's money in and out, with a category and a date for each line and a running balance. It is record-keeping only: no payments are taken or sent. Only your director and deputy, or conference staff acting as your director, can see it. A line you got wrong is voided, not deleted, so the history stays. It also keeps the club's dues (who has paid and who still owes), prints receipts, and prints a year-end summary for your church treasurer. It adds a Ledger page to your club.",
  },
  "requirement-tracking": {
    title: "Requirement tracking",
    description: "Lets your director, deputy and registrar tick off an honor's requirements one by one for a member, with the date, who signed off and an optional note, and see the percent complete. When the last requirement is ticked, your director or deputy can mark the honor complete, which records it in the member's honor record. It is a record only: nothing is uploaded. It adds a Requirements button to a member's in-progress honors on your Honors page.",
  },
  "club-equipment": {
    title: "Equipment and loans",
    description: "Lets your director and deputy keep a list of what the club owns (tents, stoves, first aid kits) with how many, the condition and where it is kept, lend an item to a member or staff person with a due date, and take it back with the condition it came back in. It shows what is overdue. It is a record only: nothing is emailed, and no photos are stored. It adds an Equipment page to your club.",
  },
  "club-unit-scoring": {
    title: "Unit scoring",
    description: "Lets your director and deputy score your units at each meeting. You choose what units are scored on (for example attendance, punctuality and brought a Bible) and the most points each is worth, enter each unit's points for a meeting, and see unit totals and rankings for the club year. It builds on Units and the meetings you record in Monthly Records, so turn on Units first. It is a number for each unit only: nothing about a child, and nothing is shown to other clubs or the conference. Counselors do not get a login; your director and deputy enter the scores. It adds a Unit scoring page to your club.",
  },
  "club-documents": {
    title: "Club documents",
    description: "Lets your director and deputy upload, download and delete your club's own files (bylaws, budgets, plans) as PDF, PNG, JPEG or WebP, up to 10 MB each and 100 MB in all. Files are kept until you delete them. Only your director and deputy, or conference staff acting as your director, can see them: no other club, registrar, reporter or Area Coordinator can. Every upload, download and delete is recorded, without the file's contents. Don't upload medical or children's records. It adds a Documents page to your club.",
  },
  "club-quizzes": {
    title: "Quizzes",
    description: "Lets your director and deputy write multiple-choice quizzes in your club's own words, with an optional time limit, practice them, and practice quizzes the conference publishes. A practice run is not saved. They can also send a link to one person or unit: it opens without signing in, never shows a person's name, counts one try, and saves the score for your director and deputy only. Nothing counts toward the Pathfinder Bible Experience (PBE) or any result. It adds a Quizzes page to your club.",
  },
  "club-courses": {
    title: "Volunteer courses",
    description: "Lets your director and deputy give a training course written by the conference to an adult or staff member on your roster, by private link. The link opens without signing in and never shows a person's name. They read the lessons and take a short quiz, and can retry until they pass. Your director and deputy see which lessons were opened and who passed, and can print a certificate. A pass is a record only: it does not change a Sterling Volunteers or background check date and sends no reminder. It adds a Courses page to your club.",
  },
  "staff-training-records": {
    title: "Staff training records",
    description: "Lets your director and deputy record the NAD certifications (Basic Staff, Instructor, Counselor, Secretary/Treasurer, Director) and workshops each adult on your roster has completed, with the date and who signed off. Conference staff can also record training completed somewhere else. It adds a Staff training page to your club. It is only a record: nothing is required, and other club roles and people outside your club can't see it.",
  },
};

/** The element id of a feature's switch on Club settings, so the Club tools page (#2104) can link straight to it. */
export function clubFeatureSwitchId(key: ClubOptionalFeatureKey): string {
  return `club-feature-${key}`;
}

export function isClubOptionalFeatureKey(value: unknown): value is ClubOptionalFeatureKey {
  return typeof value === "string" && (CLUB_OPTIONAL_FEATURE_KEYS as readonly string[]).includes(value);
}

/**
 * Who may switch an optional feature on or off: the club's director and deputy, the same capability that edits the club
 * profile on Club settings. A registrar and a reporter cannot, and nobody outside the club (an Area Coordinator, staff)
 * has a way in.
 */
export function canSwitchClubFeatures(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/**
 * Who sees the roster health list: the club's director and deputy only. It combines three things that are each already
 * limited to them (emergency contacts, a Sterling status per adult, full roster detail), so it needs all three and can
 * never show a viewer more than the pages those come from. Area Coordinators and staff have no way into this page.
 */
export function canSeeRosterHealth(capabilities: Pick<ClubCapabilities, "editProfile" | "guardians" | "seeBirthDates">): boolean {
  return capabilities.editProfile && capabilities.guardians && capabilities.seeBirthDates;
}

export const ROSTER_HEALTH_FLAGS = ["OUTDATED", "NO_EMERGENCY_CONTACT", "NO_HEALTH_RECORD", "NO_PHOTO_RELEASE", "NO_STERLING_CHECK"] as const;
export type RosterHealthFlag = (typeof ROSTER_HEALTH_FLAGS)[number];

export const rosterHealthFlagLabels: Record<RosterHealthFlag, string> = {
  OUTDATED: "Not updated in over a year",
  NO_EMERGENCY_CONTACT: "No emergency contact",
  NO_HEALTH_RECORD: "No health record",
  NO_PHOTO_RELEASE: "No photo release",
  NO_STERLING_CHECK: "No Sterling check",
};

/** The short names used on the Home counts and the column of the list. */
export const rosterHealthFlagCountLabels: Record<RosterHealthFlag, string> = {
  OUTDATED: "Not updated in a year",
  NO_EMERGENCY_CONTACT: "No emergency contact",
  NO_HEALTH_RECORD: "No health record",
  NO_PHOTO_RELEASE: "No photo release",
  NO_STERLING_CHECK: "No Sterling check",
};

/** The template whose submitted form is a member's photo release (#1221). */
export const PHOTO_RELEASE_TEMPLATE_KEY = "pathfinder_photo_video_release";

/** A photo release is a parent or guardian's, for a minor: only these roster types are asked for one. */
const PHOTO_RELEASE_TYPES: readonly string[] = ["YOUTH", "UNDERAGE"];
/** The Sterling Volunteers check is for adults: the roster's own rule for who gets a status (`clubRosterComplianceStatuses`). */
const STERLING_TYPES: readonly string[] = ["ADULT", "STAFF"];

export function photoReleaseApplies(attendeeType: string) {
  return PHOTO_RELEASE_TYPES.includes(attendeeType);
}

export function sterlingApplies(attendeeType: string) {
  return STERLING_TYPES.includes(attendeeType);
}

/** The audit actions that mean a club's director, deputy or registrar saved a person's record (add or edit). */
export const ROSTER_EDIT_AUDIT_ACTIONS = ["CLUB_ROSTER_MEMBER_ADDED", "CLUB_ROSTER_MEMBER_UPDATED"] as const;

/** An update written by a club registration filling in a reported age is the system's, not the club's, so it does not count. */
const SYSTEM_EDIT_SOURCES: readonly string[] = ["CLUB_REGISTRATION"];

export function isClubRosterEdit(entry: { action: string; metadata?: unknown }): boolean {
  if (!(ROSTER_EDIT_AUDIT_ACTIONS as readonly string[]).includes(entry.action)) return false;
  const source = entry.metadata && typeof entry.metadata === "object" ? (entry.metadata as { source?: unknown }).source : undefined;
  return !(typeof source === "string" && SYSTEM_EDIT_SOURCES.includes(source));
}

/**
 * When the person's record was last meaningfully updated: the latest time a club leader added or saved the person on any
 * of this club's roster rows (the roster's own audit entries, `isClubRosterEdit`). Row timestamps are not used for edits:
 * a name or contact-only save leaves the row's `updatedAt` alone, a new contact is created rather than updated, and the
 * August carry-forward, an import's year move and a status flip all touch rows without being an update by the club.
 * With no such entry (a person who came in by import or carry-forward and was never saved since), the earliest row's
 * creation date is used.
 */
export function lastMeaningfulUpdate(rowCreatedAts: readonly Date[], editedAts: readonly Date[]): Date | null {
  if (editedAts.length > 0) return new Date(Math.max(...editedAts.map((at) => at.getTime())));
  if (rowCreatedAts.length === 0) return null;
  return new Date(Math.min(...rowCreatedAts.map((at) => at.getTime())));
}

/** The moment a year before `now`: a record last updated before it is "over a year" old. */
export function outdatedBefore(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return cutoff;
}

export type RosterHealthInput = {
  attendeeType: string;
  lastUpdated: Date | null;
  hasEmergencyContact: boolean;
  /** Null: not checked (the Health Record feature is off), so nothing is flagged. */
  hasHealthRecord: boolean | null;
  /** Null: not checked (the photo release form is not turned on). */
  hasPhotoRelease: boolean | null;
  /** The Sterling state is "no record on file". Null: not an adult, so not asked. */
  noSterlingCheck: boolean | null;
};

/** What is missing or old for one person, in a fixed order. Empty means nothing to flag. */
export function rosterHealthFlags(input: RosterHealthInput, now: Date): RosterHealthFlag[] {
  const flags: RosterHealthFlag[] = [];
  if (input.lastUpdated && input.lastUpdated.getTime() < outdatedBefore(now).getTime()) flags.push("OUTDATED");
  if (!input.hasEmergencyContact) flags.push("NO_EMERGENCY_CONTACT");
  if (input.hasHealthRecord === false) flags.push("NO_HEALTH_RECORD");
  if (input.hasPhotoRelease === false && photoReleaseApplies(input.attendeeType)) flags.push("NO_PHOTO_RELEASE");
  if (input.noSterlingCheck === true && sterlingApplies(input.attendeeType)) flags.push("NO_STERLING_CHECK");
  return flags;
}

/** The checks that could not be made, so their counts read "Not checked", never zero. */
export type RosterHealthNotChecked = readonly RosterHealthFlag[];

export type RosterHealthCounts = { people: number; flagged: number; byFlag: Record<RosterHealthFlag, number> };

/** Counts for Home: the active people checked, how many have at least one flag, and how many have each. */
export function rosterHealthCounts(rows: ReadonlyArray<{ flags: readonly RosterHealthFlag[] }>): RosterHealthCounts {
  const byFlag = Object.fromEntries(ROSTER_HEALTH_FLAGS.map((flag) => [flag, 0])) as Record<RosterHealthFlag, number>;
  let flagged = 0;
  for (const row of rows) {
    if (row.flags.length > 0) flagged += 1;
    for (const flag of row.flags) byFlag[flag] += 1;
  }
  return { people: rows.length, flagged, byFlag };
}

export const ROSTER_HEALTH_PATH = "roster-health";
