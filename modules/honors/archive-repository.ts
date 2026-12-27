import "server-only";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { nameKey, type GridArchiveEntry } from "@/modules/honors/grid-import-domain";
import { actorAuditFields, MemberHonorError, type MemberHonorActor } from "@/modules/honors/member-honor-repository";

/**
 * A club's past-member archive (ADR 0025): names and honors only. Callers have
 * already checked for the club's own director or deputy. Audit rows carry
 * counts, never a name.
 */

async function audit(organizationId: string, actor: MemberHonorActor, action: string, summary: string, counts: Record<string, number>) {
  const who = actorAuditFields(actor);
  await writeAuditLog({ ...who.actorFields, action, entityType: "Organization", entityId: organizationId, summary, metadata: { organizationId, ...counts, ...who.metadata } });
}

/** For the roster check only, so "Last First" is caught too. */
const sortedName = (name: string) => nameKey(name).split(" ").sort().join(" ");

/** Adds names and honors, skipping what is already listed and anyone on this year's roster. */
export async function addToHonorArchive(organizationId: string, entries: readonly GridArchiveEntry[], actor: MemberHonorActor, now = new Date()) {
  const prisma = getPrisma();
  const honorIds = [...new Set(entries.flatMap((entry) => entry.honorIds))];
  if (await prisma.honor.count({ where: { id: { in: honorIds } } }) !== honorIds.length) {
    throw new MemberHonorError("HONOR_NOT_FOUND", "One of the honors could not be found. Check the spreadsheet again.");
  }
  const roster = await prisma.clubRosterMember.findMany({
    where: { organizationId, clubYear: clubYearFor(now), status: { not: "REMOVED" }, personId: { not: null } },
    select: { person: { select: { firstName: true, lastName: true } } },
  });
  const onRoster = new Set(roster.map((member) => sortedName(formatPersonName(member.person!))));
  let skippedOnRoster = 0;
  const rows = entries.flatMap((entry) => {
    const name = entry.name.replace(/\s+/g, " ").trim();
    const key = nameKey(name);
    if (!key) return [];
    if (onRoster.has(sortedName(name))) {
      skippedOnRoster += 1;
      return [];
    }
    return entry.honorIds.map((honorId) => ({ organizationId, name, nameKey: key, honorId }));
  });
  const { count } = await prisma.clubHonorArchiveEntry.createMany({ data: rows, skipDuplicates: true });
  if (count > 0) await audit(organizationId, actor, "CLUB_HONOR_ARCHIVE_ADDED", "Added honors to a club's past-member archive.", { honorCount: count });
  return { added: count, skippedOnRoster };
}

export type HonorArchivePerson = { nameKey: string; name: string; honors: string[] };

export async function listHonorArchive(organizationId: string): Promise<HonorArchivePerson[]> {
  const rows = await getPrisma().clubHonorArchiveEntry.findMany({
    where: { organizationId },
    orderBy: [{ nameKey: "asc" }, { honor: { name: "asc" } }],
    select: { name: true, nameKey: true, honor: { select: { name: true } } },
  });
  const people = new Map<string, HonorArchivePerson>();
  for (const row of rows) {
    const person = people.get(row.nameKey) ?? { nameKey: row.nameKey, name: row.name, honors: [] };
    person.honors.push(row.honor.name);
    people.set(row.nameKey, person);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Deletes one name, or with no name the whole archive. */
export async function deleteFromHonorArchive(organizationId: string, nameKey: string | null, actor: MemberHonorActor) {
  const { count } = await getPrisma().clubHonorArchiveEntry.deleteMany({ where: { organizationId, ...(nameKey === null ? {} : { nameKey }) } });
  if (count > 0) await audit(organizationId, actor, "CLUB_HONOR_ARCHIVE_DELETED", nameKey === null ? "Deleted a club's whole past-member archive." : "Deleted one name from a club's past-member archive.", { honorCount: count });
  return { deleted: count };
}
