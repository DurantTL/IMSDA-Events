import { eventRoles } from "@/modules/access/permissions";
import { eventExtraText, systemRoleText } from "@/modules/access/role-descriptions";
import { roleDetails } from "@/modules/access/role-display";
import { clubsAdminGuides } from "@/modules/help/clubs-admin-guides";
import { eventSetupGuides } from "@/modules/help/event-setup-guides";
import { clubsAdminWalkthroughGuides, walkthroughsForGuide } from "@/modules/help/walkthroughs";
import { clubsAdminRecordsHref } from "@/components/system-navigation";
import type { HelpDestination, HelpGuide } from "@/modules/help/types";

/**
 * The guide registry (#1077). Each guide describes how the app works today and
 * points to the real working pages. `docs/HELP-AND-LEARNING.md` says how to add
 * or change one. Wording rules: plain, short sentences; the exact on-screen
 * labels; synthetic examples only; no person's name and no event name.
 */

/** The pages guides depend on, by id, so a menu or route change is found here and not by searching prose. */
export const helpDestinations: Record<string, HelpDestination> = {
  "system-home": { id: "system-home", label: "System management", path: "/admin", scope: "System" },
  "event-dashboard": { id: "event-dashboard", label: "Dashboard", path: "/overview", scope: "Event", permission: "VIEW_EVENT" },
  "create-event": { id: "create-event", label: "Create event", path: "/event-setup", scope: "System" },
  "copy-event": { id: "copy-event", label: "Copy from a past event", path: "/event-setup/copy", scope: "System" },
  "event-templates": { id: "event-templates", label: "Event templates", path: "/admin/event-templates", scope: "System" },
  "event-settings": { id: "event-settings", label: "Event settings", path: "/more/event-settings", scope: "Event", permission: "CONFIGURE_EVENT" },
  "event-team": { id: "event-team", label: "Team", path: "/staff", scope: "Event", permission: "MANAGE_STAFF" },
  "system-team": { id: "system-team", label: "Staff and access", path: "/admin/people", scope: "System" },
  "club-applications": { id: "club-applications", label: "New club applications", path: "/admin/clubs/applications", scope: "Clubs" },
  "club-invites": { id: "club-invites", label: "Club leaders", path: "/admin/clubs/leaders", scope: "Clubs" },
  "registration-forms": { id: "registration-forms", label: "Registration forms", path: "/registration-builder", scope: "Event", permission: "MANAGE_FORMS" },
  "information-forms": { id: "information-forms", label: "Information forms", path: "/information-forms", scope: "Event", permission: "MANAGE_FORMS" },
  "form-templates": { id: "form-templates", label: "Form templates", path: "/admin/form-templates", scope: "System" },
  "club-forms": { id: "club-forms", label: "Club forms", path: "/admin/club-forms", scope: "System" },
  "event-registrations": { id: "event-registrations", label: "Registrations", path: "/people", scope: "Event", permission: "VIEW_SENSITIVE_DATA" },
  "event-imports": { id: "event-imports", label: "Imports", path: "/imports", scope: "Event", permission: "MANAGE_IMPORTS" },
  "club-import": { id: "club-import", label: "Import clubs", path: "/admin/clubs/import", scope: "Clubs" },
  // The Clubs Administrator's pages (#1882). Labels are the Clubs sidebar's own (`clubsAdminGroups`); every page is guarded by `hasClubsAdministration`.
  "club-summary": { id: "club-summary", label: "Club summary", path: "/admin/clubs/summary", scope: "Clubs" },
  "club-transfers": { id: "club-transfers", label: "Club member transfers", path: "/admin/clubs/transfers", scope: "Clubs" },
  "club-monthly-records": { id: "club-monthly-records", label: "Monthly Records", path: clubsAdminRecordsHref, scope: "Clubs" },
  "club-review-records": { id: "club-review-records", label: "Review monthly records", path: "/admin/clubs/reports", scope: "Clubs" },
  "club-year-end": { id: "club-year-end", label: "Club Year-End Reports", path: "/admin/clubs/reports/year-end", scope: "Clubs" },
  "club-people-access": { id: "club-people-access", label: "Staff and access", path: "/admin/people", scope: "Clubs" },
  "event-emails": { id: "event-emails", label: "Communications", path: "/communications", scope: "Event", permission: "MANAGE_COMMUNICATIONS" },
  "system-email": { id: "system-email", label: "Email (central sender and paused events)", path: "/admin/email", scope: "System" },
  "attendee-configuration": { id: "attendee-configuration", label: "Attendee setup", path: "/more/attendee-configuration", scope: "Event", permission: "CONFIGURE_EVENT" },
  "cancellation-policy": { id: "cancellation-policy", label: "Cancellation rules", path: "/finance/cancellation-policy", scope: "Event", permission: "MANAGE_FINANCE" },
  "event-meals": { id: "event-meals", label: "Meals", path: "/more/meals", scope: "Event", permission: "CONFIGURE_EVENT" },
  "event-lodging": { id: "event-lodging", label: "Lodging", path: "/more/lodging", scope: "Event", permission: "CONFIGURE_EVENT" },
  "event-reports": { id: "event-reports", label: "Reports", path: "/more/reports", scope: "Event", permission: "VIEW_REPORTS" },
  "event-check-in": { id: "event-check-in", label: "Check-in", path: "/check-in", scope: "Event", permission: "MANAGE_CHECK_IN" },
  "event-badges": { id: "event-badges", label: "Name badges", path: "/check-in/badges", scope: "Event", permission: "MANAGE_CHECK_IN" },
  "system-readiness": { id: "system-readiness", label: "System readiness", path: "/admin/readiness", scope: "System" },
};

const roleLines = eventRoles.map((role) => `${roleDetails[role].label}: ${roleDetails[role].description}`);

const writtenHelpGuides: readonly HelpGuide[] = [
  {
    id: "choose-workspace",
    title: "Choose System or Event workspace",
    summary: "Know whether a task belongs to the whole organization or to one event, and how to tell where you are.",
    workspace: "Event",
    audience: { kind: "everyone" },
    needs: ["Any staff sign-in. You do not need extra access to follow along."],
    changes: ["Nothing. This guide is reading only."],
    steps: [
      "The Event workspace is for one event: its registrations, payments, emails, forms, check-in, staff and reports.",
      "System administration is for the whole organization: creating events, the club and church directory, shared forms and templates, accounts, email and platform settings. Only system administrators have it.",
      "To work in an event, choose Events in the left bar and pick the event. You can also use the menu with the event's name at the top right of any event page, under the page header.",
      "Look above the page title. In an event you see the event name, then the tabs: Event home, Registrations, Check-in, Communications, Money, Reports and Event setup.",
      "System administrators also see Admin in the left bar. It opens System management, with tabs for System administration, Events, Clubs, People, Forms and Catalogs and settings.",
      "To move between the two, open the Staff account button at the top right. Under Switch workspace, choose Staff workspace or System management.",
      "You only see the pages your role allows. If a page you expect is missing, you may not have that permission for this event.",
      "To jump to a page, type in the search box at the top, which says Search pages, clubs, events, people. Choose a result to open it. It finds pages, clubs, events and churches you can open, and people for system and Clubs Administrators, not individual registrations.",
    ],
    verify: ["The event name above the tabs is the one you expect, or you are on an Admin page and no event name shows."],
    next: "Read the glossary for the words used here, or pick the guide for your task.",
    destinationIds: ["event-dashboard", "system-home"],
    relatedDocs: ["docs/STAFF-EVENT-WORKFLOW.md", "docs/NAVIGATION.md"],
    keywords: ["scope", "workspace", "where am i", "system", "event", "menu", "sidebar", "getting started", "first day", "lost"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "create-or-copy-event",
    title: "Create or copy an event",
    summary: "Start a new event as a private draft, from a template, from scratch, or from a past event.",
    workspace: "System",
    audience: { kind: "system" },
    needs: [
      "The Create an event page in System management.",
      "The event's name, web address and dates. A copy asks for these again; they are never carried over.",
    ],
    changes: [
      "Creates one new event that starts as a private draft. Nothing is public and nobody can register yet.",
      "A copy brings over settings and forms only, as an unpublished draft. Registrations, attendees and payments are not copied.",
    ],
    steps: [
      "Choose Create at the top of the screen, then Event. You can also choose Admin, then Events, then Create an event. Either opens the Create an event page.",
      "Pick how to start: Start blank, Start from template, or Copy from a past event.",
      "To start from a template, choose Start from template. Under Template, pick one. The new event begins with that template's forms and settings. Blank event and Blank club event are starters too.",
      "On a template start, enter the Event name, Web address, Starts on and Ends on.",
      "On a template start, choose Create draft event. You land on the new event's Event settings.",
      "To start blank, choose Start blank. Fill in the details under Event basics.",
      "On a blank start, choose Create event draft at the bottom of the page.",
      "To copy, choose Copy from a past event. Under Copy from, choose the event, then choose Preview the copy plan.",
      "Under What to copy, turn off anything you do not want.",
      "Under New event details, enter the new name, web address and dates.",
      "Read Dates, capacities, and limits to review, and Private links to review. Links that point at the old event are removed from the copy.",
      "Choose Create draft event. A results page says Draft event created and has an Open the new event link.",
    ],
    verify: [
      "The new event shows in the menu with the event's name and is not public.",
      "For a copy, the results list shows how much of each part was copied and what was skipped.",
    ],
    next: "Complete Event settings, then build and publish the registration form.",
    destinationIds: ["create-event", "copy-event", "event-templates", "event-settings"],
    relatedDocs: ["docs/STAFF-EVENT-WORKFLOW.md", "docs/EVENT-FEATURES.md", "docs/EVENT-ARCHIVE.md"],
    keywords: ["new event", "start event", "duplicate", "clone", "last year", "rollover", "template", "draft", "blank"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
    screenshot: { src: "/help/create-event-example.webp", width: 800, height: 632, alt: "The Create an event page. Three choices sit at the top: Start blank, Start from template and Copy from a past event. Below them are the Event basics step and the Publish readiness list, using sample data.", capturedFor: "2026-11-11" },
  },
  {
    id: "invite-staff",
    title: "Invite staff to an event",
    summary: "Give a person staff access to one event. This is different from a club director grant or an attendee registration.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "MANAGE_STAFF" },
    needs: [
      "The Team page for the event. Open Event setup, then the Staff card. If you cannot open it, you do not manage staff for this event.",
      "The person's display name and email address.",
    ],
    changes: [
      "Adds a staff account to this one event with the role you pick.",
      "A person with no staff account yet gets a one-time link to choose their own password. A person who already has one just has this event added, with no email. Other events are not changed.",
    ],
    steps: [
      "A staff invitation gives a person a role in the staff workspace for one event. That is what this guide does.",
      "A club director grant is different. Directors get access to a club, not to an event's staff pages, and it is given by an administrator, or by the club's own director or deputy.",
      "An attendee registration is different too. People register on the public pages, and registering never gives staff access. Staff and volunteers can also be invited to register free through a personal link. That is a registration, not staff access.",
      "Check the event name above the tabs. Choose Event setup, then the Staff card. The Team page opens.",
      "Choose Add staff. A box titled Add a staff account opens.",
      "Type the person's Display name.",
      "Type their Email address.",
      "Pick an Event role. New people start as Read-only staff. The Choose the right staff role guide helps you pick.",
      "Choose Add staff in the box.",
    ],
    verify: [
      "The person appears in the Team list with their role.",
      "For a new account, a message says an activation email was sent. If this site has no account email set up, it shows a one-time activation link once, for you to pass on yourself. The link works for seven days, and the person can use Forgot password for another.",
      "For a person who already has an account, there is no email. They see the event the next time they sign in.",
    ],
    next: "Ask the person to sign in. Later, choose their row to change the role. In that box you can also set Event access to Remove access to this event. Then choose Save access.",
    destinationIds: ["event-team", "system-team", "club-invites"],
    relatedDocs: [],
    keywords: ["invite", "add staff", "volunteer", "access", "team", "new person", "account", "activation", "director", "attendee", "registration link"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "choose-staff-role",
    title: "Choose the right staff role",
    summary: "Pick the smallest event role that lets a person do their job.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "MANAGE_STAFF" },
    needs: [
      "The Team page for the event (Event setup, then the Staff card).",
      "A clear idea of what the person will do, such as check people in or enter meal counts.",
    ],
    changes: ["Changes which pages one person can open for this one event. It does not change other events."],
    steps: [
      "Open Event setup, then the Staff card. On Team, scroll to Role boundaries. Each role lists what it can do.",
      ...roleLines,
      "Pick the smallest role that covers the work. Read-only staff can look at the event workspace and change nothing.",
      `Some access is not a role. ${eventExtraText.VIEW_HEALTH_INFORMATION.name}, ${eventExtraText.FINALIZE_INVOICES.name} and ${eventExtraText.OVERRIDE_REGISTRATION_RULES.name} are given one person at a time by a ${systemRoleText.SYSTEM_ADMIN.name.toLowerCase()}, and no role carries them.`,
      `${systemRoleText.CLUBS_ADMIN.name} and ${systemRoleText.SYSTEM_ADMIN.name.toLowerCase()} are not event roles. You never need either one to follow this guide.`,
      "To change a role, choose the person's row on Team.",
      "Under Event role, choose the new role.",
      "Choose Save access.",
    ],
    verify: [
      "The person's row shows the new role.",
      "Ask them to reload the page. Their tabs then list only the pages the role allows.",
    ],
    next: "If they still cannot do a task, check which page it uses and which role covers it, instead of choosing a bigger role.",
    destinationIds: ["event-team"],
    relatedDocs: [],
    keywords: ["role", "roles", "permission", "permissions", "who can", "access", "event administrator", "finance manager", "check-in staff", "kitchen"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "publish-registration-form",
    title: "Publish a registration form",
    summary: "Build, test and publish the form people use to register, and know which other kinds of form there are.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "MANAGE_FORMS" },
    needs: [
      "The Registration forms page for the event (Event setup, then Registration forms).",
      "The attendee types, questions and prices the event needs.",
    ],
    changes: [
      "Creates or edits this event's registration form and, when you publish, makes that version live.",
      "Publishing the form does not publish the event. The event is published separately on Event settings.",
    ],
    steps: [
      "Choose Event setup, then Registration forms. Check the event name above the tabs.",
      "If the event has no form yet, a list of starting points opens. Pick Blank form or another template, then choose Use template. A form made from a template keeps the definition it was created with.",
      "If the event already has a form, it opens in the editor. Choose New from template at the top to start from a template instead.",
      "In the Editor tab, build the form: add and change the questions in each step. Use Settings & payment for payment settings.",
      "Choose Preview & test. Answer the required questions on each step, then choose Continue, until you reach the Review step.",
      "On the last step, choose Run test submission. If the button says Save draft to test, choose Save draft first. A test creates no registration, sends no email and charges no card. Only the first published version of a form needs one.",
      "Choose Publish version at the top of the editor.",
      "In the box, choose Publish form. This is what creates the form's public link.",
      "Choose Event setup, then Event settings, and read the Publish readiness panel. It lists what the event still needs, including a published, tested registration form. The registration window decides when people can actually submit.",
      "Registration forms are not the only kind of form. A club form is something clubs fill in for events. An information form gathers answers only, with no registration or payment. A Monthly Record is a club's monthly report, filled in by its director. Form templates and the question library are shared starting points kept by system administrators.",
    ],
    verify: [
      "The version shows as Live and Open public form opens the form's public link.",
      "The Publish readiness panel on Event settings counts the registration form as done.",
    ],
    next: "Finish the rest of the readiness list on Event settings, then publish the event.",
    destinationIds: ["registration-forms", "information-forms", "event-settings", "form-templates", "club-forms"],
    relatedDocs: ["docs/STAFF-EVENT-WORKFLOW.md", "docs/FORM-TEMPLATES.md", "docs/FORM-VISIBILITY-RULES.md"],
    keywords: ["form", "forms", "registration form", "publish", "builder", "test submission", "template", "club form", "information form", "monthly record", "question library", "survey"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "find-a-registration",
    title: "Find a registration",
    summary: "Search the Registrations list, narrow it with filters, and read what each count and time means.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "VIEW_SENSITIVE_DATA" },
    needs: ["The Registrations page for the event."],
    changes: ["Nothing. Searching and filtering only change what the list shows."],
    steps: [
      "Choose Registrations in the event tabs, then All registrations. Check the event name above the tabs.",
      "Each row is one registration, which can cover a whole party: its attendees, submitted choices, payments, emails and status in one record.",
      "Type a name, email address or confirmation code in the search box on the page. The list narrows as you type.",
      "The search box at the very top of the screen is different. It finds pages, clubs, events and churches, and people for system and Clubs Administrators, not registrations.",
      "To cut the list quickly, open the filter beside the search box. It starts on All records. Pick one, such as Balance due or Waitlisted.",
      "For more filters, choose Advanced search.",
      "Pick any of Status, Attendee type, Source, Waitlist, Payment and Check-in. Tag and form-answer filters show up when the event has them.",
      "Choose Search. Advanced search looks at the whole event and pages the results.",
      "Read the count line. It says how many registrations are shown, and how many people are expected. When the list is sorted, a short note says how.",
      "Times on a registration are shown in the event's own time zone.",
    ],
    verify: ["The count line matches the filters you chose."],
    next: "Open a registration to see its attendees, payments and emails.",
    destinationIds: ["event-registrations"],
    relatedDocs: [],
    keywords: ["search", "find", "registrations", "people", "filter", "advanced search", "count", "time zone"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "import-with-preview",
    title: "Import with preview",
    summary: "Load a file safely: preview every change first, then commit only when it looks right.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "MANAGE_IMPORTS" },
    needs: [
      "The Imports page for the event (Registrations tab, then Imports).",
      "The file (a CSV for event imports), kept on your computer only. Do not email it, post it in chat or paste it into an issue.",
    ],
    changes: ["Nothing during the preview. Committing adds or updates registrations and attendees for this event."],
    steps: [
      "Choose Registrations in the event tabs, then Imports. Check the event name above the tabs.",
      "Under Choose a source snapshot, choose Choose CSV files and pick the standard flat CSV, or the exports it names together. Flat CSV template and Fictitious sample show the layout.",
      "Choose Preview import.",
      "Read the Reconciliation totals so you know what the event holds now.",
      "Under Exactly what will change, open any row to compare Current with From CSV.",
      "To look at one kind of row, use the filters: All, Creates, Updates, Unchanged or Issues.",
      "If there are errors, fix the file and preview again. Commit import stays off while there are any. Download exceptions CSV lists them.",
      "When it looks right, choose Commit import.",
      "A box asks Commit this staging import? Choose Commit local import, or choose Review again to go back.",
      "Club imports take the old website's JSON export, not a CSV, but work the same way: nothing is created until you press Import. They have their own runbook, and so do health record imports.",
    ],
    verify: [
      "The run shows in Run history.",
      "The Reconciliation totals now match what you expected.",
    ],
    next: "Delete the file from your computer when you are done.",
    destinationIds: ["event-imports", "club-import"],
    relatedDocs: ["docs/CLUB-IMPORT-RUNBOOK.md", "docs/HEALTH-RECORD-IMPORT-RUNBOOK.md"],
    keywords: ["import", "csv", "upload", "preview", "commit", "spreadsheet", "snapshot", "reconcile", "club import", "registrations file"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
    screenshot: { src: "/help/imports-example.webp", width: 800, height: 601, alt: "The Imports page with the Choose a source snapshot step, the Preview import button and the Reconciliation totals, using sample data.", capturedFor: "2026-11-11" },
  },
  {
    id: "resolve-email-problem",
    title: "Resolve an email problem",
    summary: "Find out why an email did not arrive: the message, the event's email setting, or the central sender.",
    workspace: "Event",
    audience: { kind: "event-permission", permission: "MANAGE_COMMUNICATIONS" },
    needs: [
      "The Emails page for the event (Communications tab). Open its Delivery log.",
      "The address the message was meant for. A system administrator looks after the central sender.",
    ],
    changes: ["Nothing, while you only look. A resend or a pause change is a separate, deliberate step."],
    steps: [
      "Choose Communications in the event tabs. The page is called Emails. Open the Delivery log tab.",
      "Find the message. The filters All, Queued, Captured, Failed, Suppressed, Sent and Cancelled narrow the list. Choose a row to see its subject, body and delivery attempts.",
      "Read its status. Queued and Processing mean it is still waiting to go out.",
      "Captured means the email was kept here and not sent. An event that is paused, or a site with no email provider set up, only captures email.",
      "Failed usually means a problem with the address. Check it on the registration.",
      "A Suppressed address gets no email, confirmations included, until a system administrator re-enables it on Email.",
      "A registrant's confirmation can be resent. Choose its row, then Resend this registration confirmation. This is offered once the message is no longer Queued or Processing. Sending the copy to a different address also needs permission to view sensitive data and manage registrations.",
      "Every event sends from one central sender address, and an event cannot change it. If the sender is not set, emails wait and go out once it is saved. They are not lost. The Settings tab changes the display name, the reply-to address and who gets internal registration emails, but not the sender address. Changing who gets internal registration emails also needs permission to view sensitive data and manage registrations.",
      "A system administrator manages the rest on Email (Admin, then Email under Settings). Delivery & sender holds the central sender, Events with email paused lists paused events, and Is email getting through? shows the provider, delivery reports and recent problems. Staff alerts are on the same page.",
      "If you are not a system administrator, tell one which event and roughly when. Do not send addresses or message text in chat.",
    ],
    verify: [
      "The message's status changes to Sent, or you know which of the causes above applies.",
      "A paused event shows under Events with email paused until it is resumed.",
    ],
    next: "If it is still stuck, give the system administrator the event and the time, and let them check email health.",
    destinationIds: ["event-emails", "system-email"],
    relatedDocs: ["docs/PHASE-0-EMAIL-MATRIX.md", "docs/DEADLINE-REMINDERS.md", "docs/FORM-NOTIFICATIONS.md"],
    keywords: ["email", "mail", "not received", "bounce", "bounced", "failed", "paused", "sender", "spam", "delivery", "message", "staff alerts", "resend"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "understand-system-readiness",
    title: "Understand System readiness",
    summary: "Read the readiness page correctly: it records evidence, it does not approve or switch anything on.",
    workspace: "System",
    audience: { kind: "system" },
    needs: ["The System readiness page. Open it from the note under System health on the System administration tab, or search for it in the box at the top."],
    changes: ["Nothing, while you read. Choosing Tick records that a person did the work, with who and when."],
    steps: [
      "Open System readiness.",
      "Read Four different things at the top. Live health is measured now and shows on the System administration tab. Implemented behavior is what the app already does. Human evidence is what a person ticked. Remaining setup is what is still unchecked.",
      "Read What the app can verify. Each row shows a status, such as OK or Needs attention. A check that could not be read says so. It is never counted as done.",
      "Under Server and backups and Go-live sign-offs, Tick records that a person did the work as of that date. It does not re-check anything and does not perform the action.",
      "Reload the page to check again.",
      "Read What is still to do. It lists the items that need attention, could not be checked, or are not ticked yet.",
    ],
    verify: [
      "You can say, for any item, whether it was measured by the app or ticked by a person.",
      "Nothing on this page counts as approval, a go-live decision or a permission grant.",
    ],
    next: "Open the System health panel on the System home for live readings, and use the production readiness documents for the rest.",
    destinationIds: ["system-readiness", "system-home", "system-email"],
    relatedDocs: ["docs/PRODUCTION-READINESS-PROGRESS.md", "docs/PRODUCTION-READINESS-REVIEW.md"],
    keywords: ["readiness", "ready", "checklist", "go live", "launch", "health", "evidence", "tick", "sign-off", "production"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  {
    id: "inspect-system-health",
    title: "Inspect System health",
    summary: "Read the live System health panel: what was measured, when, and what could not be read.",
    workspace: "System",
    audience: { kind: "system" },
    needs: ["The System administration tab of System management (Admin in the left bar). System health is a panel on it."],
    changes: ["Nothing. This guide is reading only."],
    steps: [
      "Choose Admin in the left bar, then find System health. It shows only what was measured. A reading that could not be made is shown as unavailable, never as healthy or zero.",
      "Each signal has three lines: Checked says what was looked at, Result says what was found, and When says when it was observed.",
      "The signals are Email sweep, Email queue, Open alerts and Email delivery problems.",
      "Read the word beside each name. Stale means the evidence is old and does not show whether the job is running now. Partial means some of what the signal needs could not be read, so a number may be a floor. Unavailable means no reading was made. Never reported means nothing has ever reported.",
      "Reload the page to take a new reading.",
      "Choose Full health report. It opens the System report, which lists every reading with what was checked, when and what it found. Problems come first.",
    ],
    verify: [
      "For each signal you can say what it checked, when it was observed, and whether that reading is current, stale, partial or unavailable.",
      "You do not read an unavailable signal as healthy.",
    ],
    next: "For an email problem, follow Resolve an email problem. System readiness holds the go-live sign-offs and the setup still to do. Those are not health readings.",
    destinationIds: ["system-home", "system-email", "system-readiness"],
    relatedDocs: ["docs/PRODUCTION-READINESS-PROGRESS.md"],
    keywords: ["health", "system health", "monitor", "email sweep", "queue", "alerts", "stale", "unavailable", "measured", "status"],
    owner: "Communication office",
    lastReviewed: "2026-11-11",
  },
  ...eventSetupGuides,
  ...clubsAdminGuides,
];

/**
 * Every staff guide: the written ones (each with a "See it step by step" link where a walkthrough covers the same task), then the
 * Clubs Administrator walkthroughs (#1882), which carry the pictures.
 */
export const helpGuides: readonly HelpGuide[] = [
  ...writtenHelpGuides.map((guide) => (walkthroughsForGuide[guide.id] ? { ...guide, walkthroughIds: walkthroughsForGuide[guide.id] } : guide)),
  ...clubsAdminWalkthroughGuides,
];

export function findGuide(id: string): HelpGuide | undefined {
  return helpGuides.find((guide) => guide.id === id);
}

export const helpDocsBaseUrl = "https://github.com/DurantTL/IMSDA-Events/blob/main/";

/** A repository doc as a GitHub link. */
export function docUrl(path: string): string {
  return `${helpDocsBaseUrl}${path}`;
}

/** The text of a doc link: the file name without the folder or extension. */
export function docLabel(path: string): string {
  return path.replace(/^docs\//, "").replace(/\.md$/, "");
}
