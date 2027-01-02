/**
 * The catalog of per-event modules (#741): which features an event can turn on,
 * who they apply to, and what they gate. Pure and database-free; the stored
 * "enabled" state is `EventModule` rows (`service.ts`).
 *
 * A module is a relevance switch, never an authorization rule. A route's own
 * permission check is unchanged whether or not its module is on.
 */

export const eventModuleKeys = [
  "honors",
  "event-patches",
  "club-assignments",
  "seminar-assignments",
  "merchandise",
  "attendee-community",
  "event-photos",
  "public-content",
  "emergency-plans",
  "club-teachers",
  "event-scoring",
  "inspection-scoring",
  "attendance-points",
  "debrief",
  "event-budget",
  "event-staffing",
  "baptism-follow-up",
  "recognitions",
  "constituency-session",
  "wallet-passes",
  "day-passes",
  "camp-store",
  "exhibitor-leads",
  "networking",
  "online-sessions",
  "attendee-groups",
  "event-sessions",
] as const;

export type EventModuleKey = (typeof eventModuleKeys)[number];

/**
 * Who a module is for: club-audience events (#481), events with ranked
 * seminar preferences, or any event. "Applies" is a hint for showing a
 * module; it neither enables nor grants anything.
 */
export type EventModuleApplicability = "club-audience" | "ranked-seminar" | "any";

/** Launcher groups match the More directory groups. */
export type EventModuleLauncherGroup = "setup" | "content-sales" | "people-access" | "reports";

export type EventModuleDefinition = {
  key: EventModuleKey;
  title: string;
  description: string;
  appliesTo: EventModuleApplicability;
  launcherGroup: EventModuleLauncherGroup;
  /** The More directory card (`buildMoreDirectoryCards`) this module owns. */
  cardKey: string;
  /** On for every event with no stored row; cannot be turned off. */
  alwaysOn: boolean;
  /**
   * Stays off for a new club event even though it applies to club events (#1681): an optional tool someone switches on
   * for themselves. Defaults and the "which features" step both leave it off until it is asked for.
   */
  offByDefault?: boolean;
  /** Routes the module's entry points open. Listing a route here grants nothing. */
  routes: readonly string[];
  /** Named features that follow the module. */
  features: readonly string[];
};

export const eventModuleCatalog: readonly EventModuleDefinition[] = [
  {
    key: "honors",
    cardKey: "honors",
    title: "Honors classes",
    description: "Name sessions and set the honor classes, seats, and age limits an Honors Weekend offers.",
    appliesTo: "club-audience",
    launcherGroup: "setup",
    alwaysOn: false,
    routes: ["/more/honors"],
    features: ["honors-builder"],
  },
  {
    key: "event-patches",
    cardKey: "event-patches",
    title: "Event patches",
    description: "Link the patch or pin a club event gives, so directors are suggested it for every member who attended.",
    appliesTo: "club-audience",
    launcherGroup: "setup",
    alwaysOn: false,
    routes: ["/more/event-patches"],
    features: [],
  },
  {
    key: "club-assignments",
    cardKey: "club-assignments",
    title: "Club assignments",
    description: "Set each registered club's campsite, duty, and activity, then email directors after review.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    routes: ["/more/club-assignments"],
    features: [],
  },
  {
    key: "seminar-assignments",
    cardKey: "program-assignments",
    title: "Seminar assignments",
    description: "Turn attendee rankings and room limits into reviewed, printable session rosters.",
    appliesTo: "ranked-seminar",
    launcherGroup: "setup",
    alwaysOn: false,
    routes: ["/more/program-assignments"],
    features: [],
  },
  {
    key: "merchandise",
    cardKey: "merchandise",
    title: "Merchandise",
    description: "Add products, set artwork and pricing, and control what is available at registration.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    routes: ["/more/merchandise"],
    features: ["registration-merchandise"],
  },
  {
    key: "attendee-community",
    cardKey: "community",
    title: "Attendee community",
    description: "Open or pause discussion, review attendee reports, and moderate posts and replies.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    routes: ["/community"],
    features: ["community-moderation"],
  },
  {
    key: "event-photos",
    cardKey: "event-photos",
    title: "Event photos",
    description: "Let registered adults share photos with other people registered for the event. Staff approve every photo first and handle takedown requests; parents say whether photos with their child may be shown. Off by default.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    routes: ["/community"],
    features: ["attendee-photo-sharing"],
  },
  {
    key: "public-content",
    cardKey: "event-content",
    title: "Public content",
    description: "Speaker bios, seminar descriptions, lodging, schedules, and downloads shown publicly.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: true,
    routes: ["/more/event-content"],
    features: ["public-event-page"],
  },
  {
    key: "emergency-plans",
    cardKey: "emergency-plans",
    title: "Emergency plan",
    description: "Assembly locations, shelters, procedures, and escalation contacts, published in numbered versions and printable for paper.",
    appliesTo: "any",
    launcherGroup: "setup",
    alwaysOn: false,
    routes: ["/more/emergency-plan"],
    features: ["emergency-reference-sheet"],
  },
  {
    key: "club-teachers",
    cardKey: "club-teachers",
    title: "Club teachers",
    description: "Ask each club who from the club is teaching, count teachers per weekend and club, and warn clubs below the number.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/club-teachers", "/account/area-clubs/events"],
    features: ["club-teacher-step"],
  },
  {
    key: "event-scoring",
    cardKey: "event-scoring",
    title: "Camporee scoring",
    description: "Enter scores for each camporee event, rank clubs and Pathfinders with ties, list ribbons for the clubs that asked for them, and publish results to club directors.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/event-scoring", "/account/area-clubs/events"],
    features: ["event-scoring-step"],
  },
  {
    key: "inspection-scoring",
    cardKey: "inspection-scoring",
    title: "Inspections",
    description: "Enter campsite and uniform inspection scores for each club on a phone, or import them from a CSV for events that score on paper. The scores go into Camporee scoring, so they rank and earn ribbons with the rest.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/inspections", "/account/area-clubs/events"],
    features: ["inspection-scoring-step"],
  },
  {
    key: "attendance-points",
    cardKey: "attendance-points",
    title: "Attendance points",
    description: "Work out club points for attending the event from check-in or registration, review who counted for each club and why, then apply the points to the clubs' points board.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/attendance-points", "/account/area-clubs/events"],
    features: ["attendance-points-step"],
  },
  {
    key: "debrief",
    cardKey: "debrief",
    title: "Event debrief",
    description: "Ask the event's staff and the Area Coordinators a few questions the morning after the event, with one reminder, and keep the answers with the event for next year's planners.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/debrief", "/account/area-clubs/events"],
    features: ["event-debrief"],
  },
  {
    key: "event-budget",
    cardKey: "event-budget",
    title: "Budget sheet",
    description: "A one-page planning budget: income and head counts fill in from registrations, Area Coordinators add the costs, and last year's sheet shows beside it when the event was copied. Print it or download it as a CSV.",
    appliesTo: "club-audience",
    launcherGroup: "reports",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/budget", "/account/area-clubs/events"],
    features: ["event-budget-sheet"],
  },
  {
    key: "event-staffing",
    cardKey: "event-staffing",
    title: "Event staffing",
    description: "List the event's activities, who leads each one, which adults help and how many lifeguards and TLTs each still needs. Gaps show on the sheet; print one page per activity or download a CSV.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/event-staffing", "/account/area-clubs/events"],
    features: ["event-staffing-sheet"],
  },
  {
    key: "baptism-follow-up",
    cardKey: "baptism-follow-up",
    title: "Baptism follow-up",
    description: "When a club names someone for baptism on its registration, email the event lead and the club's church pastor a short note asking them to follow up. Staff and Area Coordinators then mark each name followed up and keep a note. Off until a system administrator, an event administrator, the Clubs Administrator or an Area Coordinator turns it on and adds an event lead.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/baptism-follow-up", "/account/area-clubs/events"],
    features: ["baptism-follow-up-notice"],
  },
  {
    key: "recognitions",
    cardKey: "recognitions",
    title: "Recognitions",
    description: "List the pins, patches and stars a club event gives, mark who earned each from a phone by searching a name or scanning a pass, undo a mark, and see totals and a hand-out list for each club. Off until an event administrator, the Clubs Administrator, an Area Coordinator or a system administrator turns it on.",
    appliesTo: "club-audience",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/recognitions", "/account/area-clubs/events"],
    features: ["recognition-marking"],
  },
  {
    key: "constituency-session",
    cardKey: "constituency-session",
    title: "Constituency session",
    description: "The delegate list for the conference constituency session: import it from the secretary's spreadsheet, search and filter by church, area and type, and add, edit or remove a delegate. Staff only, and only a system administrator can open it. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/constituency-session"],
    features: ["constituency-delegate-list"],
  },
  {
    key: "wallet-passes",
    cardKey: "wallet-passes",
    title: "Wallet passes",
    description: "An optional Add to Apple Wallet or Google Wallet button beside each ticket's QR code. Nothing shows until a system administrator has added an account on Platform settings. Email, printing and name lookup at check-in work as before.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/wallet-passes"],
    features: ["wallet-pass-buttons"],
  },
  {
    key: "day-passes",
    cardKey: "day-passes",
    title: "Day passes",
    description: "Sell passes for single days to people who are not registering, without naming each one. Staff with finance access set each pass's day, price and quantity and how long an unpaid order holds its passes, then record payments taken outside the site. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/day-passes", "/events/[eventSlug]/day-passes"],
    features: ["day-pass-sales"],
  },
  {
    key: "camp-store",
    cardKey: "camp-store",
    title: "Camp store",
    description: "List what the camp store sells with its price, and keep count of the stock: what arrived, count corrections and damaged or lost items. No sales or money are recorded. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "content-sales",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/camp-store"],
    features: ["camp-store-stock"],
  },
  {
    key: "exhibitor-leads",
    cardKey: "exhibitors",
    title: "Exhibitor lead capture",
    description: "Give each exhibitor a booth QR code. A signed-in adult attendee scans it and chooses to share their contact card. Nobody scans attendees. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/exhibitors", "/account/booth", "/account/booth-leads", "/account/shared-contacts"],
    features: ["exhibitor-booth-links"],
  },
  {
    key: "networking",
    cardKey: "networking",
    title: "Attendee networking",
    description: "Adults registered for the event may opt in to be found by each other and ask to meet at spots you list. No messaging and no suggestions. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/networking", "/account/networking"],
    features: ["attendee-meeting-requests"],
  },
  {
    key: "online-sessions",
    cardKey: "online-sessions",
    title: "Online sessions",
    description: "List the event's online sessions and add their join links, so registered attendees can join from their registration page. Links are never shown publicly. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "setup",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/online-sessions"],
    features: ["online-join"],
  },
  {
    key: "attendee-groups",
    cardKey: "attendee-groups",
    title: "Attendee groups",
    description: "Make your own kinds of groups, such as teams, buses or crews, put registered attendees into them by hand, and print or download each group's list. People see their own groups only for types marked not private. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "people-access",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/attendee-groups"],
    features: ["attendee-group-assignment"],
  },
  {
    key: "event-sessions",
    cardKey: "event-sessions",
    title: "Session schedule",
    description: "List the event's seminars, workshops and activities with their times, places, leaders, limits and an optional fee, then print or download the schedule and each time's sign-up list. Registrants can sign up only after sign-up is opened on that page. Off until a system administrator turns it on.",
    appliesTo: "any",
    launcherGroup: "setup",
    alwaysOn: false,
    offByDefault: true,
    routes: ["/more/sessions"],
    features: ["event-session-schedule"],
  },
];

/**
 * Modules an Area Coordinator may switch on or off for a club event they can see (#1681), besides the Clubs
 * Administrator and event administrators. Such a tool is never asked for through the feature-request list. Every other module stays system administrator only (`service.ts`); this list is the
 * one place the narrower, scoped path (`modules/event-modules/scoped-toggle.ts`, used by Club teachers, Camporee scoring and Attendance points) is allowed to act, so adding a module to it
 * is a deliberate decision, never a side effect of adding it to the catalog.
 */
export const scopedToggleModuleKeys: readonly EventModuleKey[] = ["club-teachers", "event-scoring", "inspection-scoring", "attendance-points", "debrief", "event-budget", "event-staffing", "recognitions", "baptism-follow-up"];

/**
 * Modules only a system administrator may turn on, and never asked for through the office (#2047): the constituency session holds
 * delegate names and emails, so no event role, request or scoped switch reaches it. It is a decision, not a side effect of the catalog.
 */
export const systemAdminOnlyModuleKeys: readonly EventModuleKey[] = ["constituency-session"];

const definitionsByKey = new Map<string, EventModuleDefinition>(
  eventModuleCatalog.map((definition) => [definition.key, definition]),
);

export function isEventModuleKey(value: unknown): value is EventModuleKey {
  return typeof value === "string" && definitionsByKey.has(value);
}

export function eventModuleDefinition(key: EventModuleKey): EventModuleDefinition {
  return definitionsByKey.get(key)!;
}

/**
 * The facts an applicability rule reads. Only `audience` is needed for the
 * club modules; `hasRankedSeminars` is for the seminar rule and is left out
 * wherever that module is not checked.
 */
export type EventModuleContext = {
  audience: "GENERAL" | "CLUB";
  /** The event has a ranked-interest seminar field on a form, or has run an assignment. */
  hasRankedSeminars?: boolean;
};

export function moduleApplies(key: EventModuleKey, context: EventModuleContext): boolean {
  switch (eventModuleDefinition(key).appliesTo) {
    case "any":
      return true;
    case "club-audience":
      return context.audience === "CLUB";
    case "ranked-seminar":
      return context.hasRankedSeminars === true;
  }
}

/**
 * The modules a new event starts with: public content for every event, and the
 * club modules for a club-audience event. Everything else is off until a
 * system administrator turns it on.
 */
export function defaultModuleKeys(audience: "GENERAL" | "CLUB"): EventModuleKey[] {
  return eventModuleCatalog
    .filter((entry) => entry.alwaysOn || (entry.appliesTo === "club-audience" && audience === "CLUB" && !entry.offByDefault))
    .map((entry) => entry.key);
}

/**
 * The modules a new event is created with when staff chose them on the
 * "Which features does this event use?" step (#965). `requested` undefined is the
 * step skipped: the audience's defaults. Otherwise the always-on modules plus the
 * requested ones that apply to the audience (`canEnableForEvent`): a club module
 * asked for on a general event would only leave a row nothing reads, so it is
 * dropped rather than stored. Duplicates collapse, and the order is the catalog's.
 */
export function creationModuleKeys(
  audience: "GENERAL" | "CLUB",
  requested?: readonly EventModuleKey[],
): EventModuleKey[] {
  if (requested === undefined) return defaultModuleKeys(audience);
  const wanted = new Set<EventModuleKey>(requested);
  return eventModuleCatalog
    .filter((entry) => entry.alwaysOn || (wanted.has(entry.key) && canEnableForEvent(entry.key, audience)))
    .map((entry) => entry.key);
}

/**
 * Visibility reads stored rows only (#741): a module that is off is hidden even
 * where it applies, so turning it off, and its audit entry, mean what they say.
 * New events get their rows at creation (`defaults.ts`). Returns the More card
 * keys of the given modules that are off for the event.
 */
export function hiddenModuleCardKeys(enabled: ReadonlySet<EventModuleKey>, gated: readonly EventModuleKey[]): Set<string> {
  return new Set(gated.filter((key) => !enabled.has(key)).map((key) => eventModuleDefinition(key).cardKey));
}

/**
 * The More card keys of every module that is off for the event (#741 slice 2).
 * The launcher and the Event modules page both read this, so a card is hidden
 * the same way in both. A module that applies to the event but has no row is
 * off: only a system administrator turns it on.
 */
export function disabledModuleCardKeys(enabled: ReadonlySet<EventModuleKey>): Set<string> {
  return hiddenModuleCardKeys(enabled, eventModuleKeys);
}

/** The module a More card belongs to, or `undefined` for an ordinary staff tool. */
export function moduleForCard(cardKey: string): EventModuleDefinition | undefined {
  return eventModuleCatalog.find((definition) => definition.cardKey === cardKey);
}

/**
 * Whether a system administrator may turn the module on for an event. Club-audience
 * modules do not apply to a general event, and enabling one would only leave a row
 * nothing reads, except Honors, which applies to any event that has honors data
 * (sessions, offerings or enrollments; the slice 1 backfill gave those events a
 * row). `dataPresent` is the data the event has (`dataPresentByEvent`). The seminar
 * module is always enableable: an administrator may turn it on before the ranked
 * field exists.
 */
export function canEnableForEvent(
  key: EventModuleKey,
  audience: "GENERAL" | "CLUB",
  dataPresent: ReadonlySet<EventModuleKey> = new Set(),
): boolean {
  if (eventModuleDefinition(key).appliesTo !== "club-audience" || audience === "CLUB") return true;
  return key === "honors" && dataPresent.has("honors");
}

/** Modules a data check can keep on: with the data present, turning one off would change nothing. */
export const dataForcedModuleKeys: readonly EventModuleKey[] = ["merchandise", "seminar-assignments", "day-passes"];

/**
 * Merchandise and Seminar assignments also show when the event already has the
 * data they work on, even with no stored row (#741 review): a first product or a
 * ranked seminar field added later is never hidden. The other modules are
 * row-gated.
 */
/** Why a data-driven module is on without a stored row, for the Event modules page. */
export const dataDrivenReasons: Readonly<Partial<Record<EventModuleKey, string>>> = {
  merchandise: "On because this event has products.",
  "seminar-assignments": "On because this event has a ranked seminar choice.",
  "day-passes": "On because this event has day pass orders.",
};

/** The modules that are on for every event with no stored row. */
export const alwaysOnModuleKeys: readonly EventModuleKey[] = eventModuleCatalog.filter((definition) => definition.alwaysOn).map((definition) => definition.key);

/** Tools that collect attendees' own sharing choices: a copied event starts with them off, to be turned on afresh (#87). */
export const MODULE_KEYS_NOT_CLONED: ReadonlySet<string> = new Set(["exhibitor-leads", "networking"]);
