"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import {
  orderedFromTemplateErrors,
  validateFromTemplateForm,
  type FromTemplateErrors,
  type FromTemplateField,
} from "@/modules/event-templates/from-template-validation";
import type { EventTemplateRecord } from "@/modules/event-templates/repository";
import type { TemplateFeatureDefaults } from "@/modules/event-templates/feature-defaults";
import { CreationFeaturesStep } from "@/components/creation-features-step";
import type { CreationFeatures } from "@/modules/event-features/creation";

type StartFromTemplateProps = {
  canManageTemplates?: boolean;
  templates: EventTemplateRecord[];
  /** What each template starts the event with, for the features step (#965). Null for a template that cannot be applied. */
  featureDefaults?: Record<string, TemplateFeatureDefaults | null>;
  /** Opened from a calendar item (#445): the form starts with its title and dates, and the item is linked on create. */
  calendarPrefill?: { entryId: string; title: string; startsOn: string; endsOn: string };
};

function slugFromName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function StartFromTemplate({ templates, featureDefaults = {}, calendarPrefill, canManageTemplates = true }: StartFromTemplateProps) {
  // Archived templates never appear. A template with no published version is listed
  // but cannot be chosen yet (#617): starters are added as drafts and need publishing.
  const applicable = templates.filter((template) => template.canApply);
  const [templateId, setTemplateId] = useState(applicable[0]?.id ?? "");
  const [name, setName] = useState(calendarPrefill?.title ?? "");
  const [slug, setSlug] = useState(calendarPrefill ? slugFromName(calendarPrefill.title) : "");
  const [slugEdited, setSlugEdited] = useState(false);
  const [startsOn, setStartsOn] = useState(calendarPrefill?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(calendarPrefill?.endsOn ?? "");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [requestKey] = useState(() => crypto.randomUUID());
  // The features step (#965): the template's own settings until staff change one. Changes belong to the template they were
  // made for, so picking another template shows that template's settings again.
  const [featureChoice, setFeatureChoice] = useState<{ templateId: string; features: CreationFeatures } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FromTemplateErrors>({});
  const [attempt, setAttempt] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const fieldRefs = useRef<Partial<Record<FromTemplateField, HTMLElement | null>>>({});
  const summary = orderedFromTemplateErrors(fieldErrors);

  function fieldProps(field: FromTemplateField) {
    return {
      id: `from-template-${field}`,
      ref: (element: HTMLInputElement | HTMLSelectElement | null) => { fieldRefs.current[field] = element; },
      "aria-invalid": fieldErrors[field] ? (true as const) : undefined,
      "aria-describedby": fieldErrors[field] ? `from-template-${field}-error` : undefined,
    };
  }

  function fieldError(field: FromTemplateField) {
    return fieldErrors[field] ? <span id={`from-template-${field}-error`} className="form-error">{fieldErrors[field]}</span> : null;
  }

  function clearFieldError(field: FromTemplateField) {
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const { [field]: _removed, ...rest } = current;
      void _removed;
      return rest;
    });
  }

  const selectedTemplate = useMemo(() => templates.find((template) => template.id === templateId), [templates, templateId]);
  const selectedDefaults = featureDefaults[templateId] ?? null;
  const chosenFeatures = featureChoice?.templateId === templateId ? featureChoice.features : null;
  const shownFeatures = chosenFeatures ?? selectedDefaults?.features ?? null;

  function updateName(value: string) {
    setName(value);
    if (!slugEdited) setSlug(slugFromName(value));
  }

  async function apply() {
    const errors = validateFromTemplateForm({ templateId, name, slug, startsOn, endsOn, startTime, endTime });
    setFieldErrors(errors);
    const invalid = orderedFromTemplateErrors(errors);
    if (invalid.length > 0) {
      setError("");
      // A fresh key remounts the summary so a screen reader announces it again even when the errors are unchanged.
      setAttempt((current) => current + 1);
      setTimeout(() => summaryRef.current?.focus(), 0);
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(`/api/event-templates/${templateId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, slug, startsOn, endsOn, startTime, endTime, requestKey, ...(calendarPrefill ? { calendarEntryId: calendarPrefill.entryId } : {}), ...(chosenFeatures ? { features: chosenFeatures } : {}) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? "The event could not be created from this template.");
      // A full navigation, not a client-side push: the new event is not in the shell's event list until the layout reloads (#981).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/more/event-settings?event=${encodeURIComponent(body.event.id)}`);
    } catch (applyError) {
      setError(applyError instanceof Error ? applyError.message : "The event could not be created from this template.");
      setSubmitting(false);
    }
  }

  if (templates.length === 0) {
    return (
      <p className="inline-notice" role="status">
        {canManageTemplates
          ? <>There are no event templates yet. Open <Link href="/admin/event-templates">Event templates</Link> and choose <strong>Add starter templates</strong>, then publish the one you want.</>
          : "There are no event templates yet. Ask a system administrator to add and publish one."}
      </p>
    );
  }

  return (
    <div className="page-stack event-settings-workspace">
      {error ? <div className="inline-notice error" role="alert">{error}</div> : null}
      {summary.length > 0 ? (
        <div className="inline-notice error" role="alert" id="from-template-error-summary" key={attempt} ref={summaryRef} tabIndex={-1}>
          Fix {summary.length === 1 ? "this field" : `these ${summary.length} fields`} to create the event:
          <ul>
            {summary.map((entry) => (
              <li key={entry.field}>
                <a
                  href={`#from-template-${entry.field}`}
                  onClick={(event) => { event.preventDefault(); fieldRefs.current[entry.field]?.focus(); }}
                >{entry.label}</a>: {entry.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <section className="panel form-stack event-settings-panel">
        <div>
        <label>Template
          <select {...fieldProps("templateId")} value={templateId} onChange={(event) => { setTemplateId(event.target.value); clearFieldError("templateId"); }}>
            {applicable.length === 0 ? <option value="">No published templates yet</option> : null}
            {templates.map((template) => (
              <option key={template.id} value={template.id} disabled={!template.canApply}>
                {template.name} ({template.audience === "CLUB" ? "Club" : "General"}){template.canApply ? "" : template.versions.some((version) => version.status === "PUBLISHED") ? " - published version needs repair" : " - not published yet"}
              </option>
            ))}
          </select>
        </label>
        {fieldError("templateId")}
        </div>
        {applicable.length === 0 ? (
          <p className="inline-notice" role="status">
            {canManageTemplates
              ? <>None of these templates is published yet. Open <Link href="/admin/event-templates">Event templates</Link>, edit the one you want, and publish it. Starter templates are added there with <strong>Add starter templates</strong>.</>
              : "None of these templates is published yet. Ask a system administrator to publish one."}
          </p>
        ) : null}
        {selectedTemplate?.description ? <p>{selectedTemplate.description}</p> : null}
        <p className="field-help">The new event starts with a copy of the published version, so later template edits do not change it. {canManageTemplates ? <>Manage templates in <Link href="/admin/event-templates">Event templates</Link>.</> : "A system administrator manages the templates."}</p>

        <div className="form-grid two-column">
          <div>
          <label>Event name
            <input {...fieldProps("name")} value={name} onChange={(event) => { updateName(event.target.value); clearFieldError("name"); }} />
          </label>
          {fieldError("name")}
          </div>
          <div>
          <label>Web address
            <input {...fieldProps("slug")} value={slug} onChange={(event) => { setSlug(event.target.value); setSlugEdited(true); clearFieldError("slug"); }} />
          </label>
          {fieldError("slug")}
          </div>
          <div>
          <label>Starts on
            <input {...fieldProps("startsOn")} type="date" value={startsOn} onChange={(event) => { setStartsOn(event.target.value); clearFieldError("startsOn"); }} />
          </label>
          {fieldError("startsOn")}
          </div>
          <div>
          <label>Start time
            <input {...fieldProps("startTime")} type="time" value={startTime} onChange={(event) => { setStartTime(event.target.value); clearFieldError("startTime"); clearFieldError("endTime"); }} />
          </label>
          {fieldError("startTime")}
          </div>
          <div>
          <label>Ends on
            <input {...fieldProps("endsOn")} type="date" value={endsOn} onChange={(event) => { setEndsOn(event.target.value); clearFieldError("endsOn"); }} />
          </label>
          {fieldError("endsOn")}
          </div>
          <div>
          <label>End time
            <input {...fieldProps("endTime")} type="time" value={endTime} onChange={(event) => { setEndTime(event.target.value); clearFieldError("endTime"); }} />
          </label>
          {fieldError("endTime")}
          </div>
        </div>

        {selectedDefaults && shownFeatures ? (
          <CreationFeaturesStep
            audience={selectedDefaults.audience}
            features={shownFeatures}
            intro={`These are the settings ${selectedTemplate?.name ?? "the template"} carries. Leave them as they are to keep them, or change any switch for this event. Every switch can also be changed later on the Event features page.`}
            onChange={(next) => setFeatureChoice({ templateId, features: next })}
          />
        ) : null}

        <button
          type="button"
          className="primary-button"
          disabled={submitting || applicable.length === 0}
          onClick={apply}
        >
          {submitting ? "Creating…" : "Create draft event"}
        </button>
      </section>
    </div>
  );
}
