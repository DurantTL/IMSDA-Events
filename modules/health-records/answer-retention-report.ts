import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { BIRTH_DATE_FIELD_KEYS, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { isFieldSensitive } from "@/modules/forms/field-flags";
import {
  ANSWER_RETENTION_REPORT_ACTION,
  ANSWER_RETENTION_REPORT_ENTITY_TYPE,
  AnswerRetentionTally,
  CLUB_FORMS_BUCKET,
  classifyAnswerRecord,
  healthAnswerRetentionLiveRequested,
  type AnswerRecordOutcome,
} from "@/modules/health-records/answer-retention-rules";
import { loadHealthRetentionPeriods } from "@/modules/health-records/retention-settings";
import {
  HEALTH_SNAPSHOT_EXPIRY_TIME_ZONE,
  HEALTH_SNAPSHOT_RETENTION_RUN_HOURS,
  reportedAgeAtEvent,
} from "@/modules/health-records/snapshot-retention";
import { answersHeld, loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/**
 * The daily dry-run retention report for health-type form answers (#2140). It works out, for each registration and each
 * club form with health-type answers, when it would be kept until, and counts what a retention job would clear. It
 * CLEARS NOTHING and deletes nothing: the only thing it writes is one audit row of counts and ids.
 *
 * It never reads an answer for any reason but two: it checks that a health-type field has an answer at all (by the field's
 * key, never its content) and it reads a birth date to work out an age. The audit row and logs hold counts and event ids
 * only: no values, no names, no addresses.
 */

const PAGE_SIZE = 200;
const HOUR_MS = 60 * 60 * 1000;
const BIRTH_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export type AnswerRetentionRunResult =
  | { ran: true; dryRun: true; total: { checked: number; dueNow: number; skippedHeld: number; unknownAge: number } }
  | { ran: false; reason: "RECENT_RUN" | "LIVE_MODE_REFUSED" };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasAnyKey = (value: unknown, keys: ReadonlySet<string>) => isRecord(value) && Object.keys(value).some((key) => keys.has(key));

type LooseField = Parameters<typeof isFieldSensitive>[0];

/**
 * The fields of a definition that no longer passes today's schema (an older form version): read defensively for the
 * few facts the sensitive check needs (key, label, help text, choices), so an old version is not silently skipped.
 */
function looseSections(raw: unknown): Array<{ title: string; fields: LooseField[] }> {
  if (!isRecord(raw) || !Array.isArray(raw.sections)) return [];
  return raw.sections.flatMap((section) => {
    if (!isRecord(section) || !Array.isArray(section.fields)) return [];
    const fields = section.fields.flatMap((field): LooseField[] => {
      if (!isRecord(field) || typeof field.key !== "string") return [];
      const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
      return [{
        key: field.key,
        label: typeof field.label === "string" ? field.label : "",
        helpText: typeof field.helpText === "string" ? field.helpText : undefined,
        options: strings(field.options),
        optionLabels: isRecord(field.optionLabels) ? Object.fromEntries(Object.entries(field.optionLabels).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined,
        type: typeof field.type === "string" ? field.type : "TEXT",
        sensitive: typeof field.sensitive === "boolean" ? field.sensitive : undefined,
      } as LooseField];
    });
    return [{ title: typeof section.title === "string" ? section.title : "", fields }];
  });
}

/** The keys of a form's health-type fields (the form's sensitive flag or the shared word list) and its birth-date keys, over every version of the event's forms. */
async function formKeysForEvent(eventId: string) {
  const versions = await getPrisma().registrationFormVersion.findMany({ where: { form: { eventId } }, select: { definition: true } });
  const healthKeys = new Set<string>();
  const birthKeys = new Set<string>(BIRTH_DATE_FIELD_KEYS);
  for (const version of versions) {
    const parsed = registrationFormDefinitionSchema.safeParse(version.definition);
    const sections = parsed.success ? parsed.data.sections : looseSections(version.definition);
    for (const section of sections) {
      for (const field of section.fields) {
        if (isFieldSensitive(field as LooseField, { sectionTitle: section.title })) healthKeys.add(field.key);
      }
    }
  }
  return { healthKeys, birthKeys };
}

type RosterRow = { personId: string | null; clubYear: string; sealedBirthDate: string | null; reportedAge: number | null; attendeeType: string };

/** The age facts a roster holds for one person: a birth date (null when none or locked), a reported age and a member type. */
function rosterFacts(rows: RosterRow[], eventClubYear: string) {
  const ordered = [...rows].sort((a, b) => b.clubYear.localeCompare(a.clubYear));
  const withBirth = ordered.find((row) => row.sealedBirthDate !== null);
  const opened = withBirth?.sealedBirthDate ? openBirthDateOrLocked(withBirth.sealedBirthDate) : null;
  const typeRow = ordered.find((row) => row.clubYear === eventClubYear) ?? ordered[0];
  return {
    birthDate: opened && !opened.locked ? opened.birthDate : null,
    reportedAge: reportedAgeAtEvent(ordered, eventClubYear),
    attendeeType: typeRow?.attendeeType ?? null,
  };
}

async function countRegistrations(now: Date, tally: AnswerRetentionTally, periods: Awaited<ReturnType<typeof loadHealthRetentionPeriods>>, targets: Awaited<ReturnType<typeof loadActiveHoldTargets>>) {
  const prisma = getPrisma();
  const events = await prisma.event.findMany({
    where: { isBillingContainer: false, registrations: { some: { status: { not: "DRAFT" } } } },
    select: { id: true, startsAt: true, endsAt: true, timezone: true },
    orderBy: { id: "asc" },
  });
  for (const event of events) {
    const { healthKeys, birthKeys } = await formKeysForEvent(event.id);
    if (healthKeys.size === 0) continue;
    const eventStartDate = calendarDateInEventTimeZone(event.startsAt, event.timezone);
    const eventEndDate = calendarDateInEventTimeZone(event.endsAt, event.timezone);
    const eventClubYear = clubYearFor(event.startsAt);
    const eventHeld = answersHeld(targets, { eventId: event.id });
    let lastId: string | undefined;
    for (;;) {
      const page = await prisma.registration.findMany({
        where: { eventId: event.id, status: { not: "DRAFT" }, ...(lastId ? { id: { gt: lastId } } : {}) },
        select: {
          id: true,
          attendees: { select: { personId: true, formResponses: true } },
          publicFormSubmission: { select: { responses: true, attendeeResponses: true } },
        },
        orderBy: { id: "asc" },
        take: PAGE_SIZE,
      });
      if (page.length === 0) break;
      lastId = page[page.length - 1]!.id;
      const personIds = [...new Set(page.flatMap((registration) => registration.attendees.map((attendee) => attendee.personId)))];
      const roster = personIds.length === 0 ? [] : await prisma.clubRosterMember.findMany({
        where: { personId: { in: personIds }, status: { not: "REMOVED" } },
        select: { personId: true, clubYear: true, sealedBirthDate: true, reportedAge: true, attendeeType: true },
      });
      const rosterByPerson = new Map<string, RosterRow[]>();
      for (const row of roster) if (row.personId) rosterByPerson.set(row.personId, [...(rosterByPerson.get(row.personId) ?? []), row]);

      for (const registration of page) {
        const submission = registration.publicFormSubmission;
        const submissionHas = Boolean(submission && (hasAnyKey(submission.responses, healthKeys)
          || (Array.isArray(submission.attendeeResponses) && submission.attendeeResponses.some((entry) => hasAnyKey(entry, healthKeys)))));
        const withAnswers = registration.attendees.filter((attendee) => hasAnyKey(attendee.formResponses, healthKeys));
        if (!submissionHas && withAnswers.length === 0) continue;
        // The attendees these answers belong to; with answers only on the registration itself, every attendee counts (the longest keep wins).
        const relevant = withAnswers.length > 0 ? withAnswers : registration.attendees;
        const held = eventHeld || relevant.some((attendee) => answersHeld(targets, { personId: attendee.personId }));
        const candidates: Array<ReturnType<typeof classifyAnswerRecord>> = [];
        for (const attendee of relevant.length > 0 ? relevant : [null]) {
          const facts = attendee ? rosterFacts(rosterByPerson.get(attendee.personId) ?? [], eventClubYear) : { birthDate: null, reportedAge: null, attendeeType: null };
          let birthDate = facts.birthDate;
          // A birth date typed on the form counts when the roster has none. Read only to work out an age.
          if (!birthDate && attendee && isRecord(attendee.formResponses)) {
            for (const key of birthKeys) {
              const answer = attendee.formResponses[key];
              if (typeof answer === "string" && BIRTH_DATE_SHAPE.test(answer.trim())) { birthDate = answer.trim(); break; }
            }
          }
          candidates.push(classifyAnswerRecord({ eventStartDate, eventEndDate, birthDate, reportedAge: facts.reportedAge, attendeeType: facts.attendeeType, held }, now, periods));
        }
        // One record per registration: the person with the longest keep decides, so nothing is called due while anyone still needs it.
        const decided = candidates.reduce((latest, next) => (next.expiresOn > latest.expiresOn ? next : latest));
        tally.add("registration", event.id, decided);
      }
      if (page.length < PAGE_SIZE) break;
    }
  }
}

async function countClubForms(now: Date, tally: AnswerRetentionTally, periods: Awaited<ReturnType<typeof loadHealthRetentionPeriods>>, targets: Awaited<ReturnType<typeof loadActiveHoldTargets>>) {
  const prisma = getPrisma();
  let lastId: string | undefined;
  for (;;) {
    const page = await prisma.clubFormSubmission.findMany({
      where: { hasSensitiveAnswers: true, ...(lastId ? { id: { gt: lastId } } : {}) },
      select: {
        id: true,
        submittedAt: true,
        createdAt: true,
        rosterMember: { select: { personId: true, sealedBirthDate: true, reportedAge: true, attendeeType: true } },
      },
      orderBy: { id: "asc" },
      take: PAGE_SIZE,
    });
    if (page.length === 0) break;
    lastId = page[page.length - 1]!.id;
    for (const submission of page) {
      // A club form belongs to a club year, not an event: its day is the day it was filled in, standing in for the event's first and last day.
      const day = calendarDateInEventTimeZone(submission.submittedAt ?? submission.createdAt, HEALTH_SNAPSHOT_EXPIRY_TIME_ZONE);
      const member = submission.rosterMember;
      const opened = member?.sealedBirthDate ? openBirthDateOrLocked(member.sealedBirthDate) : null;
      const outcome: AnswerRecordOutcome = classifyAnswerRecord({
        eventStartDate: day,
        eventEndDate: day,
        birthDate: opened && !opened.locked ? opened.birthDate : null,
        reportedAge: member?.reportedAge ?? null,
        attendeeType: member?.attendeeType ?? null,
        held: answersHeld(targets, { personId: member?.personId }),
      }, now, periods);
      tally.add("clubForm", CLUB_FORMS_BUCKET, outcome);
    }
    if (page.length < PAGE_SIZE) break;
  }
}

/**
 * Runs the dry-run report, at most once in `HEALTH_SNAPSHOT_RETENTION_RUN_HOURS` hours unless `force` is set, and writes one
 * audit row of counts and ids. With the live-mode switch on it refuses to start (only the dry run exists) and changes nothing.
 */
export async function runHealthAnswerRetentionReport(now = new Date(), options: { force?: boolean } = {}): Promise<AnswerRetentionRunResult> {
  if (healthAnswerRetentionLiveRequested()) return { ran: false, reason: "LIVE_MODE_REFUSED" };
  const prisma = getPrisma();
  if (!options.force) {
    const last = await prisma.auditLog.findFirst({
      where: { action: ANSWER_RETENTION_REPORT_ACTION, createdAt: { gt: new Date(now.getTime() - HEALTH_SNAPSHOT_RETENTION_RUN_HOURS * HOUR_MS) } },
      select: { id: true },
    });
    if (last) return { ran: false, reason: "RECENT_RUN" };
  }
  const periods = await loadHealthRetentionPeriods(prisma);
  const targets = await loadActiveHoldTargets(prisma);
  const tally = new AnswerRetentionTally();
  await countRegistrations(now, tally, periods, targets);
  await countClubForms(now, tally, periods, targets);
  const { byEvent, byEventTruncated, bucketsCounted } = tally.summary();
  await writeAuditLog({
    action: ANSWER_RETENTION_REPORT_ACTION,
    entityType: ANSWER_RETENTION_REPORT_ENTITY_TYPE,
    entityId: "report",
    summary: "Counted health-type form answers a retention job would clear (dry run; nothing was cleared).",
    metadata: {
      dryRun: true,
      periods: { minorKeepUntilAge: periods.minorKeepUntilAge, adultYearsAfterEvent: periods.adultYearsAfterEvent, graceDays: periods.graceDays },
      total: tally.total,
      registrations: tally.registrations,
      clubForms: tally.clubForms,
      byEvent,
      byEventTruncated,
      bucketsCounted,
    },
  });
  return { ran: true, dryRun: true, total: { ...tally.total } };
}
