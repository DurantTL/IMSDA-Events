/**
 * Direct eAdventist sync (#246), the parts with no database or network: what a
 * fetched list becomes, and what saving officers would change.
 *
 * eAdventist does not publish its field names, so the two readers that turn its
 * answer into our records are not written yet. Until a reader is set, its list
 * cannot be fetched. `npm run eadventist:check` reports the field names.
 */
import type { EadventistParseResult } from "@/modules/organizations/eadventist-import";

export type EadventistListName = "ORGANIZATIONS" | "OFFICERS";

/** An officer as a reader hands it on. `eadventistId` is the church's or school's. */
export type OfficerRecord = {
  eadventistId: string;
  position: string;
  name: string;
  email: string | null;
  mobile: string | null;
};

export type EadventistReaders = {
  ORGANIZATIONS: ((body: unknown) => EadventistParseResult) | null;
  OFFICERS: ((body: unknown) => OfficerRecord[]) | null;
};

/** Set each one once the real field names are known. */
export const eadventistReaders: EadventistReaders = { ORGANIZATIONS: null, OFFICERS: null };

export const EADVENTIST_PATHS: Record<EadventistListName, string> = {
  ORGANIZATIONS: "/web_services/organizations.json",
  OFFICERS: "/web_services/v2/connect_officers",
};

/** eAdventist allows 4 requests an hour for each list. */
export const EADVENTIST_REQUESTS_PER_HOUR = 4;

export type StoredOfficer = Omit<OfficerRecord, "eadventistId"> & { id: string; organizationId: string };

export type OfficerChange = {
  action: "NEW" | "UPDATED" | "REMOVED";
  organizationId: string;
  organizationName: string;
  position: string;
  name: string;
  email: string | null;
  mobile: string | null;
  /** The stored row an update or removal applies to. */
  officerId: string | null;
};

export type OfficerPlan = {
  changes: OfficerChange[];
  counts: { new: number; updated: number; removed: number; unchanged: number; unmatched: number };
};

// Control characters (a NUL among them, which the database refuses) become spaces.
const clean = (value: string | null | undefined, max: number) => (value ?? "").normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Tidies what a reader returned; a row with no church, position or name is dropped. */
export function cleanOfficers(records: OfficerRecord[]): OfficerRecord[] {
  return records.flatMap((record) => {
    const tidy = {
      eadventistId: clean(record.eadventistId, 40),
      position: clean(record.position, 100),
      name: clean(record.name, 200),
      email: clean(record.email, 320) || null,
      mobile: clean(record.mobile, 40) || null,
    };
    return tidy.eadventistId && tidy.position && tidy.name ? [tidy] : [];
  });
}

const officerKey = (organizationId: string, position: string, name: string) =>
  [organizationId, position.toLocaleLowerCase("en-US"), name.toLocaleLowerCase("en-US")].join("\u0000");

/**
 * What saving the full officer list would do. An officer is the same one when
 * the church, position and name match; a different email or mobile updates it.
 * A stored officer the list no longer has is removed. Officers of a church that
 * isn't in the directory are counted and left out.
 */
export function planOfficerSync(
  incoming: OfficerRecord[],
  organizations: ReadonlyArray<{ id: string; name: string; eadventistId: string }>,
  stored: ReadonlyArray<StoredOfficer>,
): OfficerPlan {
  const byEadventistId = new Map(organizations.map((organization) => [organization.eadventistId, organization]));
  const names = new Map(organizations.map((organization) => [organization.id, organization.name]));
  const remaining = new Map<string, StoredOfficer[]>();
  for (const officer of stored) {
    const key = officerKey(officer.organizationId, officer.position, officer.name);
    remaining.set(key, [...(remaining.get(key) ?? []), officer]);
  }
  const changes: OfficerChange[] = [];
  const counts = { new: 0, updated: 0, removed: 0, unchanged: 0, unmatched: 0 };
  const seen = new Set<string>();
  for (const record of incoming) {
    const organization = byEadventistId.get(record.eadventistId);
    if (!organization) { counts.unmatched += 1; continue; }
    const key = officerKey(organization.id, record.position, record.name);
    if (seen.has(key)) continue;
    seen.add(key);
    const match = remaining.get(key)?.shift();
    const base = { organizationId: organization.id, organizationName: organization.name, position: record.position, name: record.name, email: record.email, mobile: record.mobile };
    if (!match) {
      counts.new += 1;
      changes.push({ ...base, action: "NEW", officerId: null });
    } else if (match.email !== record.email || match.mobile !== record.mobile || match.name !== record.name || match.position !== record.position) {
      counts.updated += 1;
      changes.push({ ...base, action: "UPDATED", officerId: match.id });
    } else {
      counts.unchanged += 1;
    }
  }
  for (const leftovers of remaining.values()) {
    for (const officer of leftovers) {
      counts.removed += 1;
      changes.push({
        action: "REMOVED", officerId: officer.id, organizationId: officer.organizationId,
        organizationName: names.get(officer.organizationId) ?? "Organization no longer linked to eAdventist",
        position: officer.position, name: officer.name, email: officer.email, mobile: officer.mobile,
      });
    }
  }
  changes.sort((a, b) => a.organizationName.localeCompare(b.organizationName) || a.position.localeCompare(b.position) || a.name.localeCompare(b.name));
  return { changes, counts };
}
