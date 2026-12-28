# Site map (#1558)

Every page in the system, who can open it, and where it is in the menus. Staff workspace pages are in the generated
[staff workspace route matrix](STAFF-WORKSPACE-ROUTES.md); every other page is in a table below.

`tests/site-map-1558.test.ts` fails when a page (`page.tsx` under `app/`) has no row here or in the staff matrix, when a
page has two rows, or when a row names a page that no longer exists. When you add a page:

- a staff workspace page (`app/(workspace)/...`, `/archived-events`, `/select-event`, `/check-in-station`): rerun
  `npx tsx docs/generate-staff-workspace-map.ts`;
- any other page: add a row to the matching table below.

This is documentation only. A menu entry is never permission: every page keeps its own server-side check, and a menu
shows only the items the viewer may open. How menus and back links work is in [NAVIGATION.md](NAVIGATION.md);
`tests/page-reachability-1731.test.ts` proves every staff and portal page can be reached from a menu or a parent page.

Columns: **Route** is the address, with `[name]` for a part that changes. **Who** is who the page is for. **In the
menus** is the menu item, or the page or message that links to it. "Old address" pages only send people on to the
page that replaced them.

## Menus at a glance

| Area | Menu | Items | Source |
| --- | --- | --- | --- |
| Public site | Top bar (shared with the sign-in and registration pages) | Logo (Home); tabs Events, Calendar, Club ministry; a Help button; then Sign in, or My account / Staff workspace for a signed-in person. On a phone the tabs and Sign in are in a Menu. Staff can add header and footer links on the site content page. | `components/shared-top-bar.tsx`, `components/public-site-bar.tsx`, `components/public-explore-nav.tsx`, `components/public-header-links.tsx` |
| Your account | Account tabs | Overview, My registrations, Profile, My club / My clubs, Club coordination, Leader directory, Help | `components/account-portal-nav.ts` |
| Club portal | Club tabs (a menu line on narrow screens, a phone bar with More) | Home, Roster (pills: Roster, Honors, Class tracking), Events, Records (pills: Monthly Records, Forms, Health), Orders, Club tools, Club settings; Home also has a Jump to card | `modules/club-rosters/portal-nav.ts` |
| Club coordination (Area Coordinator) | Coordinator tabs | Overview, Clubs, Monthly Records, Points, Club events, Team approvals, New clubs, Email drafts, Waitlists; TLT directory for the TLT director; Master Guide approvals when a club uses it; Shared with you while a club has given the coordinator access to a club-made form | `components/area-clubs-subnav.tsx` |
| A club an Area Coordinator is viewing | Club tabs (view only) | Home, Roster, Honors, Events, Club forms, Monthly Records, Earned awards | `modules/club-rosters/portal-nav.ts` (`areaViewedClubNavItems`) |
| Staff workspace | Rail, area tabs, event tabs | See the [staff workspace route matrix](STAFF-WORKSPACE-ROUTES.md) | `components/staff-areas.ts`, `components/staff-event-tabs.ts` |

## Public site

| Route | Who | In the menus | What it is for |
| --- | --- | --- | --- |
| `/` | Anyone | Header: Home | The public front page |
| `/events` | Anyone | Header: Events | Events open for registration |
| `/events/[eventSlug]` | Anyone (published events) | An event card on Events | An event's public page |
| `/events/[eventSlug]/pages/[pageSlug]` | Anyone, while the event website is on and the page is published | The event website's header menu, or a link staff share | An extra page of an event website |
| `/event-site/[address]` | Anyone, while the event website is on and has its own address | Only by opening that address (`<address>.<base domain>`); never typed or linked as this path | The event page on the event website's own address |
| `/event-site/[address]/pages/[pageSlug]` | Anyone, on the same terms, for a published page | The event website's header menu on its own address | An extra page on the event website's own address |
| `/events/[eventSlug]/forms/[slug]` | Anyone (public events) | A link the conference shares, or an embed | An event information form |
| `/events/[eventSlug]/day-passes` | Anyone (public events with Day passes switched on) | A link the conference shares | Buy day passes without naming each person; places an unpaid order held for a short time |
| `/calendar` | Anyone | Header: Calendar | The conference calendar |
| `/clubs` | Anyone | Header: Club ministry | The club ministry page; a listed club can show its upcoming meetings |
| `/clubs/forms` | Anyone | Club forms on Club ministry | Public list of club forms |
| `/clubs/forms/apply/[templateKey]` | Anyone | A form on the club forms list | An open club application |
| `/clubs/register` | Anyone | Register a new club on the club forms list | Apply to start a new club |
| `/clubs/register/[token]` | The person the invitation was emailed to | Link in an invitation email | New club application from an invitation |
| `/club-forms/[token]` | The person given the private link | Private link from the club | Fill in a club form |
| `/club-made-forms/[token]` | The parent given the private link | Private link from the club | Fill in a form the club made |
| `/parent-signup/[token]` | A parent given the link and key | Link from the club's director | Sign a child up with a club for one event |
| `/parent-signup/status/[token]` | The parent who signed up | Private link in the email | See or change that sign-up |
| `/parent-signup/invite/[token]` | A parent the director invited | Private link from the club's director | Finish one child's sign-up for one event |
| `/youth-approval/[token]` | A parent of a Pathfinder or TLT under 18 | Private link in the email | Approve, decline or switch off the account; give or withdraw permission for club chat when teens in club groups is on |
| `/youth-approval/[token]/groups/[groupId]` | The same parent | Read, on the private page | Read one of the child's club groups since they joined (read only) |
| `/constituency/[token]` | A church's own contact, given the private link by the conference secretary's office | Private link from the secretary's office (made on Church setup, shown once) | Name the church's regular delegates and alternates for the constituency session; shows the church's allotment and only the names that church sent |
| `/health-records/[token]` | The person given the private link, when health records are on | Private link from the club | Fill in a Health Record |
| `/forms/[slug]` | Anyone | A link the conference shares, or an embed | A general information form |
| `/register/[eventSlug]` | Anyone | Event address; goes to the event page when it has one | Registration entry for an event |
| `/register/[eventSlug]/[formSlug]` | Anyone, while registration is open | The register button on the event page | An event registration form |
| `/register/[eventSlug]/general` | Anyone, while registration is open | The event's general registration link | General registration link (`docs/GENERAL-REGISTRATION-LINK.md`) |
| `/register/[eventSlug]/group` | Anyone, while registration is open | The event's group registration link | Register a group |
| `/register/finish/[token]` | The registrant staff started a registration for | Private link in an email from staff | Finish a registration staff started (the public form, prefilled) |
| `/event-preview/[token]` | The person given the private link, until it expires or is turned off | Preview link made on the event page editor | Preview of an event page with its unpublished changes |
| `/event-preview/[token]/pages/[pageSlug]` | The person given the private link, until it expires or is turned off | The preview banner and header menu of an event preview | Preview of an extra event website page, published or not |
| `/manage/[token]` | The person given the registration's private link | Link in registration emails | Manage one registration |
| `/recover-registration` | Anyone | "Find a registration made with another email" | Find a registration or get its link again |
| `/support` | Anyone | Help popup, account Help and staff Help | Ask a question, report a problem or suggest a feature; signed-in people see replies |
| `/pay/club/[token]` | The person given the private link | Private link from the club | Pay a club charge by card into the club's own account, with no sign-in |
| `/pay/club/stop/[token]` | The payer who turned on automatic charges | Stop link in the automatic-charge emails | Stop future automatic card charges for a payment plan with a confirm button, with no sign-in; names no person |
| `/pay/club/paypal-return` | The payer, coming back from PayPal | PayPal's approval page, after paying or cancelling | Says in words how a PayPal payment ended (received, being confirmed, not finished, could not be completed); names no club, amount or person, with no sign-in |
| `/pay/square/return/[returnId]` | The person who just paid | Square sends people back here after checkout | Payment status after card checkout |
| `/staff-invite/[token]` | The person the invitation was emailed to | Link in a staff invitation email | Accept a staff invitation |
| `/unsubscribe/[token]` | The person the email was sent to | Link in an event announcement email | Event email preferences |
| `/verify` | Anyone with a certificate | Address printed on a club certificate; the check page's own form | Type a certificate's verification number to check it |
| `/verify/[code]` | Anyone with a certificate | QR code or link on a printed club certificate | Whether a certificate is genuine, with its honor or class, date and club only |
| `/documents/[token]` | The person the email was sent to, until the link expires | Private link in an email | Download a document staff emailed as an expiring link |
| `/embed/[eventSlug]/[formSlug]` | Anyone | Embedded on another website | An embedded registration form |
| `/embed/calendar` | Anyone | Embedded on another website (`docs/CALENDAR-WIDGET.md`) | Embedded upcoming events |

## Sign-in and account access

| Route | Who | In the menus | What it is for |
| --- | --- | --- | --- |
| `/sign-in` | Anyone signed out | Header: Sign in | One sign-in for staff and attendees |
| `/login` | Anyone with an old bookmark or return link | Not in a menu | Permanent redirect to `/sign-in`, keeping `next`, `error` and `staff=1` |
| `/forgot-password` | Staff | The password reset link on sign-in | Ask for a staff password reset |
| `/reset-password` | The person the email was sent to | Link in a password reset or account activation email | Choose a password |
| `/no-access` | A signed-in person with no event to open | Sent here after sign-in | Explains that no event is assigned yet |
| `/profile` | Staff | Staff account menu: Profile | Edit profile (staff and, when signed in, attendee) |
| `/profile/sign-in` | Anyone with an old link | Not in a menu | Permanent redirect to `/sign-in?next=/profile` |
| `/account/sign-in` | Anyone with an old bookmark or return link | Not in a menu | Permanent redirect to `/sign-in`, keeping `next`, `error` and `staff=1` |
| `/account/sign-in/code` | Attendees during sign-in | A step of attendee sign-in | Sign in with an emailed code |
| `/account/sign-up` | Anyone signed out | Account link on registration forms | Create an attendee account |
| `/account/youth-join` | A Pathfinder or TLT aged 13 to 17 with a club code | Create your account, when youth accounts are on | Make their own account with a parent's email |
| `/account/youth-waiting` | A youth whose account is not approved or is off | Signing in to that account | Waiting for a parent; ask them again |
| `/account/forgot-password` | Attendees, signed out | "Forgot password?" on sign-in | Ask for an attendee password reset |
| `/account/two-step` | Attendees during sign-in | A step of attendee sign-in | Second sign-in step |
| `/account/two-step/recover` | Attendees during sign-in | A link on the second sign-in step | Recover a lost second step with an emailed code |
| `/account/verify-email` | The person the email was sent to | Link in an email | Confirm a changed email address |
| `/account/help/authenticator` | Anyone | "Which app should I use?" in two-step settings | Authenticator app help |

## Your account (attendees)

Every page below needs a signed-in account; each page checks again for its own audience.

| Route | Who | In the menus | What it is for |
| --- | --- | --- | --- |
| `/account` | Signed-in attendee | Account tabs: Overview | Account home: upcoming events and other roles |
| `/account/registrations` | Signed-in attendee | Account tabs: My registrations | The account's own registrations |
| `/account/profile` | Signed-in attendee | Account tabs: Profile | Profile, two-step and passkey settings |
| `/account/booth/[token]` | Signed-in attendee who scans an exhibitor's booth code | The booth QR code (printed from Exhibitors) | See what would be shared and choose to share a contact card (`docs/EXHIBITOR-LEADS.md`) |
| `/account/booth-leads` | Exhibitor contacts (account email listed on an exhibitor) | Account tabs: Booth leads | The contact's own exhibitor's shared cards, follow-up and CSV |
| `/account/networking` | Attendee with a networking profile, or an adult registered for an event that offers it | Account tabs: Networking | The events they can use networking at; leave it, even after it is off (`docs/NETWORKING.md`) |
| `/account/networking/[eventId]` | Adult registered for the event (leaving: anyone with a profile) | Networking; the event page | Opt-in profile, meetings, search for people, block and report |
| `/account/community-points` | Signed-in adult attendee (not youth accounts), their own only | Profile: My community points; an event community: My community points | Their own community points, badges and history by event, and the choice to show badges to others; points and history are private and there is no ranking |
| `/account/shared-contacts` | Signed-in attendee who has shared a card | Account tabs: Shared contacts | What they shared with exhibitors, and stop sharing |
| `/account/security` | Signed-in attendee | Old address; goes to Profile | - |
| `/account/events/[eventSlug]` | Signed-in attendee registered for the event; staff can preview | An upcoming event on Overview, account banners; staff preview links | The attendee's event page |
| `/account/events/[eventSlug]/community` | Signed-in attendee registered for the event, when the community is on (not youth accounts); staff can preview read-only | Open community on the attendee's event page; Attendee preview on Attendee community | Posts by topic, replies, Amen, pinned posts, announcements, rules, who is coming (networking) and recent event photos; read-only from a set number of days after the event until its posts are deleted |
| `/account/events/[eventSlug]/photos` | Signed-in attendee registered for the event (or who uploaded a photo there), when Event photos is on | Open event photos on the attendee's event page | Share and see the event's attendee photos, delete your own, ask for one to be removed |
| `/account/help` | Any signed-in account | Account tabs: Help | Portal help guides for the person's roles |
| `/account/help/[guideId]` | Any signed-in account the guide is for | A guide on Help | One help guide |
| `/account/leader-directory` | Club directors, deputies and Area Coordinators, when the conference turns it on | Account tabs: Leader directory | Club leaders across the conference (`docs/LEADER-DIRECTORY.md`) |
| `/account/groups` | Adult club leaders and staff who are in a group, may ask to join one, or were declined or removed, when the conference turns it on; teens 13 to 17 on a youth account when teens are also on | Account tabs: Groups | Their club groups, the usage agreement and requests to join (`docs/CLUB-GROUP-CHAT.md`) |
| `/account/groups/[groupId]` | Members of that group | Account > Groups | One group's conversation |
| `/account/instructor` | Instructors (honor classes or training tracks) | "Your other roles" on Overview, or "Teaching" under Events in the club menu | The instructor's classes (`docs/HONORS-INSTRUCTORS.md`) |
| `/account/instructor/[offeringId]` | The class's instructor | A class on the instructor's list | One class roster |
| `/account/instructor/tracks/[trackId]` | The track's instructor | A training track on the instructor's list | One training track roster (name and club) |
| `/account/visiting-club/[token]` | The account a private link was emailed to, or any signed-in account with an event's shared sign-up link (when staff turned it on) | Link in a visiting club email, or a link staff share | Bring a visiting club (`docs/VISITING-CLUBS.md`) |

## Club portal (club directors and club leaders)

Each club page is for that club's leaders. Some tabs are for certain club roles only: the club tabs show only what the
person's role allows. Print views open from the page named and have no tab of their own.

| Route | Who | In the menus | What it is for |
| --- | --- | --- | --- |
| `/account/clubs` | Club directors; staff acting as a director | Account tabs: My club / My clubs | The person's clubs; one club goes straight to it |
| `/account/clubs/choose` | Club directors | The club forms list, to pick a club | Choose which club a task is for |
| `/account/club-registration/[eventSlug]` | Club leaders who register for events | The club button on an event's public page | Register a club for an event |
| `/account/clubs/[organizationId]` | The club's leaders | Club tabs: Home | Club home: setup steps and section cards |
| `/account/clubs/[organizationId]/roster` | Director, deputy, registrar | Club tabs: Roster | The club roster |
| `/account/clubs/[organizationId]/roster/export` | Director, deputy, registrar | "Build a roster export" on Roster | Roster export |
| `/account/clubs/[organizationId]/roster/next-year` | Director, deputy | Club home and Roster | Start next year's roster |
| `/account/clubs/[organizationId]/roster/[memberId]/health` | Director, deputy, when health records are on | A member's Health tab on Roster | One member's Health Record |
| `/account/clubs/[organizationId]/roster/[memberId]/photo` | Director, deputy, only while the director-added photos switch is on | A member's "Profile photo" action on Roster (adults with no account) | Add, change or remove an adult member's photo, with the consent statement |
| `/account/clubs/[organizationId]/roster-health` | Director, deputy, when turned on | Club home card; button on Roster | Roster health list |
| `/account/clubs/[organizationId]/staff-training` | Director, deputy, when turned on | Roster; Club tools | Staff certifications and workshops; conference staff acting as director also record outside training (#493) |
| `/account/clubs/[organizationId]/honors` | Director, deputy, registrar | Club tabs: Roster, Honors pill | Members' honors |
| `/account/clubs/[organizationId]/honors/[honorId]` | Director, deputy, registrar | An honor in a member's history on Honors | One honor's requirements, with the credit line |
| `/account/clubs/[organizationId]/exports/honors` | Director, deputy, registrar | Print on Honors | Printable honors report |
| `/account/clubs/[organizationId]/honors/archive` | Director, deputy | Past members on Honors | Past members' names and honors; delete one or all |
| `/account/clubs/[organizationId]/honors/import` | Director, deputy, registrar | Import a spreadsheet on Honors | Check a club's honors spreadsheet, save the honors, undo a save |
| `/account/clubs/[organizationId]/class-tracking` | Director, deputy, registrar | Club tabs: Roster, Class tracking pill | Earned awards and class completions |
| `/account/clubs/[organizationId]/class-tracking/[personId]` | Director, deputy, registrar | A member on Class tracking | One member's class history |
| `/account/clubs/[organizationId]/exports/class-tracking` | Director, deputy, registrar | Print on Class tracking | Printable class tracking report |
| `/account/clubs/[organizationId]/events` | The club's leaders | Club tabs: Events | The club's events |
| `/account/clubs/[organizationId]/events/[eventId]` | The club's leaders | An event on Events | One event: registration, team list, actions |
| `/account/clubs/[organizationId]/events/[eventId]/packet` | The club's leaders | The event's page | Club packet for the event |
| `/account/clubs/[organizationId]/events/[eventId]/schedule` | The club's leaders | The event's page (print view) | Printable class schedule |
| `/account/clubs/[organizationId]/events/[eventId]/parent-signups` | The club's director | The event's page | Approve or decline parent sign-ups |
| `/account/clubs/[organizationId]/events/[eventId]/team-form` | The club's leaders | The event's page | The club's team form |
| `/account/clubs/[organizationId]/events/[eventId]/team-form/blank` | The club's leaders | The event's page (print view) | Blank team form |
| `/account/clubs/[organizationId]/forms` | Director, deputy | Club tabs: Records, Forms pill | Club forms, filled forms and private links |
| `/account/clubs/[organizationId]/forms/[templateKey]/new` | Director, deputy | "Start a form" on Forms | Fill in a club form |
| `/account/clubs/[organizationId]/forms/submissions/[submissionId]` | Director, deputy | A filled form on Forms | One filled form |
| `/account/clubs/[organizationId]/forms/submissions/[submissionId]/roster` | Director, deputy | "Add to roster" on a filled form | Add a roster member from a form |
| `/account/clubs/[organizationId]/forms/outings/new` | Director, deputy | "New outing" on Forms | New outing permission slip |
| `/account/clubs/[organizationId]/forms/outings/[outingId]` | Director, deputy | An outing on Forms | One outing and its signatures |
| `/account/clubs/[organizationId]/forms/outings/[outingId]/edit` | Director, deputy | Edit outing on the outing, until the first slip is sent | Edit outing permission slip |
| `/account/clubs/[organizationId]/forms/outings/[outingId]/print` | Director, deputy | Print on the outing (print view) | Outing binder page |
| `/account/clubs/[organizationId]/forms/made/new` | Director, deputy (not staff acting as them) | "New form" under Club-made forms on Forms | New club-made form, or start from a conference sample |
| `/account/clubs/[organizationId]/forms/made/[formId]` | Director, deputy (not staff acting as them) | A form under Club-made forms on Forms | One club-made form: send, answers, totals, Paid, Close, CSV, ask for help (give or remove access), the access log, copy and reply email addresses |
| `/account/clubs/[organizationId]/forms/made/[formId]/edit` | Director, deputy (not staff acting as them) | "Edit draft" on a club-made form | Edit a draft club-made form |
| `/account/clubs/[organizationId]/health` | Director, deputy | Club tabs: Records, Health pill | The club's event health information |
| `/account/clubs/[organizationId]/numbers` | Director, deputy | Club home: Jump to card | The club's own portal numbers and Monthly Records on time |
| `/account/clubs/[organizationId]/records` | Director, deputy, reporter | Club tabs: Records, Monthly Records pill | Monthly Records |
| `/account/clubs/[organizationId]/reports/year-end/[year]` | Director, deputy, reporter | Monthly Records | Year-End Report |
| `/account/clubs/[organizationId]/orders` | Director, deputy, registrar | Club tabs: Orders | Orders and supplies on hand |
| `/account/clubs/[organizationId]/orders/print` | Director, deputy, registrar | Print on Orders (print view) | Printable order list |
| `/account/clubs/[organizationId]/club-info` | Director, deputy | Club tabs: Club settings | Club profile, club admins and optional features |
| `/account/clubs/[organizationId]/tools` | Director, deputy, registrar, when a feature is on that the role can open | Club tabs: Club tools; club search | The optional features turned on, one tile each with a short status, and (director, deputy) the ones still off |
| `/account/clubs/[organizationId]/letters` | Director, deputy, when turned on | Open button on its tile on Club tools | Letters and certificates |
| `/account/clubs/[organizationId]/letters/[templateId]/print` | Director, deputy, when turned on | "Open print view" on Letters | Printable letters |
| `/account/clubs/[organizationId]/units` | Director, deputy, when turned on | Open button on its tile on Club tools | Units for the club year: name, counselor, captain and scribe (labels), and who is in each |
| `/account/clubs/[organizationId]/equipment` | Director, deputy, when turned on | Open button on its tile on Club tools | The club's equipment list, what is lent out and to whom with due dates, taking items back with their condition, and what is overdue (#1699) |
| `/account/clubs/[organizationId]/unit-scoring` | Director, deputy, when turned on | Open button on its tile on Club tools | What the club's units are scored on, each meeting's scores per unit, and unit totals and rankings for the club year, inside the club only (#494) |
| `/account/clubs/[organizationId]/documents` | Director, deputy, when turned on | Open button on its tile on Club tools | The club's own uploaded files (bylaws, budgets, plans): upload, download and delete, with the space used (#1708) |
| `/account/clubs/[organizationId]/quizzes` | Director, deputy, when turned on | Open button on its tile on Club tools | The club's multiple-choice quizzes with Practice, Edit and Delete, the conference's quizzes, and links and results; a practice run saves nothing (#1702) |
| `/account/clubs/[organizationId]/quizzes/new` | Director, deputy, when turned on | "New quiz" on Quizzes | Write a quiz: title, optional time limit, questions with choices and the right answer |
| `/account/clubs/[organizationId]/quizzes/[quizId]` | Director, deputy, when turned on | "Edit" on a quiz card on Quizzes | Change a quiz |
| `/account/clubs/[organizationId]/quizzes/[quizId]/practice` | Director, deputy, when turned on | "Practice" on a quiz card on Quizzes | Take a quiz as practice: optional countdown, automatic score at the end, never saved |
| `/account/clubs/[organizationId]/quizzes/[quizId]/results` | Director, deputy (signed in as themselves), when turned on | "Links and results" on a quiz card on Quizzes | Make, copy and turn off one-try links for a person or unit; results table with delete (#1702) |
| `/quiz/[token]` | Anyone with the link | A link a director or deputy sends | Take a quiz once, no sign-in; no person's name; score shown at the end (#1702) |
| `/account/clubs/[organizationId]/courses` | Director, deputy, when turned on (names and passes: signed in as themselves) | Open button on its tile on Club tools | Conference training courses and who passed, with certificates (#493) |
| `/account/clubs/[organizationId]/courses/[courseId]` | Director, deputy (signed in as themselves), when turned on | "Give and follow" on a course card on Courses | Make and turn off a private course link for an adult or staff member; lessons opened and passes (#493) |
| `/account/clubs/[organizationId]/courses/certificates/[completionId]` | Director, deputy (signed in as themselves), when turned on | "Certificate" on a pass on Courses or Staff training | Printable certificate for one course passed (#493) |
| `/course/[token]` | Anyone with the link | A link a director or deputy sends | Read a course's lessons and take its quiz, no sign-in; no person's name (#493) |
| `/account/clubs/[organizationId]/certificates` | Director, deputy, when turned on | Open button on its tile on Club tools | Class and honor certificates, and the printed certificates with a Void button |
| `/account/clubs/[organizationId]/certificates/print` | Director, deputy, when turned on | "Print certificates" on Certificates | Preview of the certificates (records nothing), then "Record and print" gives each a verification number and QR code |
| `/account/clubs/[organizationId]/charts` | Director, deputy, registrar (birthdays and age groups: director, deputy), when turned on | Roster; Club tools | Roster charts and birthdays; report download: director, deputy |
| `/account/clubs/[organizationId]/messages` | Director, deputy, when turned on | Open button on its tile on Club tools | Email the club's parents or staff, one message a day, and the history of sent messages |
| `/account/clubs/[organizationId]/messages/drafts` | Director, deputy, when turned on | "build an email from blocks" on Club messages | The club's saved block email drafts and a box to start one; nothing is sent |
| `/account/clubs/[organizationId]/messages/drafts/[draftId]` | Director, deputy, when turned on | "Open" on a draft in Email drafts | Build one block email with the club block set, preview it, run the Send Check and send a test to your own address; sending to the club comes next |
| `/account/clubs/[organizationId]/card-payments` | Director, deputy, when turned on | Open button on its tile on Club tools | Connect the church's Square, Stripe or PayPal account, see whether the conference approved it, and disconnect; nothing is charged |
| `/account/clubs/[organizationId]/card-payments/help` | Director, deputy, when turned on | "Open the full help page with pictures" under the setup steps on the Card payments page | Step-by-step card payments setup help, with a marked picture placeholder for each step and a conference contact placeholder |
| `/account/clubs/[organizationId]/card-payments/charges` | Director, deputy, when turned on | "Open charges" on the Card payments page | Make a charge or a dated payment plan (optionally offering automatic charges), copy or email a private pay link, stop automatic charges, and cancel; a charge is marked paid only when Square, Stripe or PayPal confirms it |
| `/account/clubs/[organizationId]/calendar` | Any club role to view; director, deputy to change, when turned on | Open button on its tile on Club tools | Club calendar, reminders and public finder meetings |
| `/account/clubs/[organizationId]/ledger` | Director, deputy, when turned on | Open button on its tile on Club tools | The club's money in and out with a running balance; lines are voided, never deleted |
| `/account/clubs/[organizationId]/ledger/dues` | Director, deputy, when turned on | "Dues" on Club money | The club's dues for a club year, who has paid and who still owes; recording a payment adds a money-in line to the ledger |
| `/account/clubs/[organizationId]/ledger/receipts/[entryId]` | Director, deputy, when turned on | "Receipt" on a money-in line or a dues payment | A printable receipt for one money-in line, with a receipt number made from the line's id |
| `/account/clubs/[organizationId]/ledger/summary` | Director, deputy, when turned on | "Year-end summary" on Club money | A printable year-end summary for the church treasurer: carried in, money in and out by category, ending balance, dues collected and owed |
| `/account/clubs/[organizationId]/master-guide` | Director, deputy, when turned on | Open button on its tile on Club tools | Master Guide candidates and approvals |
| `/account/clubs/[organizationId]/master-guide/[candidateId]` | Director, deputy, when turned on | Open checklist on a candidate | One candidate's requirement checklist |
| `/account/clubs/[organizationId]/awards` | - | Old address; goes to Class tracking | - |
| `/account/clubs/[organizationId]/exports` | - | Old address; goes to Honors | - |
| `/account/clubs/[organizationId]/notes` | - | Old address; goes to Monthly Records | - |
| `/account/clubs/[organizationId]/profile` | - | Old address; goes to Club settings | - |
| `/account/clubs/[organizationId]/reports` | - | Old address; goes to Monthly Records | - |
| `/account/clubs/[organizationId]/reports/[month]` | - | Old address; goes to that month in Monthly Records | - |
| `/account/clubs/[organizationId]/supplies` | - | Old address; goes to Orders | - |
| `/account/clubs/[organizationId]/team` | - | Old address; goes to Club settings | - |

## Club coordination (Area Coordinators)

For Area Coordinators, and staff acting as one, for the clubs in their ministries. Pages marked TLT are for the TLT
director. The club pages under `/account/area/[organizationId]` are view only.

| Route | Who | In the menus | What it is for |
| --- | --- | --- | --- |
| `/account/area-clubs` | Area Coordinators | Old address; goes to Overview | - |
| `/account/area-clubs/overview` | Area Coordinators | Account tabs: Club coordination; coordinator tabs: Overview | Clubs at a glance |
| `/account/area-clubs/clubs` | Area Coordinators | Coordinator tabs: Clubs | Club list and search |
| `/account/area-clubs/reports` | Area Coordinators | Coordinator tabs: Monthly Records | Monthly Record status by club and month |
| `/account/area-clubs/reports/export` | Area Coordinators | "More export options" on Monthly Records and Points | Monthly Record exports |
| `/account/area-clubs/analytics` | Area Coordinators | An Open area numbers link on Overview | Membership by club and age group over club years, honors earned, event attendance totals, follow-ups still outstanding in the coordinator's own area, how quickly they are answered, and the clubs with something outstanding (counts and club or event names only; each chart has a text summary and a table) |
| `/account/area-clubs/reports/to-review` | Area Coordinators | A link with a count on Overview and Monthly Records, shown only while item review is on and a record waits | Submitted Monthly Records still waiting for item review, each opening the record |
| `/account/area-clubs/points` | Area Coordinators | Coordinator tabs: Points | Club points |
| `/account/area-clubs/roster-export` | Area Coordinators | "Export rosters" on Overview, Clubs and club pages | Roster export |
| `/account/area-clubs/events` | Area Coordinators | Coordinator tabs: Club events | Club events, with a button row per event |
| `/account/area-clubs/events/[eventId]` | Area Coordinators | Club events: Club teachers | Club teachers for an event |
| `/account/area-clubs/events/[eventId]/scoring` | Area Coordinators | Club events: Camporee scoring | Camporee scoring |
| `/account/area-clubs/events/[eventId]/inspections` | Area Coordinators | Club events: Inspections | Inspections |
| `/account/area-clubs/events/[eventId]/attendance-points` | Area Coordinators | Club events: Attendance points | Attendance points |
| `/account/area-clubs/events/[eventId]/debrief` | Area Coordinators | Club events: Event debrief | Event debrief |
| `/account/area-clubs/events/[eventId]/budget` | Area Coordinators | Club events: Budget sheet | Event budget sheet |
| `/account/area-clubs/events/[eventId]/staffing` | Area Coordinators | Club events: Event staffing | Event staffing |
| `/account/area-clubs/events/[eventId]/baptism-follow-up` | Area Coordinators | Club events: Baptism follow-up | Baptism follow-up |
| `/account/area-clubs/events/[eventId]/gate` | Area Coordinators | Club events: Gate mode | Gate mode: the optional gate lookup, arrival log and CSV |
| `/account/area-clubs/events/[eventId]/recognitions` | Area Coordinators | Club events: Recognitions | Recognitions: mark pins, patches and stars by name or by scanning a pass |
| `/account/area-clubs/events/[eventId]/report` | Area Coordinators | A button on Club events | Attendee report for an event |
| `/account/area-clubs/kitchen/[eventId]` | Area Coordinators | Club events: Kitchen report | Kitchen counts for an event (`docs/MEALS.md`) |
| `/account/area-clubs/messages` | Area Coordinators (not staff acting as one, who are pointed to the message builder) | Coordinator tabs: Email drafts | The coordinator's own saved block email drafts and a box to start one; nothing is sent |
| `/account/area-clubs/messages/[draftId]` | The Area Coordinator who made the draft | "Open" on a draft in Email drafts | Build one block email, preview it, run the Send Check, send a test to your own address, and send it to ONE club of your area after seeing the exact count and confirming |
| `/account/area-clubs/team-permissions` | Area Coordinators | Coordinator tabs: Team approvals | Team approval rules |
| `/account/area-clubs/applications` | Area Coordinators (and conference club staff) | Coordinator tabs: New clubs | New club applications, view only |
| `/account/waitlists` | Area Coordinators | Coordinator tabs: Waitlists | Clubs waitlisted per location (`docs/LOCATION-WAITLISTS.md`) |
| `/account/area-clubs/master-guide` | Area Coordinators | Coordinator tabs: Master Guide approvals | Master Guide approvals |
| `/account/area-clubs/shared-forms` | Area Coordinators a club gave access to a club-made form | Coordinator tabs: Shared with you (shown only while a grant is live) | Club-made forms shared with the coordinator, no answers |
| `/account/area-clubs/shared-forms/[formId]` | The one Area Coordinator named in a live grant | Open on a row of Shared with you | One shared club-made form's answers, read only, with CSV |
| `/account/area-clubs/tlt` | TLT director | Coordinator tabs: TLT directory | TLT directory |
| `/account/area-clubs/tlt/forms` | TLT director | "TLT forms" on TLT directory | TLT forms inbox |
| `/account/area-clubs/tlt/forms/[submissionId]` | TLT director | "Open" on a TLT form | One TLT form |
| `/account/area-clubs/tlt/lists` | TLT director | "Position types and tags" on TLT directory | Position types and help-area tags |
| `/account/area-clubs/tlt/move-up` | TLT director | "Year move-up" on TLT directory | Club-year move-up |
| `/account/area-clubs/tlt/staffing` | TLT director | "TLT staffing" on TLT directory | TLT staffing by event |
| `/account/area-clubs/tlt/staffing/[eventId]` | TLT director | "Assign TLTs" on TLT staffing | Assign TLTs to an event |
| `/account/area/health` | Area Coordinators | "Event health information" card on Overview | Event health sheets, view only |
| `/account/area-clubs/health/[eventId]/[organizationId]/[memberId]` | Area Coordinators | An attendee on an event health sheet | One attendee's Health Record, view only |
| `/account/area/[organizationId]` | Area Coordinators | A club name on Clubs, Monthly Records, Points or Overview; viewed club tabs: Home | A club's home, view only |
| `/account/area/[organizationId]/honors` | Area Coordinators | Viewed club tabs: Honors | The club's honors |
| `/account/area/[organizationId]/charts` | Area Coordinators, when the club has turned on Roster charts | "Roster charts" on the club's view-only home | The club's roster charts, view only: counts and age groups, no names or birthdays |
| `/account/area/[organizationId]/forms` | Area Coordinators | Viewed club tabs: Club forms | The club's forms |
| `/account/area/[organizationId]/forms/[submissionId]` | Area Coordinators | "View" on Club forms | One club form |
| `/account/area/[organizationId]/reports/[month]` | Area Coordinators | A cell on Monthly Records | One club's Monthly Record |
| `/account/area/[organizationId]/awards` | Area Coordinators | Viewed club tabs: Earned awards | The club's earned awards |
| `/account/area/[organizationId]/orders` | No one (not found) | None; club orders are not an Area Coordinator's (#918) | - |
| `/account/area/[organizationId]/supplies` | No one (not found) | None; club supplies are not an Area Coordinator's (#918) | - |

## Staff workspace

Staff pages, including `/archived-events`, `/select-event` (where staff pick an event after sign-in) and
`/check-in-station` (the check-in station screen), are listed with their rail area, tab, view and phone menu in the
[staff workspace route matrix](STAFF-WORKSPACE-ROUTES.md). It is generated from the menu registries, so it changes when
the menus do; rerun `npx tsx docs/generate-staff-workspace-map.ts` after adding or moving a staff page.
