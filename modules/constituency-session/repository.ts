import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { formatPersonName } from "@/lib/person-name";
import { ConstituencyError } from "@/modules/constituency-session/access";
import {
  DelegateCsvError,
  nameKey,
  normalizeKey,
  parseDelegateCsv,
  planDelegateImport,
  previewRows,
  type DelegateFields,
  type DelegateForm,
  type DelegateRecord,
  type ExistingDelegate,
  type ImportPlan,
  type ParsedDelegateRow,
  type PreviewRow,
} from "@/modules/constituency-session/domain";

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;
type Tx = Prisma.TransactionClient;

const attempts = 4;
const CREATE_CHUNK = 500;
const UPDATE_CHUNK = 25;

/** Runs `work` serializable, and again when it loses a race (a serialization failure, or two writers for one email). */
export async function serializable<T>(work: (tx: Tx) => Promise<T>, timeout = 30_000): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await getPrisma().$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout });
    } catch (error) {
      const lostRace = isSerializationFailure(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002");
      if (attempt >= attempts || !lostRace) throw error;
      await pauseBeforeRetry(attempt);
    }
  }
}

export async function requireEvent(client: Client, eventId: string) {
  const event = await client.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) throw new ConstituencyError("That event could not be found.", "EVENT_NOT_FOUND", 404);
}

const recordSelect = {
  id: true,
  firstName: true,
  lastName: true,
  churchName: true,
  area: true,
  delegateType: true,
  email: true,
  alternateForId: true,
  organizationId: true,
  alternateFor: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ConstituencyDelegateSelect;

type RecordRow = Prisma.ConstituencyDelegateGetPayload<{ select: typeof recordSelect }>;

function toRecord(row: RecordRow): DelegateRecord {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    churchName: row.churchName,
    area: row.area,
    delegateType: row.delegateType,
    email: row.email,
    alternateForId: row.alternateForId,
    alternateForName: row.alternateFor ? formatPersonName(row.alternateFor) : null,
    churchLinked: row.organizationId !== null,
  };
}

/** Every delegate of the event. A list is a few hundred rows, so the page filters, sorts and pages them in memory. */
export async function listDelegates(eventId: string): Promise<DelegateRecord[]> {
  const rows = await getPrisma().constituencyDelegate.findMany({
    where: { eventId },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    select: recordSelect,
  });
  return rows.map(toRecord);
}

/** The delegate row for the edit form, or null. */
export async function findDelegate(eventId: string, delegateId: string): Promise<DelegateRecord | null> {
  const row = await getPrisma().constituencyDelegate.findFirst({ where: { id: delegateId, eventId }, select: recordSelect });
  return row ? toRecord(row) : null;
}

/** Church organizations by normalized name. A name two churches share links to neither: it is not guessed. */
async function churchIdsByName(client: Client): Promise<Map<string, string | null>> {
  const churches = await client.organization.findMany({ where: { type: "CHURCH", isActive: true }, select: { id: true, normalizedName: true } });
  const result = new Map<string, string | null>();
  for (const church of churches) result.set(church.normalizedName, result.has(church.normalizedName) ? null : church.id);
  return result;
}

function dataFor(fields: DelegateFields, churches: ReadonlyMap<string, string | null>) {
  const normalizedChurch = normalizeKey(fields.churchName);
  return {
    firstName: fields.firstName,
    lastName: fields.lastName,
    normalizedName: nameKey(fields.firstName, fields.lastName),
    churchName: fields.churchName,
    normalizedChurch,
    organizationId: churches.get(normalizedChurch) ?? null,
    area: fields.area,
    delegateType: fields.delegateType,
    email: fields.email,
  };
}

async function loadExisting(client: Client, eventId: string): Promise<ExistingDelegate[]> {
  const rows = await client.constituencyDelegate.findMany({
    where: { eventId },
    select: { id: true, firstName: true, lastName: true, churchName: true, area: true, delegateType: true, email: true, alternateForId: true },
  });
  return rows;
}

// ---------------------------------------------------------------------------------------------
// The CSV import: preview, then confirm
// ---------------------------------------------------------------------------------------------

function readFile(csv: string): { parsed: ParsedDelegateRow[] } {
  try {
    return { parsed: parseDelegateCsv(csv) };
  } catch (error) {
    if (error instanceof DelegateCsvError) throw new ConstituencyError(error.message, "INVALID_IMPORT", 400);
    throw error;
  }
}

export type ImportPreview = { counts: ImportPlan["counts"]; digest: string; rows: PreviewRow[] };

/** What importing this CSV would do. Reads only: nothing is saved. */
export async function previewDelegateImport(eventId: string, csv: string): Promise<ImportPreview> {
  const prisma = getPrisma();
  await requireEvent(prisma, eventId);
  const { parsed } = readFile(csv);
  const plan = planDelegateImport(parsed, await loadExisting(prisma, eventId));
  return { counts: plan.counts, digest: plan.digest, rows: previewRows(plan, parsed) };
}

/**
 * Saves what the preview showed: new delegates created, matched ones updated, the rest untouched. The file is read again inside
 * a serializable transaction and its digest must match the preview's, so a list that changed in between is refused rather than
 * quietly doing something other than what was previewed. The audit entry holds counts and the batch id, never a name.
 */
export async function confirmDelegateImport(eventId: string, actorUserId: string, input: { csv: string; digest: string }) {
  try {
    return await serializable(async (tx) => {
      await requireEvent(tx, eventId);
      const { parsed } = readFile(input.csv);
      const storedRows = await loadExisting(tx, eventId);
      const plan = planDelegateImport(parsed, storedRows);
      if (plan.digest !== input.digest) {
        throw new ConstituencyError("The list changed since you previewed it. Preview the file again before confirming.", "PREVIEW_CHANGED", 409);
      }
      const toWrite = plan.rows.filter((row) => (row.status === "NEW" || row.status === "UPDATED") && row.fields);
      if (toWrite.length === 0) throw new ConstituencyError("This file changes nothing: every delegate in it is already on the list as it is.", "NOTHING_TO_IMPORT", 409);

      const importBatchId = randomUUID();
      const churches = await churchIdsByName(tx);
      const idByLine = new Map<number, string>();
      for (const row of plan.rows) if (row.existingId) idByLine.set(row.line, row.existingId);
      const stored = new Map(storedRows.map((row) => [row.id, row]));

      // New rows go in a few statements, with ids made here so the second pass can link to them; updates are one each.
      const newRows = toWrite.filter((row) => row.status === "NEW");
      for (const row of newRows) idByLine.set(row.line, randomUUID());
      for (let from = 0; from < newRows.length; from += CREATE_CHUNK) {
        await tx.constituencyDelegate.createMany({
          data: newRows.slice(from, from + CREATE_CHUNK).map((row) => ({ id: idByLine.get(row.line)!, eventId, ...dataFor(row.fields!, churches), importBatchId })),
        });
      }
      const updates = toWrite.filter((row) => row.status === "UPDATED");
      for (let from = 0; from < updates.length; from += UPDATE_CHUNK) {
        await Promise.all(updates.slice(from, from + UPDATE_CHUNK).map((row) => tx.constituencyDelegate.update({
          where: { id: row.existingId! },
          data: { ...dataFor(row.fields!, churches), importBatchId, ...(row.fields!.delegateType !== "ALTERNATE" ? { alternateForId: null } : {}) },
        })));
      }
      // An alternate whose regular delegate is no longer a regular delegate of its church loses the link, as one edit by hand does.
      const stoodDown = updates
        .filter((row) => {
          const before = stored.get(row.existingId!);
          return before?.delegateType === "REGULAR" && (row.fields!.delegateType !== "REGULAR" || normalizeKey(row.fields!.churchName) !== normalizeKey(before.churchName));
        })
        .map((row) => row.existingId!);
      if (stoodDown.length > 0) await tx.constituencyDelegate.updateMany({ where: { eventId, alternateForId: { in: stoodDown } }, data: { alternateForId: null } });
      // A check-in seat pairing (standsInForId) must go the same way: the seat holder's regular delegate stopped being one, or the
      // alternate themselves stopped being an alternate or moved church.
      let clearedSeatPairings = 0;
      if (stoodDown.length > 0) clearedSeatPairings += (await tx.constituencyDelegate.updateMany({ where: { eventId, standsInForId: { in: stoodDown } }, data: { standsInForId: null } })).count;
      const alternatesChanged = updates
        .filter((row) => {
          const before = stored.get(row.existingId!);
          return before?.delegateType === "ALTERNATE" && (row.fields!.delegateType !== "ALTERNATE" || normalizeKey(row.fields!.churchName) !== normalizeKey(before.churchName));
        })
        .map((row) => row.existingId!);
      if (alternatesChanged.length > 0) clearedSeatPairings += (await tx.constituencyDelegate.updateMany({ where: { eventId, id: { in: alternatesChanged }, standsInForId: { not: null } }, data: { standsInForId: null } })).count;

      // Alternate-for links are set in a second pass, once every row of the file has an id: one statement per regular delegate.
      const linksByTarget = new Map<string, string[]>();
      for (const row of toWrite) {
        if (!row.alternateFor || row.fields?.delegateType !== "ALTERNATE") continue;
        const targetId = row.alternateFor.kind === "existing" ? row.alternateFor.id : idByLine.get(row.alternateFor.line);
        const ownId = idByLine.get(row.line);
        if (!targetId || !ownId || targetId === ownId) continue;
        linksByTarget.set(targetId, [...(linksByTarget.get(targetId) ?? []), ownId]);
      }
      for (const [targetId, ownIds] of linksByTarget) {
        await tx.constituencyDelegate.updateMany({ where: { id: { in: ownIds } }, data: { alternateForId: targetId } });
      }

      const result = {
        importBatchId,
        created: plan.counts.NEW,
        updated: plan.counts.UPDATED,
        unchanged: plan.counts.UNCHANGED,
        skipped: plan.counts.PROBLEM,
        clearedSeatPairings,
      };
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          action: "CONSTITUENCY_DELEGATES_IMPORTED",
          entityType: "ConstituencyDelegate",
          entityId: importBatchId,
          correlationId: randomUUID(),
          summary: `Imported the constituency session delegate list: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged, ${result.skipped} skipped.`,
          metadata: result,
        },
      });
      return result;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ConstituencyError("The list changed since you previewed it. Preview the file again before confirming.", "PREVIEW_CHANGED", 409);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// One delegate by hand
// ---------------------------------------------------------------------------------------------

/** The same person is the same email, or the same name and church when either row has no email (the import matches the same way). */
export async function assertNoSamePerson(tx: Tx, eventId: string, fields: DelegateFields, ownId: string | null) {
  const normalizedName = nameKey(fields.firstName, fields.lastName);
  const normalizedChurch = normalizeKey(fields.churchName);
  if (fields.email) {
    const sameEmail = await tx.constituencyDelegate.findFirst({ where: { eventId, email: fields.email, ...(ownId ? { id: { not: ownId } } : {}) }, select: { id: true } });
    if (sameEmail) throw new ConstituencyError("Another delegate on this list already has that email address.", "EMAIL_IN_USE", 409);
  }
  const sameName = await tx.constituencyDelegate.findFirst({
    where: {
      eventId,
      normalizedName,
      normalizedChurch,
      ...(ownId ? { id: { not: ownId } } : {}),
      ...(fields.email ? { email: null } : {}),
    },
    select: { id: true },
  });
  if (sameName) {
    throw new ConstituencyError(
      fields.email
        ? "A delegate with this name and church is already on the list without an email. Edit that row to add the email instead."
        : "A delegate with this name and church is already on the list. Add an email to tell the two apart.",
      "NAME_IN_USE",
      409,
    );
  }
}

async function checkAlternateFor(tx: Tx, eventId: string, form: DelegateForm, ownId: string | null): Promise<string | null> {
  if (!form.alternateForId) return null;
  if (form.alternateForId === ownId) throw new ConstituencyError("A delegate cannot stand in for themselves.", "INVALID_ALTERNATE", 400);
  const target = await tx.constituencyDelegate.findFirst({ where: { id: form.alternateForId, eventId }, select: { delegateType: true, normalizedChurch: true } });
  if (!target || target.delegateType !== "REGULAR" || target.normalizedChurch !== normalizeKey(form.churchName)) {
    throw new ConstituencyError("An alternate stands in for a regular delegate of the same church.", "INVALID_ALTERNATE", 400);
  }
  return form.alternateForId;
}

function fieldsOf(form: DelegateForm): DelegateFields {
  return { firstName: form.firstName, lastName: form.lastName, churchName: form.churchName, area: form.area, delegateType: form.delegateType, email: form.email || null };
}

export async function createDelegate(eventId: string, actorUserId: string, form: DelegateForm): Promise<{ id: string }> {
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    const fields = fieldsOf(form);
    await assertNoSamePerson(tx, eventId, fields, null);
    const alternateForId = await checkAlternateFor(tx, eventId, form, null);
    const created = await tx.constituencyDelegate.create({
      data: { eventId, ...dataFor(fields, await churchIdsByName(tx)), alternateForId },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_DELEGATE_ADDED", entityType: "ConstituencyDelegate", entityId: created.id, correlationId: randomUUID(), summary: "Added a delegate to the constituency session list.", metadata: { delegateId: created.id } },
    });
    return created;
  });
}

export async function updateDelegate(eventId: string, delegateId: string, actorUserId: string, form: DelegateForm): Promise<{ id: string; clearedAlternates: number }> {
  return serializable(async (tx) => {
    const current = await tx.constituencyDelegate.findFirst({ where: { id: delegateId, eventId }, select: { id: true, delegateType: true, normalizedChurch: true, standsInForId: true } });
    if (!current) throw new ConstituencyError("That delegate is not on this list.", "DELEGATE_NOT_FOUND", 404);
    const fields = fieldsOf(form);
    await assertNoSamePerson(tx, eventId, fields, delegateId);
    const alternateForId = await checkAlternateFor(tx, eventId, form, delegateId);
    await tx.constituencyDelegate.update({ where: { id: delegateId }, data: { ...dataFor(fields, await churchIdsByName(tx)), alternateForId } });
    // An alternate stands in for a regular delegate of the same church: when this one stops being that, the links to it are cleared.
    let clearedAlternates = 0;
    if (current.delegateType === "REGULAR" && (fields.delegateType !== "REGULAR" || current.normalizedChurch !== normalizeKey(fields.churchName))) {
      clearedAlternates = (await tx.constituencyDelegate.updateMany({ where: { eventId, alternateForId: delegateId }, data: { alternateForId: null } })).count;
    }
    // The same goes for a check-in seat pairing: seat holders of a delegate who stops being a same-church regular lose it, and so does
    // this row when it stops being an alternate or changes church.
    let clearedSeatPairings = 0;
    const stoppedBeingSeat = current.delegateType === "REGULAR" && (fields.delegateType !== "REGULAR" || current.normalizedChurch !== normalizeKey(fields.churchName));
    if (stoppedBeingSeat) clearedSeatPairings += (await tx.constituencyDelegate.updateMany({ where: { eventId, standsInForId: delegateId }, data: { standsInForId: null } })).count;
    if (current.standsInForId && (fields.delegateType !== "ALTERNATE" || current.normalizedChurch !== normalizeKey(fields.churchName))) {
      clearedSeatPairings += (await tx.constituencyDelegate.updateMany({ where: { eventId, id: delegateId, standsInForId: { not: null } }, data: { standsInForId: null } })).count;
    }
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_DELEGATE_UPDATED", entityType: "ConstituencyDelegate", entityId: delegateId, correlationId: randomUUID(), summary: "Changed a delegate on the constituency session list.", metadata: { delegateId, clearedAlternates, clearedSeatPairings } },
    });
    return { id: delegateId, clearedAlternates };
  });
}

export async function removeDelegate(eventId: string, delegateId: string, actorUserId: string): Promise<void> {
  await serializable(async (tx) => {
    const current = await tx.constituencyDelegate.findFirst({ where: { id: delegateId, eventId }, select: { id: true } });
    if (!current) throw new ConstituencyError("That delegate is not on this list.", "DELEGATE_NOT_FOUND", 404);
    await tx.constituencyDelegate.delete({ where: { id: delegateId } });
    await tx.auditLog.create({
      data: { eventId, actorUserId, action: "CONSTITUENCY_DELEGATE_REMOVED", entityType: "ConstituencyDelegate", entityId: delegateId, correlationId: randomUUID(), summary: "Removed a delegate from the constituency session list.", metadata: { delegateId } },
    });
  });
}

/** Records that the list was downloaded: who and how many rows, never the rows. Written before the file is sent. */
export async function auditDelegateExport(eventId: string, actorUserId: string, rowCount: number): Promise<void> {
  await getPrisma().auditLog.create({
    data: { eventId, actorUserId, action: "CONSTITUENCY_DELEGATES_EXPORTED", entityType: "ConstituencyDelegate", correlationId: randomUUID(), summary: `Downloaded the constituency session delegate list (${rowCount} rows).`, metadata: { rowCount } },
  });
}
