import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FormPage } from "@/components/page-templates/form-page";
import { getCurrentSession } from "@/modules/access/current-session";
import { canCreateEvents } from "@/modules/events/authorization";
import { formatDateRange } from "@/modules/calendar/domain";
import { getCalendarEntryPrefill } from "@/modules/calendar/event-links";
import { listEventTemplates } from "@/modules/event-templates/repository";
import { StartFromTemplate } from "@/components/start-from-template";
import { EventStartChoices } from "@/components/event-start-choices";
import { templateFeatureDefaults } from "@/modules/event-templates/feature-defaults";

export const metadata: Metadata = { title: "Start from template" };

export default async function StartFromTemplatePage({ searchParams }: { searchParams: Promise<{ fromCalendarEntry?: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await canCreateEvents(user))) redirect("/no-access?from=event-setup");

  // Every template that is not archived (#617). Starters are added as drafts, so filtering to
  // published ones alone left the list blank; the picker disables the ones `applyEventTemplate`
  // would refuse (no valid published version) and says how to publish them.
  const templates = (await listEventTemplates()).filter((template) => template.status !== "ARCHIVED");

  // What each template starts the event with, for the features step (#965).
  const featureDefaults = Object.fromEntries(templates.map((template) => [template.id, templateFeatureDefaults(template)]));

  // Opened from a calendar item's Add registration (#445): the form starts with the item's title and dates.
  const { fromCalendarEntry } = await searchParams;
  const prefill = fromCalendarEntry ? await getCalendarEntryPrefill(fromCalendarEntry) : null;
  const carry = fromCalendarEntry && prefill?.ok ? `?fromCalendarEntry=${encodeURIComponent(fromCalendarEntry)}` : "";

  return (
    <FormPage
      header={{ title: "Start from template", description: "Pick a template and the new event starts with its forms and settings." }}
      notices={(
        <>
          {prefill?.ok === false && (
            <p className="inline-notice error" role="alert">
              {prefill.reason} <Link href="/admin/calendar">Back to the calendar</Link>
            </p>
          )}
          {prefill?.ok && (
            <p className="inline-notice" role="status" data-testid="event-setup-from-calendar">
              Setting up a registration event from the calendar item <strong>{prefill.entry.title}</strong> ({formatDateRange(prefill.entry.startsOn, prefill.entry.endsOn)}).
              The event is linked to it, so the calendar shows the pair once.
            </p>
          )}
          <EventStartChoices current="template" carry={carry} />
        </>
      )}
    >
      <StartFromTemplate
        templates={templates}
        featureDefaults={featureDefaults}
        calendarPrefill={prefill?.ok ? { entryId: prefill.entry.id, title: prefill.entry.title, startsOn: prefill.entry.startsOn, endsOn: prefill.entry.endsOn } : undefined}
        canManageTemplates={user.globalRole === "SYSTEM_ADMIN"}
      />
    </FormPage>
  );
}
