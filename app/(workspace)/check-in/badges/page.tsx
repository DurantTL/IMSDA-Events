import { ExportLink } from "@/components/export-link";
import type { CSSProperties } from "react";
import { EventSetupHelp } from "@/components/event-setup-help";
import type { Metadata } from "next";
import Link from "next/link";
import { ContactRound, Shirt, Tags } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { ATTENDEE_GROUPS_MODULE_KEY, labelsForGroups } from "@/modules/attendee-groups/domain";
import { AttendeeGroupError, loadLabelScope } from "@/modules/attendee-groups/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { BadgeBackgroundPicker } from "@/components/badge-background-picker";
import { PrintReportButton } from "@/components/print-report-button";
import {
  badgePositionOptions,
  eligiblePositionField,
} from "@/modules/checkin/badge-csv";
import {
  getEventBadgeBackground,
  listBadgeBackgroundOptions,
} from "@/modules/checkin/badge-background-repository";
import {
  badgePrintPageRule,
  badgeTemplates,
  buildBadgeLabels,
  badgeTextSizes,
  normalizeBadgeOrientation,
  normalizeBadgeShowAttendeeType,
  normalizeBadgeShowTitle,
  normalizeBadgeTextSize,
  normalizeBadgeStartingPosition,
  normalizeBadgeTemplate,
  paginateBadgeLabels,
  wristbandTemplateId,
} from "@/modules/checkin/badge-labels";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { resolveEventContext } from "@/modules/events/selection";
import { listRegistrations } from "@/modules/registrations/repository";
import { attendeesWhoCheckIn } from "@/modules/checkin/arrival-view";
import { eventCollectsShirtSizes } from "@/modules/merchandise/legacy-shirt-size-compat";
import { EmptyState } from "@/components/empty-state";
import { eventStartDate } from "@/modules/guardian-authority/domain";
import { buildWristbandLabels } from "@/modules/checkin/wristband-labels";
import { minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { renderWristbandQrDataUri } from "@/modules/checkin/wristband-qr";
import { WristbandSheets } from "./wristband-sheet";

export const metadata: Metadata = {
  title: "Printable name badges",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

const sizeLabels = {
  80: "Extra small",
  90: "Small",
  100: "Normal",
  115: "Large",
  130: "Extra large",
} as const;

/** Who is under the wristband age on the event date, worked out on the server from the form answers. */
function wristbandAgeStatus(answers: Record<string, unknown>, eventDate: string, underAge: number) {
  return minorStatusAt(personAgeFromAnswers(answers), eventDate, underAge).status;
}

export default async function PrintableNameBadgesPage({
  searchParams,
}: {
  searchParams: Promise<{
    event?: string;
    template?: string;
    start?: string;
    orientation?: string;
    title?: string | string[];
    type?: string | string[];
    positionField?: string;
    size?: string;
    /** Labels for one attendee group, or for every group of a type (#89). */
    group?: string | string[];
    groupType?: string | string[];
    showGroup?: string;
  }>;
}) {
  const query = await searchParams;
  const { event, permissions, user } = await resolveEventContext(query.event);
  if (!permissions.includes("MANAGE_CHECK_IN")) {
    return (
      <AccessRestricted
        title="Name badge printing is restricted"
        detail="Only event administrators and check-in staff can print attendee name badges."
        whoToAsk="your event administrator"
      />
    );
  }

  // Asking for a group at all narrows the page. Anything but one non-empty id is no group, never the whole event.
  const scoped = query.group !== undefined || query.groupType !== undefined;
  const scope = typeof query.group === "string" && query.group && query.groupType === undefined ? { groupId: query.group }
    : typeof query.groupType === "string" && query.groupType && query.group === undefined ? { groupTypeId: query.groupType }
    : null;
  let groupScope: Awaited<ReturnType<typeof loadLabelScope>> | null = null;
  if (scoped) {
    // Group labels also need what viewing attendee groups needs, and the module on. No AttendeeGroupsGate here: it
    // draws a page header, and this page has the shell's.
    if (!permissions.includes("MANAGE_REGISTRATION")) {
      return <AccessRestricted title="Attendee groups are restricted" detail="Printing name labels for a group also needs registration-management access." whoToAsk="your event administrator" />;
    }
    if (!(await isModuleEnabled(event.id, ATTENDEE_GROUPS_MODULE_KEY))) {
      return (
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">Attendee groups are off for this event. Anything already recorded is kept.</p>
            {user.globalRole === "SYSTEM_ADMIN"
              ? <Link className="secondary-button" href={`/more?event=${encodeURIComponent(event.id)}`}>Set up: turn on Attendee groups</Link>
              : <p>Ask a system administrator to turn it on.</p>}
          </div>
        </section>
      );
    }
    groupScope = scope && await loadLabelScope(event.id, scope).catch((error: unknown) => {
      if (error instanceof AttendeeGroupError && error.code === "NOT_FOUND") return null;
      throw error;
    });
    if (!groupScope) {
      return (
        <section className="page-stack">
          <EmptyState action={{ label: "Back to Attendee groups", href: `/more/attendee-groups?event=${encodeURIComponent(event.id)}` }} actionClass="secondary-button" canCreate title="That group no longer exists">It may have been deleted, or belong to another event.</EmptyState>
        </section>
      );
    }
  }
  const showGroup = Boolean(groupScope) && query.showGroup === "1";

  // Wristbands are for children's meals, not group labels.
  const requestedTemplate = normalizeBadgeTemplate(query.template);
  const templateId = groupScope && requestedTemplate === wristbandTemplateId ? "avery-5395" : requestedTemplate;
  const template = badgeTemplates[templateId];
  const startingPosition = normalizeBadgeStartingPosition(
    query.start,
    template.perSheet,
  );
  const orientation = normalizeBadgeOrientation(query.orientation);
  const showTitle = normalizeBadgeShowTitle(query.title);
  const showAttendeeType = normalizeBadgeShowAttendeeType(query.type);
  const textSize = normalizeBadgeTextSize(query.size);
  // A coach counted with another team of the club gets one badge, with that team (#2080).
  const registrations = attendeesWhoCheckIn(await listRegistrations(event.id, {
    statuses: activeRegistrationStatuses,
  }));
  const allLabels = buildBadgeLabels(registrations);
  const labels = groupScope
    ? labelsForGroups(allLabels, groupScope.groupByAttendee)
    : allLabels.map((label) => ({ ...label, attendeeGroupName: "" }));
  const positionOptions = badgePositionOptions(registrations);
  const positionField = eligiblePositionField(registrations, query.positionField);
  const canConfigure = permissions.includes("CONFIGURE_EVENT");
  const [background, backgroundOptions] = await Promise.all([
    getEventBadgeBackground(event.id),
    canConfigure ? listBadgeBackgroundOptions(event.id) : Promise.resolve([]),
  ]);
  const csvParams = new URLSearchParams();
  if (positionField) csvParams.set("positionField", positionField);
  if (!showAttendeeType) csvParams.set("type", "0");
  const csvHref = `/api/events/${encodeURIComponent(event.id)}/exports/badge-labels-csv${csvParams.size > 0 ? `?${csvParams}` : ""}`;
  const isWristband = templateId === wristbandTemplateId;
  // Wristbands (#683): everyone under 12 on the event's first day. The age is worked out here; no birth date reaches the page.
  const wristbands = isWristband
    ? buildWristbandLabels(registrations, eventStartDate(event.startsAt, event.timezone), wristbandAgeStatus)
    : null;
  const wristbandSheets = wristbands
    ? paginateBadgeLabels(wristbands.labels, templateId, startingPosition)
    : [];
  const wristbandQrSources: Record<string, string> = {};
  if (wristbands) {
    for (const payload of new Set(wristbands.labels.map((label) => label.qrPayload))) {
      wristbandQrSources[payload] = await renderWristbandQrDataUri(payload);
    }
  }
  const sheets = isWristband
    ? []
    : paginateBadgeLabels(labels, templateId, startingPosition);
  const sheetCount = isWristband ? wristbandSheets.length : sheets.length;
  const printableCount = wristbands ? wristbands.labels.length : labels.length;
  const showPrintButton = printableCount > 0;
  const collectsShirtSizes = eventCollectsShirtSizes(event);
  const missingShirtSizes = collectsShirtSizes
    ? labels.filter((label) => !label.shirtSize).length
    : 0;

  return (
    <section className="page-stack badge-print-page">
      <style>{badgePrintPageRule}</style>
      <div className="page-intro badge-print-intro">
        <div>
          <p className="eyebrow">Check-in</p>
          <h2>{isWristband ? "Printable wristband labels" : "Printable attendee name badges"}</h2>
          {isWristband ? (
            <p>
              Wristband labels for {event.name} go on Avery Presta 94203, one
              for each registered attendee under 12 on the event&rsquo;s first
              day. Each QR code is the registration&rsquo;s confirmation code,
              which is the café scanner&rsquo;s registration ID. The scanner currently
              only takes meals tied to a day, so meals bought on the registration
              form do not import into it yet. Use “start at label” when part of the first sheet was
              already used.
            </p>
          ) : groupScope ? (
            <p>
              Print name badges for {scope && "groupId" in scope ? "one attendee group" : "every group of one type"} at {event.name} on
              the matching Avery product. Use “start at label” when part of the first sheet was already used.
            </p>
          ) : (
            <p>
              Print the active roster for {event.name} on the matching Avery
              product. Use “start at label” when part of the first sheet was
              already used, and upload artwork to print behind every name.
            </p>
          )}
        </div>
        <div className="intro-actions badge-print-actions">
          <Link
            className="secondary-button"
            href={`/check-in?event=${encodeURIComponent(event.id)}`}
          >
            Back to check-in
          </Link>
          {groupScope && (
            <Link className="secondary-button" href={`/more/attendee-groups?event=${encodeURIComponent(event.id)}`}>
              Back to attendee groups
            </Link>
          )}
          {!groupScope && !isWristband && labels.length > 0 && (
            <ExportLink
              className="secondary-button"
              href={csvHref}
            >
              Download CSV for Avery Design &amp; Print
            </ExportLink>
          )}
          {showPrintButton && (
            <PrintReportButton label={isWristband ? "Print wristband labels" : "Print name badges"} />
          )}
        </div>
        <p className="badge-print-tip">
          For exact label alignment print from Chrome or Edge: Paper size
          Letter, Margins None, Scale: Custom 100 (not Default), no headers or
          footers.
        </p>
      </div>

      {groupScope && (
        <div className="inline-notice badge-print-intro">
          Only the people in <strong translate="no">{groupScope.name}</strong> are printed, sorted by group and then by last name.
        </div>
      )}

      {wristbands && wristbands.unknownAgeCount > 0 && (
        <div className="inline-notice" role="status">
          {wristbands.unknownAgeCount} {wristbands.unknownAgeCount === 1 ? "attendee has" : "attendees have"} no
          usable birth date or age on the registration, so no wristband is made. Check-in staff
          should look them up in the{" "}
          <Link href={`/people/attendees?event=${encodeURIComponent(event.id)}`}>attendee list</Link>
          {" "}and make a wristband by hand if the person is under 12.
        </div>
      )}

      <form className="panel badge-print-controls" method="get">
        <input name="event" type="hidden" value={event.id} />
        {scope && "groupId" in scope && <input name="group" type="hidden" value={scope.groupId} />}
        {scope && "groupTypeId" in scope && <input name="groupType" type="hidden" value={scope.groupTypeId} />}
        <label>
          <span>Avery product</span>
          <select defaultValue={templateId} name="template">
            {Object.values(badgeTemplates).filter((option) => !groupScope || option.id !== wristbandTemplateId).map((option) => (
              <option key={option.id} value={option.id}>
                {option.product} — {option.label}, {option.perSheet}/sheet
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Start at label</span>
          <select defaultValue={String(startingPosition)} name="start">
            {Array.from({ length: template.perSheet }, (_, index) => index + 1)
              .map((position) => (
                <option key={position} value={position}>
                  {position}{position === 1 ? " — new sheet" : ""}
                </option>
              ))}
          </select>
        </label>
        {!isWristband && (
          <>
        <label>
          <span>Badge orientation</span>
          <select defaultValue={orientation} name="orientation">
            <option value="portrait">Vertical — for ID sleeves</option>
            <option value="landscape">Horizontal — as printed today</option>
          </select>
        </label>
        <label>
          <span>Text size</span>
          <select defaultValue={String(textSize)} name="size">
            {badgeTextSizes.map((size) => (
              <option key={size} value={size}>
                {sizeLabels[size]} {size}%
              </option>
            ))}
          </select>
        </label>
        {!groupScope && (
          <label>
            <span>Position column (CSV)</span>
            <select defaultValue={positionField ?? ""} name="positionField">
              <option value="">None (leave blank)</option>
              {positionOptions.map((option) => (
                <option key={option.key} value={option.key}>{option.label}</option>
              ))}
            </select>
            <small className="quiet-copy">
              Questions asked once per registration apply to everyone on it.
            </small>
          </label>
        )}
        <label className="badge-print-checkbox">
          <input name="title" type="hidden" value="0" />
          <input defaultChecked={showTitle} name="title" type="checkbox" value="1" />
          <span>Show event title</span>
        </label>
        <label className="badge-print-checkbox">
          <input name="type" type="hidden" value="0" />
          <input defaultChecked={showAttendeeType} name="type" type="checkbox" value="1" />
          <span>Show attendee type</span>
        </label>
        {groupScope && (
          <label className="badge-print-checkbox">
            <input defaultChecked={showGroup} name="showGroup" type="checkbox" value="1" />
            <span>Show group name (others can read it; it replaces the registration&rsquo;s group line)</span>
          </label>
        )}
          </>
        )}
        <button className="primary-button" type="submit">
          Apply layout
        </button>
      </form>

      {canConfigure && !isWristband && (
        <BadgeBackgroundPicker
          eventId={event.id}
          initialBackground={background
            ? { id: background.id, displayName: background.displayName, url: background.url }
            : null}
          initialOptions={backgroundOptions}
        />
      )}

      <div className="badge-print-summary">
        <span><ContactRound aria-hidden="true" size={18} /><strong>{printableCount}</strong> {isWristband ? "wristbands (under 12)" : "badges"}</span>
        <span><Tags aria-hidden="true" size={18} /><strong>{sheetCount}</strong> sheets</span>
        {collectsShirtSizes && !isWristband && (
          <span className={missingShirtSizes > 0 ? "is-warning" : ""}>
            <Shirt aria-hidden="true" size={18} />
            <strong>{missingShirtSizes}</strong> missing shirt sizes
          </span>
        )}
        <small>
          {template.product} · {template.dimensions} · {template.perSheet} per sheet
        </small>
      </div>

      {printableCount === 0 ? (
        <>
          {groupScope ? (
            <EmptyState action={{ label: "Back to Attendee groups", href: `/more/attendee-groups?event=${encodeURIComponent(event.id)}` }} actionClass="secondary-button" canCreate className="empty-state panel" headingLevel={3} title="No labels to print yet">{scope && "groupId" in scope ? "Nobody is in this group yet." : "Nobody is in these groups yet."} Add people on Attendee groups.</EmptyState>
          ) : (
          <EmptyState className="empty-state panel" headingLevel={3} hint={isWristband ? "Wristbands appear here for registered attendees under 12 on the event's first day." : "Badges appear here automatically once someone registers."} icon={<ContactRound aria-hidden="true" size={26} />} title={isWristband ? "No wristbands to print yet" : "No badges to print yet"}>{isWristband ? "No registered attendee is under 12 on the event's first day." : "Each registered attendee gets a badge. None have registered for this event yet."}</EmptyState>
          )}
          <EventSetupHelp eventId={event.id} context="badges" id="badges-none" />
        </>
      ) : isWristband ? (
        <WristbandSheets
          qrSources={wristbandQrSources}
          sheets={wristbandSheets}
        />
      ) : (
        <div className="badge-sheet-stack">
          {sheets.map((sheet, sheetIndex) => (
            <section
              aria-label={`Badge sheet ${sheetIndex + 1}`}
              className={`badge-sheet badge-sheet-${templateId} badge-sheet-orientation-${orientation}${showTitle ? "" : " is-title-hidden"}`}
              key={`sheet-${sheetIndex + 1}`}
              style={{
                "--slot-w": `${template.slotWidthIn}in`,
                "--slot-h": `${template.slotHeightIn}in`,
                "--badge-font-scale": textSize / 100,
              } as CSSProperties}
            >
              {sheet.map((label, slotIndex) => (
                label ? (
                  <article
                    className={background ? "badge-label-card has-background" : "badge-label-card"}
                    key={label.attendeeId}
                  >
                    {background && (
                      // The background is served from a permission-checked
                      // route rather than a public URL, so it must bypass the
                      // optimizing image cache.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        alt=""
                        aria-hidden="true"
                        className="badge-label-background"
                        src={background.url}
                      />
                    )}
                    <div className="badge-label-inner">
                      {showTitle && <header>{event.name}</header>}
                      <div className="badge-label-name">
                        <strong style={{ "--name-chars": Math.max(1, Array.from(label.firstName).length) } as CSSProperties}>{label.firstName}</strong>
                        <strong style={{ "--name-chars": Math.max(1, Array.from(label.lastName).length) } as CSSProperties}>{label.lastName}</strong>
                      </div>
                      <p>{showGroup ? label.attendeeGroupName : label.groupLabel}</p>
                      {(showAttendeeType || collectsShirtSizes) && (
                        <footer>
                          {showAttendeeType && <span>{label.attendeeTypeLabel}</span>}
                          {collectsShirtSizes && (
                            <span>{label.shirtSize ? `Shirt ${label.shirtSize}` : "Shirt size needed"}</span>
                          )}
                        </footer>
                      )}
                    </div>
                  </article>
                ) : (
                  <div
                    aria-hidden="true"
                    className="badge-label-card is-empty"
                    key={`empty-${sheetIndex + 1}-${slotIndex + 1}`}
                  />
                )
              ))}
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
