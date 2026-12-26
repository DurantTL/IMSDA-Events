import type { Metadata } from "next";
import { AccessRestricted } from "@/components/access-restricted";
import { LocationFilter } from "@/components/location-filter";
import { PeopleWorkspace } from "@/components/people-workspace";
import { resolveLocationFilter } from "@/modules/event-locations/filter";
import { resolveEventContext } from "@/modules/events/selection";
import { listRegistrations } from "@/modules/registrations/repository";
import { OperationsSearchBar } from "@/components/operations-search-bar";
import { SavedViewsPanel } from "@/components/saved-views-panel";
import { hasSavableContent } from "@/modules/registrations/saved-views-domain";
import { canShareSavedViews, listSavedViews } from "@/modules/registrations/saved-views-repository";
import {
  activeFilterKeys,
  conflictIssue,
  describeSearchOrder,
  parseOperationsSearchParams,
  pickSearchParams,
  serializeOperationsSearchQuery,
} from "@/modules/registrations/operations-search-domain";
import { describeOperationsSearch, searchOperationsRegistrations } from "@/modules/registrations/operations-search-repository";
import {
  CHOICE_FILTER_QUESTION_PARAM,
  CHOICE_FILTER_VALUE_PARAM,
  choiceAnswerCounts,
  filterRegistrationsByChoice,
  listChoiceQuestions,
  matchesForChoice,
  resolveChoiceFilter,
} from "@/modules/registrations/choice-answer-filter";
import { ChoiceAnswerFilter, type ChoiceFilterView } from "@/components/choice-answer-filter";
import { listEventAnnouncementOptOuts } from "@/modules/communications/email-preferences-repository";
import { listEventSuppressionMarks } from "@/modules/communications/email-suppression";
import { backgroundFlaggedAttendeeIds } from "@/modules/background-checks/repository";
import { getResponsibleAdultsByAttendee } from "@/modules/guardian-authority/repository";
import { countPendingTeams, getPendingListContext } from "@/modules/general-link-registrations/repository";
import { staffPageTitles } from "@/components/staff-navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StaffContextualHelp } from "@/components/contextual-help-slot";
import { PageHeader } from "@/components/page-header";
import { ExportLink } from "@/components/export-link";
import listStyles from "@/components/people-list.module.css";
import { ClipboardCheck, CopyCheck, Download, ExternalLink, FileUp, ListChecks, Phone, Tags, UserPen, UserX } from "lucide-react";

export const metadata: Metadata = { title: staffPageTitles.registrations };

export default async function PeoplePage({ searchParams }: { searchParams: Promise<{ event?: string; filter?: string; registration?: string; location?: string; answerQuestion?: string; answerValue?: string; [key: string]: string | string[] | undefined }> }) {
  const rawParams = await searchParams;
  const { event: requested, filter, registration, location: requestedLocation, [CHOICE_FILTER_QUESTION_PARAM]: answerQuestion, [CHOICE_FILTER_VALUE_PARAM]: answerValue } = rawParams as { event?: string; filter?: string; registration?: string; location?: string; answerQuestion?: string; answerValue?: string };
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("VIEW_SENSITIVE_DATA")) {
    return (
      <>
        <PageHeader title={staffPageTitles.registrations} />
        <AccessRestricted title="People records are restricted" detail="Your event role does not include access to attendee names, contact details, or registration records." whoToAsk="your event administrator" />
      </>
    );
  }
  // Each location on its own, or all combined (#413).
  const { locations, locationId } = await resolveLocationFilter(event.id, requestedLocation);
  // Structured search (#180) runs on the server when the URL carries a filter beyond the location, a sort, or a page.
  // A plain visit keeps the list as it was: everything loaded, found with the box below.
  const picked = pickSearchParams(rawParams);
  const parsedSearch = parseOperationsSearchParams(picked);
  // The location is the page's own, already checked against the event's sites: a stale or unknown one means all
  // locations here, exactly as it does on the plain list, rather than a search that finds nothing.
  const searchQuery = { ...parsedSearch.query, location: locationId ? [locationId] : [] };
  const searchParseIssues = parsedSearch.issues.filter((issue) => issue.filter !== "location");
  const searchViewer = { eventId: event.id, permissions };
  const { catalog: searchCatalog, filters: searchFilters } = await describeOperationsSearch(searchViewer);
  // Saved views (#1511): the current filters in canonical form (no page), and the views this person can open, each
  // checked against the catalog already loaded above.
  const currentViewQuery = serializeOperationsSearchQuery({ ...searchQuery, page: 1 });
  const { views: savedViews, archived: archivedViews } = user ? await listSavedViews({ eventId: event.id, userId: user.id, permissions }, searchCatalog) : { views: [], archived: [] };
  const serverSearch = activeFilterKeys(searchQuery).some((key) => key !== "location") || picked.has("sort") || picked.has("page") || searchParseIssues.length > 0;
  // The retired single-answer parameters cannot ride along with a server search: say so instead of ignoring them.
  const retiredAnswerParams = serverSearch && Boolean(answerQuestion || answerValue) ? [conflictIssue(CHOICE_FILTER_QUESTION_PARAM)] : [];
  const searchResult = serverSearch ? await searchOperationsRegistrations(searchViewer, searchQuery, searchCatalog, [...searchParseIssues, ...retiredAnswerParams]) : null;
  // A registration opened by link (?registration=) is shown even when it is not on this page of results.
  const offPageRegistrationId = searchResult && registration && !searchResult.registrationIds.includes(registration) ? [registration] : [];
  // Teams from the general registration link that wait for a club (#931): said at the top, for someone who can resolve them.
  const pendingTeamCount = permissions.includes("MANAGE_REGISTRATION") ? await countPendingTeams(event.id) : 0;
  const pendingUsesTeams = pendingTeamCount > 0 ? (await getPendingListContext(event.id)).teams : true;
  const canEdit = permissions.includes("MANAGE_REGISTRATION");
  // The cross-event duplicate-people queue is for system administrators only, the same rule its page applies.
  const canReviewPeopleMatches = user?.globalRole === "SYSTEM_ADMIN";
  const [loaded, flagged, responsibleByAttendee, optOutRows, suppressionMarks] = await Promise.all([
    searchResult
      ? ([...searchResult.registrationIds, ...offPageRegistrationId].length > 0 ? listRegistrations(event.id, { registrationIds: [...searchResult.registrationIds, ...offPageRegistrationId] }) : Promise.resolve([]))
      : listRegistrations(event.id, { locationId }),
    backgroundFlaggedAttendeeIds(event.id), getResponsibleAdultsByAttendee(event.id), listEventAnnouncementOptOuts(event.id), listEventSuppressionMarks(event.id),
  ]);
  // The service's canonical order, not the loader's.
  const allRegistrations = searchResult
    ? searchResult.registrationIds.flatMap((id) => loaded.filter((candidate) => candidate.id === id))
    : loaded;
  // Only opens the detail: it is not a row of the list, its count, or Select all.
  const openOnlyRegistration = offPageRegistrationId.length > 0 ? loaded.find((candidate) => candidate.id === registration) ?? null : null;
  // Who opted out of announcements (#838), marked on the registration: the kind only, never a reason.
  const announcementOptOuts = Object.fromEntries(optOutRows.map((row) => [row.registrationId, row.scope]));
  // Who is responsible for each minor (#131): names only, shown beside the minor.
  const responsibleAdults = Object.fromEntries([...responsibleByAttendee].map(([attendeeId, minor]) => [attendeeId, {
    adultName: minor.responsibleAdult?.name ?? null,
    noneOfUs: minor.noneOfUs,
    ageUnknown: minor.status === "UNKNOWN",
  }]));
  // Filter by a choice answer (#739), on the server: only choice questions flagged "Show as a filter" (#743)
  // resolve here, whatever the URL says. This page already requires VIEW_SENSITIVE_DATA, so sensitive ones are offered.
  const viewer = { canViewSensitive: permissions.includes("VIEW_SENSITIVE_DATA") };
  const choice = searchResult ? null : resolveChoiceFilter(allRegistrations, { question: answerQuestion, value: answerValue }, viewer);
  const registrations = choice ? filterRegistrationsByChoice(allRegistrations, choice) : allRegistrations;
  const choiceView: ChoiceFilterView = {
    questions: listChoiceQuestions(allRegistrations, viewer).map((question) => ({ id: question.id, label: question.label })),
    selected: choice ? {
      id: choice.question.id,
      label: choice.question.label,
      scope: choice.question.scope,
      value: choice.value,
      ...choiceAnswerCounts(allRegistrations, choice.question),
      matches: choice.value ? matchesForChoice(allRegistrations, choice.question, choice.value) : [],
    } : null,
  };
  // Links that change the location keep the whole search, including repeated parameters such as several answers.
  const searchParamsForLinks = new URLSearchParams(serializeOperationsSearchQuery(searchQuery));
  searchParamsForLinks.set("event", event.id);
  if (filter) searchParamsForLinks.set("filter", filter);
  // The bulk actions page starts from exactly the filters on this page (#182), in canonical form with no page number.
  const bulkActionsParams = new URLSearchParams(currentViewQuery);
  bulkActionsParams.set("event", event.id);
  // The quick filter and the form answer filter are not search filters, so the bulk page cannot apply them; it says so.
  const notCarried = [filter && filter !== "ALL" ? "quick filter" : null, answerQuestion || answerValue ? "form answer filter" : null].filter(Boolean);
  if (notCarried.length > 0) bulkActionsParams.set("notCarried", notCarried.join(","));
  const bulkActionsHref = `/people/bulk-actions?${bulkActionsParams.toString()}`;
  return <>
      <AdminPageHeader path="/people" eventId={event.id} />
    <section className="page-stack">
    <PageHeader
      title={staffPageTitles.registrations}
      description={<>A registration is one sign-up with everyone it covers. For one row per person, open the <a className={listStyles.descLink} href={`/people/attendees?event=${encodeURIComponent(event.id)}`}>Attendees</a>.</>}
      primary={canEdit ? <a className="primary-button" href={`/events/${event.slug}`} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" size={17} /> Start registration</a> : undefined}
      extra={<div className={listStyles.helpSlot}><StaffContextualHelp guideId="find-a-registration" event={requested} /></div>}
      actions={<>
        {/* Attendee list and Imports left the sidebar (#964); this page reaches them. The list needs the same permission as this page. */}
        <li><a href={`/people/attendees?event=${encodeURIComponent(event.id)}`}><ListChecks aria-hidden="true" size={16} /> Attendees</a></li>
        {permissions.includes("MANAGE_IMPORTS") && <li><a href={`/imports?event=${encodeURIComponent(event.id)}`}><FileUp aria-hidden="true" size={16} /> Imports</a></li>}
        {/* Registrations staff start for someone by phone, on paper or at the door (#1510): a draft the registrant finishes. */}
        {canEdit && event.audience !== "CLUB" && <li><a href={`/people/staff-drafts?event=${encodeURIComponent(event.id)}`}><Phone aria-hidden="true" size={16} /> Phone and paper registrations</a></li>}
        {/* Find duplicates, Directory review, Teams waiting for a club, Staff invitations and Responsible adults are cards on one page now (#1574). */}
        <li><a href={`/people/review-queues?event=${encodeURIComponent(event.id)}`}><ClipboardCheck aria-hidden="true" size={16} /> Review queues</a></li>
        {/* The cross-event identity queue lives beside the event's own review queues, not in the sidebar; the page checks the role again. */}
        {canReviewPeopleMatches && <li><a href="/people/matches"><CopyCheck aria-hidden="true" size={16} /> Possible duplicate people (all events)</a></li>}
        {canReviewPeopleMatches && <li><a href="/people/profile-updates"><UserPen aria-hidden="true" size={16} /> Profile updates (all attendees)</a></li>}
        {canReviewPeopleMatches && <li><a href="/people/anonymize"><UserX aria-hidden="true" size={16} /> Anonymize a person</a></li>}
        {/* Reviewed bulk actions on the registrations this filter shows (#182): the page carries the current search. */}
        <li><a href={bulkActionsHref}><Tags aria-hidden="true" size={16} /> Bulk actions</a></li>
        <li><ExportLink href={`/api/events/${event.id}/exports/registrations${locationId ? `?location=${encodeURIComponent(locationId)}` : ""}`}><Download aria-hidden="true" size={16} /> Download CSV</ExportLink></li>
        <li><ExportLink href={`/api/events/${event.id}/exports/order-quantities${locationId ? `?location=${encodeURIComponent(locationId)}` : ""}`}><Download aria-hidden="true" size={16} /> Order quantities</ExportLink></li>
      </>}
    />
    <PeopleWorkspace filtersAfterSearch={<>
    <OperationsSearchBar
      basePath="/people"
      carry={{ filter }}
      eventId={event.id}
      filters={searchFilters}
      query={searchQuery}
      summary={searchResult ? { total: searchResult.total, page: searchResult.page, pageCount: searchResult.pageCount, issues: searchResult.issues } : null}
    />
    {user ? <SavedViewsPanel eventId={event.id} views={savedViews} archivedViews={archivedViews} currentQuery={currentViewQuery} canSave={hasSavableContent({ ...searchQuery, page: 1 }) && searchParseIssues.length === 0 && retiredAnswerParams.length === 0} canShare={canShareSavedViews(permissions)} /> : null}
    <LocationFilter basePath="/people" locations={locations} params={searchResult ? searchParamsForLinks : { event: event.id, filter, [CHOICE_FILTER_QUESTION_PARAM]: choice?.question.id, [CHOICE_FILTER_VALUE_PARAM]: choice?.value ?? undefined }} selectedId={locationId} />
    <ChoiceAnswerFilter eventId={event.id} view={choiceView} carry={{ filter, location: locationId ?? undefined }} canEmail={permissions.includes("MANAGE_COMMUNICATIONS")} canExport={permissions.includes("VIEW_REPORTS") && permissions.includes("VIEW_SENSITIVE_DATA")} />
    </>} key={`${event.id}:${choice?.question.id ?? ""}:${choice?.value ?? ""}:${searchResult ? `search:${serializeOperationsSearchQuery({ ...searchQuery, location: [] })}` : ""}`} eventId={event.id} eventSlug={event.slug} eventTimezone={event.timezone} waitlistEnabled={event.waitlistEnabled} initialRegistrations={registrations} canEdit={permissions.includes("MANAGE_REGISTRATION")} canEmail={permissions.includes("MANAGE_COMMUNICATIONS")} bulkActionsHref={bulkActionsHref} canBulk={permissions.includes("VIEW_SENSITIVE_DATA") && (permissions.includes("MANAGE_REGISTRATION") || permissions.includes("MANAGE_COMMUNICATIONS") || permissions.includes("VIEW_REPORTS"))} initialFilter={filter} initialRegistrationId={registration} backgroundFlaggedAttendeeIds={[...flagged]} announcementOptOuts={announcementOptOuts} emailSuppressions={suppressionMarks} responsibleAdults={responsibleAdults} matchingPersonFilter={Boolean(choice?.value)} locationId={locationId} pageScoped={Boolean(searchResult)} serverFiltered={Boolean(searchResult) || Boolean(locationId) || Boolean(choice?.value)} serverQuery={searchQuery.text} openOnlyRegistration={openOnlyRegistration} resultOrderText={searchResult ? describeSearchOrder(searchResult) : undefined} pendingTeamCount={pendingTeamCount} pendingUsesTeams={pendingUsesTeams} />
    </section>
  </>;
}
