import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANSWER_RETENTION_REPORT_EVENT_CAP,
  AnswerRetentionTally,
  classifyAnswerRecord,
  healthAnswerRetentionLiveRequested,
} from "@/modules/health-records/answer-retention-rules";

/** The dry-run report's rules (#2140): same keep-until rules as sealed copies, counts only. Synthetic dates; the clock is pinned. */

const NOW = new Date("2032-07-01T12:00:00.000Z");
const base = { eventStartDate: "2026-03-13", eventEndDate: "2026-03-15", birthDate: null as string | null, reportedAge: null as number | null, attendeeType: null as string | null, held: false };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("classifyAnswerRecord", () => {
  it("keeps a minor's answers to the 26th birthday", () => {
    const result = classifyAnswerRecord({ ...base, birthDate: "2015-06-01" }, new Date());
    expect(result).toMatchObject({ ageBasis: "MINOR", expiresOn: "2041-06-01", expired: false, dueNow: false });
  });

  it("keeps an adult's answers 5 years after the event, plus the grace days", () => {
    const adult = { ...base, birthDate: "1980-01-01" };
    expect(classifyAnswerRecord(adult, new Date("2031-06-12T04:00:00.000Z"))).toMatchObject({ ageBasis: "ADULT", expiresOn: "2031-03-15", expired: false });
    // 5 years after Mar 15, 2026, then 90 days, from the start of the next Central day.
    expect(classifyAnswerRecord(adult, new Date("2031-06-14T05:00:00.000Z"))).toMatchObject({ expired: true, dueNow: true });
  });

  it("uses the longer period when the age is unknown, and says so", () => {
    const result = classifyAnswerRecord({ ...base, attendeeType: "YOUTH" }, new Date());
    // A youth of at least 4 turns 26 at the latest on 2048-03-13 (born 2022-03-13).
    expect(result).toMatchObject({ ageBasis: "UNKNOWN", expiresOn: "2048-03-13", dueNow: false });
    expect(classifyAnswerRecord({ ...base }, new Date())).toMatchObject({ ageBasis: "UNKNOWN", expiresOn: "2052-03-13" });
  });

  it("uses the live periods", () => {
    const adult = { ...base, birthDate: "1980-01-01" };
    const longer = classifyAnswerRecord(adult, new Date("2035-01-01T12:00:00.000Z"), { minorKeepUntilAge: 26, adultYearsAfterEvent: 15, graceDays: 0 });
    expect(longer).toMatchObject({ expiresOn: "2041-03-15", dueNow: false });
  });

  it("counts a held record that is past its day as skipped, never due", () => {
    const result = classifyAnswerRecord({ ...base, birthDate: "1980-01-01", held: true }, new Date());
    expect(result).toMatchObject({ expired: true, held: true, dueNow: false, skippedHeld: true });
  });
});

describe("AnswerRetentionTally", () => {
  it("counts by kind and by event, ids and numbers only", () => {
    const tally = new AnswerRetentionTally();
    tally.add("registration", "event-a", { ageBasis: "ADULT", dueNow: true, skippedHeld: false });
    tally.add("registration", "event-a", { ageBasis: "UNKNOWN", dueNow: false, skippedHeld: true });
    tally.add("clubForm", "club-forms", { ageBasis: "MINOR", dueNow: false, skippedHeld: false });
    expect(tally.total).toEqual({ checked: 3, dueNow: 1, skippedHeld: 1, unknownAge: 1 });
    expect(tally.registrations.checked).toBe(2);
    expect(tally.clubForms.checked).toBe(1);
    const summary = tally.summary();
    expect(summary.byEvent[0]).toEqual({ eventId: "event-a", checked: 2, dueNow: 1, skippedHeld: 1, unknownAge: 1 });
    for (const row of summary.byEvent) expect(Object.values(row).every((value) => typeof value === "number" || row.eventId === value)).toBe(true);
  });

  it("caps the per-event list and says it was cut", () => {
    const tally = new AnswerRetentionTally();
    for (let i = 0; i < ANSWER_RETENTION_REPORT_EVENT_CAP + 5; i += 1) tally.add("registration", `event-${i}`, { ageBasis: "ADULT", dueNow: false, skippedHeld: false });
    const summary = tally.summary();
    expect(summary.byEvent).toHaveLength(ANSWER_RETENTION_REPORT_EVENT_CAP);
    expect(summary.byEventTruncated).toBe(true);
    expect(summary.bucketsCounted).toBe(ANSWER_RETENTION_REPORT_EVENT_CAP + 5);
    expect(tally.total.checked).toBe(ANSWER_RETENTION_REPORT_EVENT_CAP + 5);
  });
});

describe("the live mode switch", () => {
  it("is off unless exactly on", () => {
    expect(healthAnswerRetentionLiveRequested({})).toBe(false);
    expect(healthAnswerRetentionLiveRequested({ HEALTH_ANSWER_RETENTION_LIVE: "" })).toBe(false);
    expect(healthAnswerRetentionLiveRequested({ HEALTH_ANSWER_RETENTION_LIVE: "true" })).toBe(false);
    expect(healthAnswerRetentionLiveRequested({ HEALTH_ANSWER_RETENTION_LIVE: "on" })).toBe(true);
  });
});
