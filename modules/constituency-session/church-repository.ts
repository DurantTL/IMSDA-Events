import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { isModuleEnabled } from "@/modules/event-modules/service";
import {
  allotmentStatus,
  decisionProblem,
  findListMatches,
  regularCountForChurch,
  type AllotmentStatus,
  type ChurchSetupForm,
  type ChurchSubmissionForm,
  type DelegateMatch,
  type ReviewDecisionForm,
} from "@/modules/constituency-session/church-domain";
import {
  LINK_DAYS,
  MAX_SUBMISSIONS_PER_CHURCH,
  type SubmissionStatus,
  type SubmittableType,
} from "@/modules/constituency-session/church-shared";
import { CONSTITUENCY_MODULE_KEY, nameKey, normalizeKey } from "@/modules/constituency-session/domain";
import { assertNoSamePerson, requireEvent, serializable } from "@/modules/constituency-session/repository";

/**
 * Church submission storage and the secretary's review (#2047, slice 4). A church reaches its form only through a private link a
 * system administrator made (a random token; only its hash is stored). A submission waits in its own table and is NOT on the
 * delegate list, so it is not counted for check-in or quorum, until the secretary's office accepts it. A submission that looks like
 * someone already on the list is put in front of the office as a match for review: it is never merged by itself. Audit entries
 * carry ids, counts and the decision, never a name or an email.
 */

export class ChurchSubmissionError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "CHURCH_NOT_FOUND"
      | "LINK_UNAVAILABLE"
      | "SUBMISSION_NOT_FOUND"
      | "ALREADY_SETTLED"
      | "DUPLICATE_PERSON"
      | "TOO_MANY_SUBMISSIONS"
      | "DECISION_NOT_ALLOWED"
      | "EMAIL_IN_USE"
      | "CHURCH_NAME_IN_USE",
    public readonly status: 400 | 404 | 409,
  ) {
    super(message);
    this.name = "ChurchSubmissionError";
  }
}

type Tx = Prisma.TransactionClient;
type Client = Tx | ReturnType<typeof getPrisma>;

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Churches: members, link, allotment
// ---------------------------------------------------------------------------------------------

export type ChurchOverviewRow = {
  /** The normalized church name: the row's identity, whether or not it has a saved setup yet. */
  key: string;
  churchName: string;
  /** Null until the church has a saved setup (a member count or a link). */
  churchId: string | null;
  memberCount: number | null;
  allotment: AllotmentStatus;
  /** Regular delegates on the list plus waiting regular submissions that match no one on the list. */
  listRegular: number;
  waitingRegular: number;
  waiting: number;
  link: { active: boolean; expiresAt: Date | null };
};

/** The event's leftover-members rule for the allotment, or null while the conference has not set it. */
export async function getMajorFractionFrom(eventId: string, client: Client = getPrisma()): Promise<number | null> {
  const row = await client.constituencySessionSettings.findUnique({ where: { eventId }, select: { majorFractionFrom: true } });
  return row?.majorFractionFrom ?? null;
}

/** Churches for the setup page: every church with a saved setup, a delegate on the list or a waiting submission. */
export async function listChurchOverview(eventId: string): Promise<ChurchOverviewRow[]> {
  const prisma = getPrisma();
  const [setups, delegates, waiting, majorFractionFrom] = await Promise.all([
    prisma.constituencyChurch.findMany({ where: { eventId }, select: { id: true, churchName: true, normalizedChurch: true, memberCount: true, linkTokenHash: true, linkExpiresAt: true } }),
    prisma.constituencyDelegate.findMany({ where: { eventId }, select: { id: true, firstName: true, lastName: true, churchName: true, delegateType: true, email: true } }),
    prisma.constituencyChurchSubmission.findMany({ where: { eventId, status: "SUBMITTED" }, select: { firstName: true, lastName: true, delegateType: true, email: true, church: { select: { churchName: true } } } }),
    getMajorFractionFrom(eventId, prisma),
  ]);
  const now = Date.now();
  const rows = new Map<string, ChurchOverviewRow>();
  const ensure = (name: string) => {
    const key = normalizeKey(name);
    let row = rows.get(key);
    if (!row) {
      row = { key, churchName: name, churchId: null, memberCount: null, allotment: allotmentStatus(null, 0, majorFractionFrom), listRegular: 0, waitingRegular: 0, waiting: 0, link: { active: false, expiresAt: null } };
      rows.set(key, row);
    }
    return row;
  };
  for (const setup of setups) {
    const row = ensure(setup.churchName);
    row.churchName = setup.churchName;
    row.churchId = setup.id;
    row.memberCount = setup.memberCount;
    row.link = { active: Boolean(setup.linkTokenHash && setup.linkExpiresAt && setup.linkExpiresAt.getTime() > now), expiresAt: setup.linkExpiresAt };
  }
  for (const delegate of delegates) {
    const row = ensure(delegate.churchName);
    if (delegate.delegateType === "REGULAR") row.listRegular += 1;
  }
  for (const submission of waiting) {
    const row = ensure(submission.church.churchName);
    row.waiting += 1;
    const person = { firstName: submission.firstName, lastName: submission.lastName, churchName: submission.church.churchName, delegateType: submission.delegateType as SubmittableType, email: submission.email };
    // A waiting person who is already on the list as a regular delegate is the same seat, so it is not counted twice.
    const alreadyListed = findListMatches(person, delegates).some((match) => delegates.find((d) => d.id === match.delegateId)?.delegateType === "REGULAR");
    if (submission.delegateType === "REGULAR" && !alreadyListed) row.waitingRegular += 1;
  }
  for (const row of rows.values()) row.allotment = allotmentStatus(row.memberCount, row.listRegular + row.waitingRegular, majorFractionFrom);
  return [...rows.values()].sort((a, b) => a.churchName.localeCompare(b.churchName, "en-US", { numeric: true }));
}

/** Active church names in the directory, for the "add a church" choices. */
export async function directoryChurchNames(): Promise<string[]> {
  const churches = await getPrisma().organization.findMany({ where: { type: "CHURCH", isActive: true }, select: { name: true }, orderBy: { name: "asc" } });
  return churches.map((church) => church.name);
}

/** The directory church a name belongs to. A name two churches share links to neither: it is not guessed. */
async function directoryChurchId(client: Client, normalizedName: string): Promise<string | null> {
  const matches = await client.organization.findMany({ where: { type: "CHURCH", isActive: true, normalizedName }, select: { id: true }, take: 2 });
  return matches.length === 1 ? matches[0].id : null;
}

async function ensureChurch(tx: Tx, eventId: string, churchName: string): Promise<{ id: string; created: boolean }> {
  const normalizedChurch = normalizeKey(churchName);
  const existing = await tx.constituencyChurch.findUnique({ where: { eventId_normalizedChurch: { eventId, normalizedChurch } }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  const created = await tx.constituencyChurch.create({
    data: { eventId, churchName, normalizedChurch, organizationId: await directoryChurchId(tx, normalizedChurch) },
    select: { id: true },
  });
  return { id: created.id, created: true };
}

/** Sets a church's number of members, creating the church's setup when it has none yet. */
export async function saveChurchMembers(eventId: string, actorUserId: string, form: ChurchSetupForm): Promise<{ churchId: string; memberCount: number | null }> {
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    const { id } = await ensureChurch(tx, eventId, form.churchName);
    await tx.constituencyChurch.update({ where: { id }, data: { memberCount: form.memberCount } });
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_CHURCH_MEMBERS_SAVED", entityType: "ConstituencyChurch", entityId: id, correlationId: randomUUID(), summary: "Saved a church's number of members for the constituency session.", metadata: { churchId: id, memberCount: form.memberCount } },
    });
    return { churchId: id, memberCount: form.memberCount };
  });
}

/**
 * Makes (or replaces) the church's private link. The token is returned once and never stored: only its hash is. Replacing the link
 * ends the old one at once. It lasts `LINK_DAYS` days and can be turned off earlier.
 */
export async function issueChurchLink(eventId: string, actorUserId: string, churchName: string, now = new Date()): Promise<{ token: string; expiresAt: Date; churchId: string }> {
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    const { id } = await ensureChurch(tx, eventId, churchName);
    const token = createOpaqueToken();
    const expiresAt = new Date(now.getTime() + LINK_DAYS * DAY_MS);
    await tx.constituencyChurch.update({
      where: { id },
      data: { linkTokenHash: hashOpaqueToken(token), linkIssuedAt: now, linkExpiresAt: expiresAt, linkIssuedByUserId: actorUserId },
    });
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_CHURCH_LINK_ISSUED", entityType: "ConstituencyChurch", entityId: id, correlationId: randomUUID(), summary: "Made a private link for a church to name its constituency session delegates.", metadata: { churchId: id, days: LINK_DAYS } },
    });
    return { token, expiresAt, churchId: id };
  });
}

export async function turnOffChurchLink(eventId: string, actorUserId: string, churchName: string): Promise<void> {
  await serializable(async (tx) => {
    const church = await tx.constituencyChurch.findUnique({ where: { eventId_normalizedChurch: { eventId, normalizedChurch: normalizeKey(churchName) } }, select: { id: true } });
    if (!church) throw new ChurchSubmissionError("That church has no link to turn off.", "CHURCH_NOT_FOUND", 404);
    await tx.constituencyChurch.update({ where: { id: church.id }, data: { linkTokenHash: null, linkExpiresAt: null } });
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_CHURCH_LINK_OFF", entityType: "ConstituencyChurch", entityId: church.id, correlationId: randomUUID(), summary: "Turned off a church's private constituency session link.", metadata: { churchId: church.id } },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// The church's side: its private link
// ---------------------------------------------------------------------------------------------

export type ChurchLinkContext = { churchId: string; eventId: string; churchName: string; eventName: string; memberCount: number | null; majorFractionFrom: number | null; linkExpiresAt: Date };

const unavailable = () => new ChurchSubmissionError("This link is not available.", "LINK_UNAVAILABLE", 404);

/** The church behind a token, or null for any link that is unknown, replaced, turned off, expired, or whose event has the session off. */
export async function resolveChurchLink(token: string, now = new Date(), client: Client = getPrisma()): Promise<ChurchLinkContext | null> {
  if (!token || token.length > 200) return null;
  const church = await client.constituencyChurch.findUnique({
    where: { linkTokenHash: hashOpaqueToken(token) },
    select: { id: true, eventId: true, churchName: true, memberCount: true, linkExpiresAt: true, event: { select: { name: true } } },
  });
  if (!church?.linkExpiresAt || church.linkExpiresAt.getTime() <= now.getTime()) return null;
  if (!(await isModuleEnabled(church.eventId, CONSTITUENCY_MODULE_KEY))) return null;
  return { churchId: church.id, eventId: church.eventId, churchName: church.churchName, eventName: church.event.name, memberCount: church.memberCount, majorFractionFrom: await getMajorFractionFrom(church.eventId, client), linkExpiresAt: church.linkExpiresAt };
}

export type ChurchOwnRow = { id: string; firstName: string; lastName: string; delegateType: SubmittableType; email: string; status: SubmissionStatus };

/** What the church sees: only the people it named itself, and how each stands. Nothing from the secretary's list. */
export async function listChurchOwnSubmissions(churchId: string): Promise<ChurchOwnRow[]> {
  const rows = await getPrisma().constituencyChurchSubmission.findMany({
    where: { churchId },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    select: { id: true, firstName: true, lastName: true, delegateType: true, email: true, status: true },
  });
  return rows.map((row) => ({ ...row, delegateType: row.delegateType as SubmittableType, email: row.email ?? "" }));
}

/** Regular delegates the church has named and not had declined: what its own allotment warning counts. */
export function ownRegularCount(rows: readonly Pick<ChurchOwnRow, "delegateType" | "status">[]): number {
  return rows.filter((row) => row.delegateType === "REGULAR" && row.status !== "DECLINED").length;
}

async function loadChurchForWrite(tx: Tx, token: string, now: Date): Promise<ChurchLinkContext> {
  const context = await resolveChurchLink(token, now, tx);
  if (!context) throw unavailable();
  return context;
}

async function assertNotAlreadyNamed(tx: Tx, churchId: string, form: ChurchSubmissionForm, ownId: string | null) {
  const normalizedName = nameKey(form.firstName, form.lastName);
  const others = await tx.constituencyChurchSubmission.findMany({
    where: { churchId, status: { not: "DECLINED" }, ...(ownId ? { id: { not: ownId } } : {}) },
    select: { normalizedName: true, email: true },
  });
  const same = others.some((other) => other.normalizedName === normalizedName || (form.email !== "" && other.email === form.email));
  if (same) throw new ChurchSubmissionError("You have already named this person. Change that entry instead of adding another.", "DUPLICATE_PERSON", 409);
}

export async function submitForChurch(token: string, form: ChurchSubmissionForm, now = new Date()): Promise<{ id: string }> {
  return serializable(async (tx) => {
    const church = await loadChurchForWrite(tx, token, now);
    const count = await tx.constituencyChurchSubmission.count({ where: { churchId: church.churchId } });
    if (count >= MAX_SUBMISSIONS_PER_CHURCH) {
      throw new ChurchSubmissionError("This church has named as many people as one link allows. Ask the conference secretary's office to help.", "TOO_MANY_SUBMISSIONS", 409);
    }
    await assertNotAlreadyNamed(tx, church.churchId, form, null);
    const created = await tx.constituencyChurchSubmission.create({
      data: { eventId: church.eventId, churchId: church.churchId, firstName: form.firstName, lastName: form.lastName, normalizedName: nameKey(form.firstName, form.lastName), delegateType: form.delegateType, email: form.email || null },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: { eventId: church.eventId, action: "CONSTITUENCY_CHURCH_SUBMITTED", entityType: "ConstituencyChurchSubmission", entityId: created.id, correlationId: randomUUID(), summary: "A church named a delegate or alternate for the constituency session.", metadata: { churchId: church.churchId, submissionId: created.id, delegateType: form.delegateType } },
    });
    return created;
  });
}

async function ownWaitingSubmission(tx: Tx, churchId: string, submissionId: string) {
  const row = await tx.constituencyChurchSubmission.findFirst({ where: { id: submissionId, churchId }, select: { id: true, status: true } });
  if (!row) throw new ChurchSubmissionError("That entry is not on your church's list.", "SUBMISSION_NOT_FOUND", 404);
  if (row.status !== "SUBMITTED") throw new ChurchSubmissionError("The conference secretary's office has already looked at this entry, so it can no longer be changed here. Ask the office to change it.", "ALREADY_SETTLED", 409);
  return row;
}

export async function updateForChurch(token: string, submissionId: string, form: ChurchSubmissionForm, now = new Date()): Promise<{ id: string }> {
  return serializable(async (tx) => {
    const church = await loadChurchForWrite(tx, token, now);
    await ownWaitingSubmission(tx, church.churchId, submissionId);
    await assertNotAlreadyNamed(tx, church.churchId, form, submissionId);
    await tx.constituencyChurchSubmission.update({
      where: { id: submissionId },
      data: { firstName: form.firstName, lastName: form.lastName, normalizedName: nameKey(form.firstName, form.lastName), delegateType: form.delegateType, email: form.email || null },
    });
    await tx.auditLog.create({
      data: { eventId: church.eventId, action: "CONSTITUENCY_CHURCH_SUBMISSION_CHANGED", entityType: "ConstituencyChurchSubmission", entityId: submissionId, correlationId: randomUUID(), summary: "A church changed an entry it named for the constituency session.", metadata: { churchId: church.churchId, submissionId } },
    });
    return { id: submissionId };
  });
}

export async function removeForChurch(token: string, submissionId: string, now = new Date()): Promise<void> {
  await serializable(async (tx) => {
    const church = await loadChurchForWrite(tx, token, now);
    await ownWaitingSubmission(tx, church.churchId, submissionId);
    await tx.constituencyChurchSubmission.delete({ where: { id: submissionId } });
    await tx.auditLog.create({
      data: { eventId: church.eventId, action: "CONSTITUENCY_CHURCH_SUBMISSION_REMOVED", entityType: "ConstituencyChurchSubmission", entityId: submissionId, correlationId: randomUUID(), summary: "A church took back an entry it named for the constituency session.", metadata: { churchId: church.churchId, submissionId } },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// The secretary's review
// ---------------------------------------------------------------------------------------------

export type ReviewRow = {
  id: string;
  firstName: string;
  lastName: string;
  churchName: string;
  delegateType: SubmittableType;
  email: string | null;
  submittedAt: Date;
  matches: DelegateMatch[];
  allotment: AllotmentStatus;
};

export type SettledRow = { id: string; firstName: string; lastName: string; churchName: string; delegateType: SubmittableType; status: SubmissionStatus; reviewedAt: Date | null; resolution: string | null };

const SETTLED_LIMIT = 100;

/** Waiting submissions, each with the list rows that look like the same person and its church's allotment; and what was settled lately. */
export async function listReview(eventId: string): Promise<{ waiting: ReviewRow[]; settled: SettledRow[] }> {
  const prisma = getPrisma();
  const [submissions, delegates, churches, settled, majorFractionFrom] = await Promise.all([
    prisma.constituencyChurchSubmission.findMany({
      where: { eventId, status: "SUBMITTED" },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      select: { id: true, firstName: true, lastName: true, delegateType: true, email: true, submittedAt: true, church: { select: { churchName: true, memberCount: true } } },
    }),
    prisma.constituencyDelegate.findMany({ where: { eventId }, select: { id: true, firstName: true, lastName: true, churchName: true, delegateType: true, email: true } }),
    prisma.constituencyChurch.findMany({ where: { eventId }, select: { churchName: true, memberCount: true } }),
    prisma.constituencyChurchSubmission.findMany({
      where: { eventId, status: { not: "SUBMITTED" } },
      orderBy: [{ reviewedAt: "desc" }, { id: "asc" }],
      take: SETTLED_LIMIT,
      select: { id: true, firstName: true, lastName: true, delegateType: true, status: true, reviewedAt: true, resolution: true, church: { select: { churchName: true } } },
    }),
    getMajorFractionFrom(eventId, prisma),
  ]);
  const people = submissions.map((row) => ({ row, person: { firstName: row.firstName, lastName: row.lastName, churchName: row.church.churchName, delegateType: row.delegateType as SubmittableType, email: row.email } }));
  const withMatches = people.map(({ row, person }) => ({ row, person, matches: findListMatches(person, delegates) }));
  // A waiting regular who is already a listed regular is the same seat; only the others add to the church's count.
  const waitingNew = withMatches.filter(({ person, matches }) => !(person.delegateType === "REGULAR" && matches.some((match) => delegates.find((d) => d.id === match.delegateId)?.delegateType === "REGULAR"))).map(({ person }) => person);
  const members = new Map(churches.map((church) => [normalizeKey(church.churchName), church.memberCount]));
  return {
    waiting: withMatches.map(({ row, person, matches }) => ({
      id: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      churchName: row.church.churchName,
      delegateType: person.delegateType,
      email: row.email,
      submittedAt: row.submittedAt,
      matches,
      allotment: allotmentStatus(members.get(normalizeKey(row.church.churchName)) ?? null, regularCountForChurch(row.church.churchName, delegates, waitingNew), majorFractionFrom),
    })),
    settled: settled.map((row) => ({ id: row.id, firstName: row.firstName, lastName: row.lastName, churchName: row.church.churchName, delegateType: row.delegateType as SubmittableType, status: row.status as SubmissionStatus, reviewedAt: row.reviewedAt, resolution: row.resolution })),
  };
}

/**
 * Settles one waiting submission. The matches are worked out again inside the transaction, so a list that changed since the page
 * loaded cannot turn a "same person" press into something else. Nothing is merged unless the office pressed a "same person" button.
 */
export async function reviewSubmission(eventId: string, submissionId: string, actorUserId: string, decision: ReviewDecisionForm, now = new Date()): Promise<{ status: SubmissionStatus; delegateId: string | null }> {
  return serializable(async (tx) => {
    const submission = await tx.constituencyChurchSubmission.findFirst({
      where: { id: submissionId, eventId },
      select: { id: true, status: true, firstName: true, lastName: true, delegateType: true, email: true, church: { select: { churchName: true, normalizedChurch: true, organizationId: true } } },
    });
    if (!submission) throw new ChurchSubmissionError("That submission could not be found.", "SUBMISSION_NOT_FOUND", 404);
    if (submission.status !== "SUBMITTED") throw new ChurchSubmissionError("This submission has already been settled.", "ALREADY_SETTLED", 409);

    const delegates = await tx.constituencyDelegate.findMany({ where: { eventId }, select: { id: true, firstName: true, lastName: true, churchName: true, area: true, delegateType: true, email: true } });
    const person = { firstName: submission.firstName, lastName: submission.lastName, churchName: submission.church.churchName, delegateType: submission.delegateType as SubmittableType, email: submission.email };
    const matches = findListMatches(person, delegates);
    const problem = decisionProblem(decision, matches);
    if (problem) throw new ChurchSubmissionError(problem, "DECISION_NOT_ALLOWED", 400);

    let delegateId: string | null = null;
    let status: SubmissionStatus = "ACCEPTED";
    let resolution: "ADDED" | "KEPT_LIST_ROW" | "UPDATED_LIST_ROW" | null = null;
    const emailTakenBy = (email: string | null, exceptId: string | null) => (email ? delegates.find((row) => row.email === email && row.id !== exceptId) : undefined);

    if (decision.decision === "DECLINE") {
      status = "DECLINED";
    } else if (decision.decision === "ADD_NEW") {
      if (emailTakenBy(submission.email, null)) {
        throw new ChurchSubmissionError("Another delegate on the list already has this email address. If it is the same person, choose a \"same person\" button. If not, ask the church for a different email.", "EMAIL_IN_USE", 409);
      }
      // Different people may share a name, but the list's own rule (the same name and church needs an email on both rows) still holds.
      await assertNoSamePerson(tx, eventId, { firstName: submission.firstName, lastName: submission.lastName, churchName: submission.church.churchName, area: "", delegateType: submission.delegateType, email: submission.email }, null);
      const area = delegates.find((row) => normalizeKey(row.churchName) === submission.church.normalizedChurch && row.area)?.area ?? "";
      const created = await tx.constituencyDelegate.create({
        data: {
          eventId,
          firstName: submission.firstName,
          lastName: submission.lastName,
          normalizedName: nameKey(submission.firstName, submission.lastName),
          churchName: submission.church.churchName,
          normalizedChurch: submission.church.normalizedChurch,
          organizationId: submission.church.organizationId,
          area,
          delegateType: submission.delegateType,
          email: submission.email,
        },
        select: { id: true },
      });
      delegateId = created.id;
      resolution = "ADDED";
    } else {
      delegateId = decision.matchedDelegateId;
      if (decision.decision === "KEEP_LIST_ROW") {
        resolution = "KEPT_LIST_ROW";
      } else {
        // Only the spelling of the name and the email change. The type, church and area stay as the list has them: a church's word
        // does not move someone between regular, alternate and at-large.
        if (emailTakenBy(submission.email, delegateId)) {
          throw new ChurchSubmissionError("Another delegate on the list already has this email address, so the list's row cannot take it.", "EMAIL_IN_USE", 409);
        }
        const listed = delegates.find((row) => row.id === delegateId)!;
        if (nameKey(listed.firstName, listed.lastName) !== nameKey(submission.firstName, submission.lastName)) {
          await assertNoSamePerson(tx, eventId, { firstName: submission.firstName, lastName: submission.lastName, churchName: listed.churchName, area: listed.area, delegateType: listed.delegateType, email: submission.email ?? listed.email }, delegateId);
        }
        await tx.constituencyDelegate.update({
          where: { id: delegateId! },
          data: { firstName: submission.firstName, lastName: submission.lastName, normalizedName: nameKey(submission.firstName, submission.lastName), ...(submission.email ? { email: submission.email } : {}) },
        });
        resolution = "UPDATED_LIST_ROW";
      }
    }

    await tx.constituencyChurchSubmission.update({ where: { id: submissionId }, data: { status, resolution, delegateId, reviewedAt: now, reviewedByUserId: actorUserId } });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: status === "DECLINED" ? "CONSTITUENCY_CHURCH_SUBMISSION_DECLINED" : "CONSTITUENCY_CHURCH_SUBMISSION_ACCEPTED",
        entityType: "ConstituencyChurchSubmission",
        entityId: submissionId,
        correlationId: randomUUID(),
        summary: status === "DECLINED" ? "Declined a church's constituency session submission." : "Accepted a church's constituency session submission.",
        metadata: { submissionId, decision: decision.decision, delegateId, hadMatch: matches.length > 0 },
      },
    });
    return { status, delegateId };
  });
}
