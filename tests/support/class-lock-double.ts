import { vi } from "vitest";

type OfferingRow = {
  id: string;
  span: string;
  sessionId?: string | null;
  locationId?: string | null;
  session?: { locationId: string | null } | null;
  capacity?: number;
  perClubLimit?: number | null;
  isActive?: boolean;
};

type Mock = { getMockImplementation(): ((...args: never[]) => unknown) | undefined };

/**
 * A `$queryRaw` double for a class pick save (#2071): the save locks the classes it changes and reads them again under the
 * lock. This answers that read from the rows the test's `honorOffering.findMany` mock serves (without counting a call to
 * it), so a save sees the classes it loaded; every other raw query resolves to no rows.
 */
export function classLockQuery(findOfferings: () => unknown) {
  return vi.fn(async (strings: TemplateStringsArray | string, ...values: unknown[]) => {
    const text = typeof strings === "string" ? strings : strings.join("?");
    if (!text.includes('FROM "HonorOffering" o')) return [];
    const ids = new Set(values.flatMap((value) => value && typeof value === "object" && "values" in value ? (value as { values: unknown[] }).values : [value]));
    const rows = ((await (findOfferings() as Mock).getMockImplementation()?.()) ?? []) as OfferingRow[];
    return rows.filter((row) => ids.has(row.id)).map((row) => ({
      id: row.id,
      capacity: row.capacity,
      perClubLimit: row.perClubLimit,
      span: row.span,
      sessionId: row.sessionId,
      isActive: row.isActive,
      siteId: row.span === "ALL_SESSIONS" ? row.locationId ?? null : row.session?.locationId ?? null,
    }));
  });
}
