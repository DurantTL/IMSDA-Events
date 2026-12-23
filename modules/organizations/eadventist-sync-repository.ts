import "server-only";

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { EADVENTIST_MAX_BYTES, EADVENTIST_MAX_ROWS, type EadventistParseResult, type LinkChoices } from "@/modules/organizations/eadventist-import";
import { commitEadventistRecords, previewEadventistRecords, type ImportPreview } from "@/modules/organizations/eadventist-import-repository";
import {
  cleanOfficers,
  eadventistReaders,
  EADVENTIST_PATHS,
  EADVENTIST_REQUESTS_PER_HOUR,
  planOfficerSync,
  type EadventistListName,
  type EadventistReaders,
  type OfficerPlan,
  type OfficerRecord,
} from "@/modules/organizations/eadventist-sync";
import { EadventistSyncError } from "@/modules/organizations/eadventist-sync-errors";

/**
 * Fetching from eAdventist and saving what staff reviewed (#246). Nothing
 * reaches the directory without a separate save. A fetched list is kept only
 * until it is saved, discarded, replaced, or cleared by the scheduled sweep a
 * day later. Audit entries and errors
 * carry counts and states, never names, contact details or the sign-in.
 */

const HOST = "https://www.eadventist.net";
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

type Client = Prisma.TransactionClient;

function settings() {
  const env = getServerEnv();
  return {
    enabled: env.EADVENTIST_SYNC_ENABLED === true,
    email: env.EADVENTIST_EMAIL?.trim() ?? "",
    password: env.EADVENTIST_PASSWORD ?? "",
    mask: env.EADVENTIST_MASK?.trim() ?? "",
  };
}

/** Why a list can't be fetched right now, or null when it can. */
function unavailableReason(list: EadventistListName, readers: EadventistReaders) {
  const { enabled, email, password, mask } = settings();
  if (!enabled) return "The eAdventist sync is switched off on this server. Set EADVENTIST_SYNC_ENABLED=true to turn it on.";
  if (!email || !password || !mask) return "Set EADVENTIST_EMAIL, EADVENTIST_PASSWORD and EADVENTIST_MASK on this server.";
  if (!readers[list]) return "Waiting on the field names from the eAdventist connection check.";
  return null;
}

/** Clears lists nobody saved in a day. The scheduled sweep calls this, so it happens with the page closed. */
export async function expireEadventistLists(now = new Date()) {
  await expireOldLists(getPrisma(), now);
}

async function expireOldLists(client: Client, now: Date) {
  await client.eadventistFetch.updateMany({
    where: { status: { in: ["READY", "REQUESTED"] }, requestedAt: { lt: new Date(now.getTime() - DAY) } },
    data: { status: "DISCARDED", payload: Prisma.DbNull, closedAt: now },
  });
}

export type SyncListState = {
  list: EadventistListName;
  unavailable: string | null;
  requestsLeft: number;
  /** A fetched list waiting for review. */
  waiting: { id: string; requestedAt: string } | null;
};

export async function eadventistSyncState(readers: EadventistReaders = eadventistReaders, now = new Date()): Promise<SyncListState[]> {
  const prisma = getPrisma();
  await expireOldLists(prisma, now);
  return Promise.all((["ORGANIZATIONS", "OFFICERS"] as const).map(async (list) => {
    const [recent, waiting] = await Promise.all([
      prisma.eadventistFetch.count({ where: { list, requestedAt: { gt: new Date(now.getTime() - HOUR) } } }),
      prisma.eadventistFetch.findFirst({ where: { list, status: "READY" }, orderBy: { requestedAt: "desc" }, select: { id: true, requestedAt: true } }),
    ]);
    return {
      list,
      unavailable: unavailableReason(list, readers),
      requestsLeft: Math.max(0, EADVENTIST_REQUESTS_PER_HOUR - recent),
      waiting: waiting ? { id: waiting.id, requestedAt: waiting.requestedAt.toISOString() } : null,
    };
  }));
}

/** The parsed answer of one list. Errors name the status only. */
async function requestList(list: EadventistListName, fetchImpl: typeof fetch): Promise<unknown> {
  const { email, password, mask } = settings();
  const url = new URL(EADVENTIST_PATHS[list], HOST);
  url.searchParams.set("mask", mask);
  let text: string;
  try {
    const response = await fetchImpl(url.toString(), {
      headers: { Authorization: `Bearer ${email}:${password}`, Accept: "application/json" },
      // Never carry the password to another address.
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
      cache: "no-store",
    });
    if (response.status === 429) throw new EadventistSyncError("RATE_LIMITED", "eAdventist says there were too many requests. Try again in an hour.");
    if (response.status === 401 || response.status === 403) {
      throw new EadventistSyncError("FETCH_FAILED", "eAdventist refused the sign-in, or the account lacks the role for this list.");
    }
    if (response.status !== 200) throw new EadventistSyncError("FETCH_FAILED", `eAdventist did not return the list (HTTP ${response.status}).`);
    text = await response.text();
  } catch (error) {
    if (error instanceof EadventistSyncError) throw error;
    // The underlying message can quote the request, so it is not passed on.
    throw new EadventistSyncError("FETCH_FAILED", "eAdventist could not be reached. Try again later.");
  }
  if (text.length > EADVENTIST_MAX_BYTES) throw new EadventistSyncError("FETCH_FAILED", "The answer from eAdventist was too large.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new EadventistSyncError("FETCH_FAILED", "The answer from eAdventist could not be read.");
  }
}

type Payload = { organizations: EadventistParseResult } | { officers: OfficerRecord[]; dropped: number };

function read(list: EadventistListName, body: unknown, readers: EadventistReaders): Payload {
  let payload: Payload;
  let size: number;
  try {
    if (list === "ORGANIZATIONS") {
      const organizations = readers.ORGANIZATIONS!(body);
      payload = { organizations };
      size = organizations.records.length;
    } else {
      const rows = readers.OFFICERS!(body);
      const officers = cleanOfficers(rows);
      payload = { officers, dropped: rows.length - officers.length };
      size = officers.length;
    }
  } catch {
    throw new EadventistSyncError("FETCH_FAILED", "The answer from eAdventist was not in the expected form.");
  }
  // An empty list would read as "remove everything", so it is never offered.
  if (size === 0) throw new EadventistSyncError("FETCH_FAILED", "eAdventist returned an empty list, so nothing was changed. Check the conference code and the account's role.");
  if (size > (list === "OFFICERS" ? EADVENTIST_MAX_ROWS * 20 : EADVENTIST_MAX_ROWS)) {
    throw new EadventistSyncError("FETCH_FAILED", "The list from eAdventist was larger than expected. Check the conference code.");
  }
  return payload;
}

/** Asks eAdventist for one list and holds it for review. Changes nothing in the directory. */
export async function fetchEadventistList(
  list: EadventistListName,
  actorUserId: string,
  options: { readers?: EadventistReaders; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<{ id: string }> {
  const readers = options.readers ?? eadventistReaders;
  const now = options.now ?? new Date();
  const reason = unavailableReason(list, readers);
  if (reason) throw new EadventistSyncError("NOT_AVAILABLE", reason);
  const prisma = getPrisma();
  // The request is recorded before it is made, under a lock, so two clicks can't pass the limit.
  const attempt = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`eadventist-fetch:${list}`}, 0))`;
    const recent = await tx.eadventistFetch.count({ where: { list, requestedAt: { gt: new Date(now.getTime() - HOUR) } } });
    if (recent >= EADVENTIST_REQUESTS_PER_HOUR) {
      throw new EadventistSyncError("RATE_LIMITED", `eAdventist allows ${EADVENTIST_REQUESTS_PER_HOUR} requests an hour for this list. Try again later.`);
    }
    return tx.eadventistFetch.create({ data: { list, requestedByUserId: actorUserId, requestedAt: now }, select: { id: true } });
  });
  try {
    const payload = read(list, await requestList(list, options.fetchImpl ?? fetch), readers);
    // The same lock as above, so two fetches finishing together leave one list waiting: the newest request's.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`eadventist-fetch:${list}`}, 0))`;
      const newer = await tx.eadventistFetch.count({ where: { list, status: { in: ["READY", "SAVED"] }, requestedAt: { gt: now } } });
      if (newer > 0) {
        await tx.eadventistFetch.update({ where: { id: attempt.id }, data: { status: "DISCARDED", closedAt: new Date() } });
        return;
      }
      await tx.eadventistFetch.updateMany({ where: { list, status: "READY" }, data: { status: "DISCARDED", payload: Prisma.DbNull, closedAt: now } });
      await tx.eadventistFetch.update({ where: { id: attempt.id }, data: { status: "READY", payload: payload as Prisma.InputJsonValue } });
    });
  } catch (error) {
    await prisma.eadventistFetch.update({ where: { id: attempt.id }, data: { status: "FAILED", closedAt: new Date() } });
    throw error;
  }
  await writeAuditLog({
    actorUserId,
    action: "EADVENTIST_LIST_FETCHED",
    entityType: "EadventistFetch",
    entityId: attempt.id,
    summary: `Fetched the eAdventist ${list === "OFFICERS" ? "officer" : "organization"} list for review.`,
    metadata: { list },
  });
  return { id: attempt.id };
}

const gone = () => new EadventistSyncError("GONE", "That list was already saved, discarded or replaced. Fetch it again.");

async function waitingList(client: Client, id: string) {
  await expireOldLists(client, new Date());
  const row = await client.eadventistFetch.findUnique({ where: { id }, select: { list: true, status: true, payload: true } });
  if (!row || row.status !== "READY" || !row.payload) throw gone();
  return { list: row.list, payload: row.payload as unknown as Payload };
}

/** Marks a waiting list used, inside the saving transaction. A second save finds nothing to claim. */
async function claim(tx: Client, id: string) {
  const claimed = await tx.eadventistFetch.updateMany({ where: { id, status: "READY" }, data: { status: "SAVED", payload: Prisma.DbNull, closedAt: new Date() } });
  if (claimed.count !== 1) throw gone();
}

async function planOfficers(client: Client, officers: OfficerRecord[]): Promise<OfficerPlan & { stored: number }> {
  const [organizations, stored] = await Promise.all([
    client.organization.findMany({ where: { eadventistId: { not: null }, type: { not: "CLUB" } }, select: { id: true, name: true, eadventistId: true } }),
    client.organizationOfficer.findMany({ select: { id: true, organizationId: true, position: true, name: true, email: true, mobile: true } }),
  ]);
  const plan = planOfficerSync(officers, organizations.map((row) => ({ ...row, eadventistId: row.eadventistId! })), stored);
  // Another conference's list (a wrong code) would otherwise read as "remove everyone".
  if (plan.counts.unmatched === officers.length) {
    throw new EadventistSyncError("NO_MATCH", "None of these officers belong to a church or school in the directory, so nothing would be saved. Check the conference code, and fetch churches and schools first.");
  }
  return { ...plan, stored: stored.length };
}

/** `version` names what was shown; saving a different plan is refused. */
export type SyncReview = { version: string } & (
  | { list: "ORGANIZATIONS"; preview: ImportPreview }
  | { list: "OFFICERS"; plan: OfficerPlan & { stored: number }; dropped: number }
);

const versionOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The rows in one fixed order, so the same plan always has the same version. */
const officerVersion = (plan: OfficerPlan) => versionOf(plan.changes.map((change) => JSON.stringify(change)).sort());

function requireSameVersion(expected: string, actual: string) {
  if (expected !== actual) {
    throw new EadventistSyncError("CHANGED", "The directory changed since you reviewed this list. Nothing was saved. Review it again.");
  }
}

/** What saving a waiting list would change. Writes nothing to the directory. */
export async function reviewEadventistList(id: string, choices: LinkChoices = {}): Promise<SyncReview> {
  const prisma = getPrisma();
  const { payload } = await waitingList(prisma, id);
  if ("organizations" in payload) {
    const preview = await previewEadventistRecords(payload.organizations, choices);
    return { list: "ORGANIZATIONS", preview, version: versionOf(preview) };
  }
  const plan = await planOfficers(prisma, payload.officers);
  return { list: "OFFICERS", plan, dropped: payload.dropped, version: officerVersion(plan) };
}

export async function saveEadventistList(id: string, actorUserId: string, version: string, choices: LinkChoices = {}): Promise<SyncReview> {
  const prisma = getPrisma();
  const { payload } = await waitingList(prisma, id);
  if ("organizations" in payload) {
    const preview = await commitEadventistRecords(payload.organizations, actorUserId, choices, {
      claim: (tx) => claim(tx, id),
      verify: (planned) => requireSameVersion(version, versionOf(planned)),
    });
    return { list: "ORGANIZATIONS", preview, version };
  }
  const plan = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"eadventist-officers"}, 0))`;
    await claim(tx, id);
    const next = await planOfficers(tx, payload.officers);
    requireSameVersion(version, officerVersion(next));
    const added = next.changes.filter((change) => change.action === "NEW");
    if (added.length) {
      await tx.organizationOfficer.createMany({
        data: added.map(({ organizationId, position, name, email, mobile }) => ({ organizationId, position, name, email, mobile })),
      });
    }
    for (const change of next.changes) {
      if (change.action !== "UPDATED") continue;
      const { position, name, email, mobile } = change;
      await tx.organizationOfficer.update({ where: { id: change.officerId! }, data: { position, name, email, mobile } });
    }
    const removed = next.changes.flatMap((change) => (change.action === "REMOVED" ? [change.officerId!] : []));
    if (removed.length) await tx.organizationOfficer.deleteMany({ where: { id: { in: removed } } });
    await writeAuditLog({
      actorUserId,
      action: "EADVENTIST_OFFICERS_SAVED",
      entityType: "EadventistFetch",
      entityId: id,
      summary: `Saved eAdventist officers: ${next.counts.new} new, ${next.counts.updated} updated, ${next.counts.removed} removed.`,
      metadata: { ...next.counts },
    }, tx);
    return next;
  }, { timeout: 60_000, maxWait: 10_000 });
  return { list: "OFFICERS", plan, dropped: payload.dropped, version };
}

export async function discardEadventistList(id: string, actorUserId: string) {
  const result = await getPrisma().eadventistFetch.updateMany({ where: { id, status: "READY" }, data: { status: "DISCARDED", payload: Prisma.DbNull, closedAt: new Date() } });
  if (result.count !== 1) throw gone();
  await writeAuditLog({ actorUserId, action: "EADVENTIST_LIST_DISCARDED", entityType: "EadventistFetch", entityId: id, summary: "Discarded a fetched eAdventist list without saving it." });
}

/** Officers on file for a page of directory rows. Office screens only; the caller has checked the role. */
export async function listDirectoryOfficers(organizationIds: readonly string[]) {
  const result = new Map<string, Array<{ id: string; position: string; name: string; email: string | null; mobile: string | null }>>();
  if (organizationIds.length === 0) return result;
  const rows = await getPrisma().organizationOfficer.findMany({
    where: { organizationId: { in: [...organizationIds] } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
    select: { id: true, organizationId: true, position: true, name: true, email: true, mobile: true },
  });
  for (const { organizationId, ...officer } of rows) result.set(organizationId, [...(result.get(organizationId) ?? []), officer]);
  return result;
}
