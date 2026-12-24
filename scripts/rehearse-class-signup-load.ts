/**
 * Honors class sign-up load rehearsal (#1791): many club directors open their
 * event page and pick classes at the same moment, through the real running
 * app. Afterwards it checks that no class went over its limit, no club went
 * over a class's per-club limit, nobody holds the same class twice or two
 * classes in one session, and the database agrees with every save the
 * directors were told succeeded. It records page and save times against a
 * pass mark.
 *
 * It refuses to run unless both the database and the app are on this machine,
 * and it creates and removes its own made-up clubs, people and classes.
 *
 *   npm run build && npm run start          (in one terminal)
 *   npm run rehearse:class-signup-load         (in another)
 *
 * Every size is a setting, so the same script can rehearse a larger event:
 *
 *   LOAD_DIRECTORS=100           directors signing in at once (default 50)
 *   LOAD_YOUTH_PER_CLUB=10       youth each director places (default 10)
 *   LOAD_SESSIONS=2              class sessions; each youth picks one class per session (default 2)
 *   LOAD_CLASSES_PER_SESSION=12  classes offered in each session (default 12)
 *   LOAD_SEAT_RATIO=1.1          seats per session divided by youth (default 1.1)
 *   LOAD_PER_CLUB_LIMIT=3        per-club limit on the most popular classes (default 3, 0 for none)
 *   LOAD_START_SPREAD_MS=5000    directors start at random within this window (default 5000)
 *   LOAD_THINK_MS=0              pause between one director's saves (default 0, harsher than real life)
 *   LOAD_PAGE_P95_MS=3000        pass mark for event page loads, 95th percentile (default 3000)
 *   LOAD_SAVE_P95_MS=2000        pass mark for class saves, 95th percentile (default 2000)
 *   LOAD_SAVE_AGAIN_PERCENT=5    pass mark for "please save again" answers, as a share of saves (default 5)
 *   LOAD_REPORT=path.json        also write the results as JSON
 *   LOAD_KEEP=1                  leave the made-up data in place for a look afterwards
 *   LOAD_CLEANUP_ONLY=1          only remove data any earlier run left behind (after LOAD_KEEP or a crash), then stop
 */
import { serverCookieName } from "./support/server-session-cookie";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase, assertLocalUrl } from "./support/local-only-guard";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run the class sign-up load rehearsal");

const baseUrl = process.env.PUBLIC_REGISTRATION_TEST_URL ?? "http://localhost:3000";
assertLocalUrl(baseUrl, "PUBLIC_REGISTRATION_TEST_URL");

function setting(name: string, fallback: number, { min = 0, integer = true } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${integer ? "a whole number" : "a number"} of at least ${min} (got "${raw}").`);
  }
  return value;
}

const config = {
  directors: setting("LOAD_DIRECTORS", 50, { min: 1 }),
  youthPerClub: setting("LOAD_YOUTH_PER_CLUB", 10, { min: 1 }),
  sessions: setting("LOAD_SESSIONS", 2, { min: 1 }),
  classesPerSession: setting("LOAD_CLASSES_PER_SESSION", 12, { min: 2 }),
  seatRatio: setting("LOAD_SEAT_RATIO", 1.1, { min: 0.1, integer: false }),
  perClubLimit: setting("LOAD_PER_CLUB_LIMIT", 3),
  startSpreadMs: setting("LOAD_START_SPREAD_MS", 5000),
  thinkMs: setting("LOAD_THINK_MS", 0),
  pageP95Ms: setting("LOAD_PAGE_P95_MS", 3000, { min: 1 }),
  saveP95Ms: setting("LOAD_SAVE_P95_MS", 2000, { min: 1 }),
  saveAgainPercent: setting("LOAD_SAVE_AGAIN_PERCENT", 5, { integer: false }),
};

const prisma = new PrismaClient();
const key = randomUUID().replaceAll("-", "").slice(0, 8);
const P = `loadrh_${key}`;
const eventId = `${P}_event`;
const DAY = 24 * 60 * 60 * 1000;
const origin = new URL(baseUrl).origin;

type Offering = { id: string; honorName: string; sessionIndex: number; capacity: number; perClubLimit: number | null; popular: boolean };
type Club = { organizationId: string; accountId: string; cookie: string; youth: string[] };
type Timing = { kind: "page" | "save"; ms: number; status: number; bytes: number };
type Outcome = { placed: number; unplaced: number; busyRetries: number; conflictRetries: number; fullRetries: number; unexpected: string[]; saved: Map<string, string[]> };

const timings: Timing[] = [];

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A preference order for one session: popular classes first more often, like a real rush on a few favorites. */
function preferenceOrder(offerings: Offering[], random: () => number) {
  return offerings
    .map((offering) => ({ offering, score: random() * (offering.popular ? 3 : 1) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.offering);
}

async function timed(kind: Timing["kind"], path: string, cookie: string, init: RequestInit = {}) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${path}`, {
    redirect: "manual",
    cache: "no-store",
    ...init,
    headers: { cookie, ...(init.method && init.method !== "GET" ? { origin, "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  const body = await response.text();
  timings.push({ kind, ms: performance.now() - started, status: response.status, bytes: Buffer.byteLength(body) });
  return { status: response.status, body };
}

async function createWorld() {
  const startsAt = new Date(Date.now() + 60 * DAY);
  const opens = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  const closes = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  await prisma.event.create({
    data: {
      id: eventId, slug: `${P}-honors`, name: `Load rehearsal Honors Weekend ${key}`, startsAt, endsAt: new Date(startsAt.getTime() + DAY),
      isPublished: true, registrationOpensOn: opens, registrationClosesOn: closes, billingMode: "DEFERRED_ORGANIZATION_INVOICE", audience: "CLUB",
    },
  });

  const youthTotal = config.directors * config.youthPerClub;
  const seatsPerClass = Math.max(1, Math.ceil((youthTotal * config.seatRatio) / config.classesPerSession));
  const popularCount = Math.max(1, Math.floor(config.classesPerSession / 4));
  const offerings: Offering[] = [];
  for (let s = 0; s < config.sessions; s += 1) {
    const session = await prisma.honorSession.create({ data: { eventId, name: `Session ${s + 1}`, normalizedName: `session ${s + 1}`, sortOrder: s } });
    for (let c = 0; c < config.classesPerSession; c += 1) {
      const honorId = `${P}_h${s}_${c}`;
      const honorName = `Rehearsal Honor ${s + 1}-${c + 1} ${key}`;
      await prisma.honor.create({ data: { id: honorId, code: `${P}_${s}_${c}`.toUpperCase(), name: honorName, normalizedName: honorName.toLowerCase() } });
      const popular = c < popularCount;
      const perClubLimit = popular && config.perClubLimit > 0 ? config.perClubLimit : null;
      const row = await prisma.honorOffering.create({
        data: { eventId, honorId, sessionId: session.id, span: "SINGLE_SESSION", capacity: seatsPerClass, perClubLimit },
        select: { id: true },
      });
      offerings.push({ id: row.id, honorName, sessionIndex: s, capacity: seatsPerClass, perClubLimit, popular });
    }
  }

  const clubs: Club[] = [];
  for (let d = 0; d < config.directors; d += 1) {
    const organizationId = `${P}_club${d}`;
    await prisma.organization.create({ data: { id: organizationId, type: "CLUB", name: `Rehearsal Club ${d + 1} ${key}`, normalizedName: `rehearsal club ${d + 1} ${key}` } });
    const account = await prisma.attendeeAccount.create({
      data: { id: `${P}_acct${d}`, email: `${P}-director${d}@example.test`, displayName: `Director ${d + 1}`, status: "ACTIVE", emailVerifiedAt: new Date() },
      select: { id: true },
    });
    await prisma.clubDirectorGrant.create({ data: { organizationId, attendeeAccountId: account.id, role: "DIRECTOR", reason: "Load rehearsal (made-up data)" } });
    // A placeholder authenticator: the session below is minted as already past its second step.
    await prisma.attendeeMfaEnrollment.create({ data: { accountId: account.id, method: "TOTP", status: "ACTIVE", sealedSecret: "load-rehearsal-placeholder-not-a-secret", confirmedAt: new Date() } });
    const holder = await prisma.person.create({ data: { id: `${P}_holder${d}`, firstName: "Director", lastName: `Rehearsal${d + 1}` } });
    const registration = await prisma.registration.create({
      data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `LR${key}${d}`.toUpperCase(), status: "SUBMITTED", totalAmount: 0, submittedAt: new Date() },
    });
    await prisma.clubEventRegistration.create({ data: { eventId, organizationId, registrationId: registration.id } });
    const youth: string[] = [];
    for (let y = 0; y < config.youthPerClub; y += 1) {
      const person = await prisma.person.create({ data: { id: `${P}_p${d}_${y}`, firstName: `Youth${y + 1}`, lastName: `Club${d + 1}` } });
      const member = await prisma.clubRosterMember.create({
        data: { organizationId, clubYear: "2026-27", personId: person.id, attendeeType: "YOUTH", source: "DIRECTOR" },
      });
      const attendee = await prisma.registrationAttendee.create({
        data: {
          eventId, registrationId: registration.id, personId: person.id, attendeeType: "YOUTH", position: y,
          profileSnapshot: { firstName: person.firstName, lastName: person.lastName, ageOnEventDate: 12, clubRosterMemberId: member.id },
        },
        select: { id: true },
      });
      youth.push(attendee.id);
    }
    // Loaded only after the local-only guard has passed (see local-only-guard.ts).
    const { createAttendeeSession } = await import("../modules/attendee-accounts/session-store");
    const { attendeeSessionCookie } = await import("../modules/security/session-cookies");
    const session = await createAttendeeSession(account.id, null, { secondFactorVerifiedAt: new Date() });
    clubs.push({ organizationId, accountId: account.id, cookie: `${serverCookieName(attendeeSessionCookie)}=${session.token}`, youth });
  }
  return { offerings, clubs };
}

/** One director: open the event page, place each youth in one class per session, open the page again. */
async function runDirector(club: Club, offerings: Offering[], index: number): Promise<Outcome> {
  const random = seededRandom(1791 + index);
  const outcome: Outcome = { placed: 0, unplaced: 0, busyRetries: 0, conflictRetries: 0, fullRetries: 0, unexpected: [], saved: new Map() };
  await new Promise((resolve) => setTimeout(resolve, random() * config.startSpreadMs));
  const pagePath = `/account/clubs/${club.organizationId}/events/${eventId}`;
  const savePath = `/api/attendee/clubs/${club.organizationId}/events/${eventId}/classes`;

  const page = await timed("page", pagePath, club.cookie);
  if (page.status !== 200) outcome.unexpected.push(`event page answered ${page.status}`);
  // A 200 that is really a sign-in or two-step screen would make the times meaningless.
  else if (!page.body.includes(offerings[0]!.honorName)) outcome.unexpected.push("event page opened without the class list");

  // What this director has learned is full for their club, by class id.
  const closed = new Set<string>();
  const bySession = Array.from({ length: config.sessions }, (_, s) => offerings.filter((offering) => offering.sessionIndex === s));
  for (const attendeeId of club.youth) {
    const preferences = bySession.map((list) => preferenceOrder(list, random));
    let placed = false;
    for (let attempt = 0; attempt < config.classesPerSession * 3 + 20 && !placed; attempt += 1) {
      const choice = preferences.map((list) => list.find((offering) => !closed.has(offering.id)));
      if (choice.some((offering) => !offering)) break;
      const ids = choice.map((offering) => offering!.id);
      const result = await timed("save", savePath, club.cookie, { method: "PUT", body: JSON.stringify({ selections: { [attendeeId]: ids }, startedFrom: { [attendeeId]: [] } }) });
      if (result.status === 200) {
        placed = true;
        outcome.saved.set(attendeeId, ids);
        break;
      }
      let code = "";
      let message = "";
      try {
        ({ error: code = "", message = "" } = JSON.parse(result.body) as { error?: string; message?: string });
      } catch {
        // Not JSON: reported below as unexpected.
      }
      if (result.status === 503 && code === "LOCATION_BUSY") {
        outcome.busyRetries += 1;
        continue;
      }
      // "Several people were choosing classes at once. Please save again.": nothing was saved, and a director saves again.
      if (result.status === 409 && code === "SELECTION_CONFLICT") {
        outcome.conflictRetries += 1;
        continue;
      }
      if (code === "CLASS_FULL" || code === "CLUB_LIMIT_REACHED") {
        outcome.fullRetries += 1;
        const named = choice.find((offering) => message.includes(offering!.honorName));
        if (named) closed.add(named.id);
        else closed.add(ids[0]!);
        continue;
      }
      outcome.unexpected.push(`save answered ${result.status} ${code || result.body.slice(0, 120)}`);
      break;
    }
    if (placed) outcome.placed += 1;
    else outcome.unplaced += 1;
    if (config.thinkMs > 0) await new Promise((resolve) => setTimeout(resolve, config.thinkMs));
  }

  const after = await timed("page", pagePath, club.cookie);
  if (after.status !== 200) outcome.unexpected.push(`event page (after) answered ${after.status}`);
  return outcome;
}

function percentile(values: number[], p: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

function summarize(kind: Timing["kind"]) {
  const ms = timings.filter((timing) => timing.kind === kind).map((timing) => timing.ms);
  return {
    count: ms.length,
    medianMs: Math.round(percentile(ms, 50)),
    p95Ms: Math.round(percentile(ms, 95)),
    maxMs: Math.round(Math.max(0, ...ms)),
    medianKb: Math.round(percentile(timings.filter((timing) => timing.kind === kind).map((timing) => timing.bytes), 50) / 1024),
    serverErrors: timings.filter((timing) => timing.kind === kind && timing.status >= 500 && timing.status !== 503).length,
  };
}

/** The database after the rush: every limit held, and it matches what directors were told. */
async function checkIntegrity(offerings: Offering[], outcomes: Outcome[]) {
  const problems: string[] = [];
  const enrollments = await prisma.honorEnrollment.findMany({
    where: { eventId },
    select: { offeringId: true, registrationAttendeeId: true, organizationId: true, consumesSeat: true },
  });
  const byId = new Map(offerings.map((offering) => [offering.id, offering]));
  for (const offering of offerings) {
    const seats = enrollments.filter((row) => row.offeringId === offering.id && row.consumesSeat).length;
    if (seats > offering.capacity) problems.push(`${offering.honorName}: ${seats} seats taken, limit ${offering.capacity}`);
    if (offering.perClubLimit !== null) {
      const perClub = new Map<string, number>();
      for (const row of enrollments) {
        if (row.offeringId === offering.id && row.consumesSeat && row.organizationId) perClub.set(row.organizationId, (perClub.get(row.organizationId) ?? 0) + 1);
      }
      for (const [club, count] of perClub) if (count > offering.perClubLimit) problems.push(`${offering.honorName}: ${club} has ${count}, per-club limit ${offering.perClubLimit}`);
    }
  }
  const pairs = new Set<string>();
  const sessionsHeld = new Map<string, Set<number>>();
  for (const row of enrollments) {
    const pair = `${row.registrationAttendeeId}:${row.offeringId}`;
    if (pairs.has(pair)) problems.push(`a youth is enrolled twice in one class (${pair})`);
    pairs.add(pair);
    const session = byId.get(row.offeringId)!.sessionIndex;
    const held = sessionsHeld.get(row.registrationAttendeeId) ?? new Set<number>();
    if (held.has(session)) problems.push(`a youth holds two classes in session ${session + 1}`);
    held.add(session);
    sessionsHeld.set(row.registrationAttendeeId, held);
  }
  const expected = new Map<string, string[]>();
  for (const outcome of outcomes) for (const [attendee, ids] of outcome.saved) expected.set(attendee, ids);
  for (const [attendee, ids] of expected) {
    const actual = enrollments.filter((row) => row.registrationAttendeeId === attendee).map((row) => row.offeringId).sort();
    if (actual.join() !== [...ids].sort().join()) problems.push(`a confirmed save is not what the database holds (${attendee})`);
  }
  const unexpectedRows = enrollments.filter((row) => !expected.has(row.registrationAttendeeId));
  if (unexpectedRows.length > 0) problems.push(`${unexpectedRows.length} class seats saved for youth whose save was refused`);
  // Proof the run actually pressed on the limits, not just stayed under them.
  const clubsAtLimit = offerings.filter((offering) => offering.perClubLimit !== null).reduce((sum, offering) => {
    const perClub = new Map<string, number>();
    for (const row of enrollments) if (row.offeringId === offering.id && row.consumesSeat && row.organizationId) perClub.set(row.organizationId, (perClub.get(row.organizationId) ?? 0) + 1);
    return sum + [...perClub.values()].filter((count) => count === offering.perClubLimit).length;
  }, 0);
  const fullClasses = offerings.filter((offering) => enrollments.filter((row) => row.offeringId === offering.id && row.consumesSeat).length === offering.capacity).length;
  return { problems, seatsTaken: enrollments.filter((row) => row.consumesSeat).length, fullClasses, clubsAtLimit };
}

/** Removes one run's made-up data, or with `prefix = "loadrh_"` every run's. */
async function cleanup(prefix = P) {
  const events = { startsWith: prefix };
  await prisma.honorClassChange.deleteMany({ where: { eventId: events } });
  await prisma.honorClassWaitlistEntry.deleteMany({ where: { eventId: events } });
  await prisma.honorEnrollment.deleteMany({ where: { eventId: events } });
  await prisma.auditLog.deleteMany({ where: { eventId: events } });
  await prisma.registrationAttendee.deleteMany({ where: { eventId: events } });
  await prisma.clubEventRegistration.deleteMany({ where: { eventId: events } });
  await prisma.registration.deleteMany({ where: { eventId: events } });
  await prisma.honorOffering.deleteMany({ where: { eventId: events } });
  await prisma.honorSession.deleteMany({ where: { eventId: events } });
  await prisma.event.deleteMany({ where: { id: events } });
  await prisma.honor.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { startsWith: prefix } } });
  await prisma.clubDirectorGrant.deleteMany({ where: { organizationId: { startsWith: prefix } } });
  await prisma.attendeeSession.deleteMany({ where: { accountId: { startsWith: prefix } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.person.deleteMany({ where: { id: { startsWith: prefix } } });
  await prisma.organization.deleteMany({ where: { id: { startsWith: prefix } } });
}

async function main() {
  const ping = await fetch(`${baseUrl}/`, { redirect: "manual" }).catch(() => null);
  if (!ping) throw new Error(`The app is not answering at ${baseUrl}. Start it with npm run build && npm run start.`);

  console.log(`Setting up ${config.directors} made-up clubs with ${config.youthPerClub} youth each...`);
  const { offerings, clubs } = await createWorld();
  const picksWanted = config.directors * config.youthPerClub * config.sessions;
  console.log(`Rush: ${config.directors} directors, ${picksWanted} class picks, ${offerings.length} classes of ${offerings[0]!.capacity} seats, starting within ${config.startSpreadMs} ms.`);

  const started = performance.now();
  const outcomes = await Promise.all(clubs.map((club, index) => runDirector(club, offerings, index)));
  const wallSeconds = (performance.now() - started) / 1000;

  const integrity = await checkIntegrity(offerings, outcomes);
  const page = summarize("page");
  const save = summarize("save");
  const placed = outcomes.reduce((sum, outcome) => sum + outcome.placed, 0);
  const unplaced = outcomes.reduce((sum, outcome) => sum + outcome.unplaced, 0);
  const busyRetries = outcomes.reduce((sum, outcome) => sum + outcome.busyRetries, 0);
  const conflictRetries = outcomes.reduce((sum, outcome) => sum + outcome.conflictRetries, 0);
  const saveAgainShare = save.count === 0 ? 0 : (busyRetries + conflictRetries) / save.count;
  const fullRetries = outcomes.reduce((sum, outcome) => sum + outcome.fullRetries, 0);
  const unexpected = outcomes.flatMap((outcome) => outcome.unexpected);

  const checks = [
    { name: "No class over its limit, per-club limits held, nobody enrolled twice, database matches every confirmed save", pass: integrity.problems.length === 0 },
    {
      name: "The rush reached the limits (at least one class filled, and a club reached a per-club limit when one is set)",
      pass: integrity.fullClasses > 0 && (config.perClubLimit === 0 || integrity.clubsAtLimit > 0),
    },
    { name: "No unexpected errors from the app", pass: unexpected.length === 0 && page.serverErrors === 0 && save.serverErrors === 0 },
    { name: `Event page loads: 95% within ${config.pageP95Ms} ms`, pass: page.p95Ms <= config.pageP95Ms },
    { name: `Class saves: 95% within ${config.saveP95Ms} ms`, pass: save.p95Ms <= config.saveP95Ms },
    { name: `"Please save again" answers: at most ${config.saveAgainPercent}% of saves`, pass: saveAgainShare * 100 <= config.saveAgainPercent },
  ];
  const report = {
    ranAt: new Date().toISOString(),
    settings: config,
    rush: { directors: config.directors, youth: config.directors * config.youthPerClub, picksWanted, classes: offerings.length, seatsPerClass: offerings[0]!.capacity, wallSeconds: Math.round(wallSeconds * 10) / 10 },
    results: { youthPlaced: placed, youthNotPlaced: unplaced, picksSaved: placed * config.sessions, seatsTaken: integrity.seatsTaken, fullClasses: integrity.fullClasses, clubsAtPerClubLimit: integrity.clubsAtLimit, fullOrLimitAnswers: fullRetries, busyAnswers: busyRetries, saveAgainAnswers: conflictRetries, saveAgainPercent: Math.round(saveAgainShare * 1000) / 10 },
    page,
    save,
    problems: [...integrity.problems, ...unexpected],
    checks,
    passed: checks.every((check) => check.pass),
  };

  console.log("");
  console.log(`Finished in ${report.rush.wallSeconds} s. ${placed} youth placed (${report.results.picksSaved} picks), ${unplaced} could not find open classes.`);
  console.log(`Full or club-limit answers (director picked again): ${fullRetries}. Full classes at the end: ${integrity.fullClasses} of ${offerings.length}.`);
  console.log(`"Please save again" answers: ${conflictRetries} busy-at-once and ${busyRetries} timed-out (${report.results.saveAgainPercent}% of saves).`);
  console.log(`Event page: ${page.count} loads, median ${page.medianMs} ms, 95% within ${page.p95Ms} ms, slowest ${page.maxMs} ms; page is about ${page.medianKb} KB.`);
  console.log(`Class saves: ${save.count} saves, median ${save.medianMs} ms, 95% within ${save.p95Ms} ms, slowest ${save.maxMs} ms.`);
  for (const problem of report.problems.slice(0, 20)) console.log(`  problem: ${problem}`);
  for (const check of checks) console.log(`${check.pass ? "PASS" : "FAIL"}  ${check.name}`);
  if (process.env.LOAD_REPORT) writeFileSync(process.env.LOAD_REPORT, `${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}

async function cleanUpSafely() {
  if (process.env.LOAD_KEEP === "1") {
    console.log(`Made-up data kept (prefix ${P}). Remove it with LOAD_CLEANUP_ONLY=1.`);
    return;
  }
  try {
    await cleanup();
  } catch (error) {
    console.error("Cleanup failed; run again with LOAD_CLEANUP_ONLY=1 to remove the made-up data.", error);
    process.exitCode = 1;
  }
}

// Ctrl+C in the middle of a rush still removes the made-up data.
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log("Stopping: removing the made-up data...");
    void cleanUpSafely().finally(async () => {
      await prisma.$disconnect();
      process.exit(130);
    });
  });
}

const run = process.env.LOAD_CLEANUP_ONLY === "1"
  ? cleanup("loadrh_").then(() => console.log("Removed data left by earlier rehearsals."))
  : main().finally(cleanUpSafely);

run
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
