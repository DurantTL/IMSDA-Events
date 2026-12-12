import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  join(process.cwd(), "prisma/migrations/20270201000000_club_charge_refunds/migration.sql"),
  "utf8",
);

describe("club charge refunds migration (#2095)", () => {
  it("is additive: no drops or column type changes", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/ALTER COLUMN/i);
  });

  it("back-fills the counted attempt on charges already paid by card", () => {
    const backfill = sql.slice(sql.indexOf('UPDATE "ClubCharge"'));
    expect(backfill).toMatch(/SET "paidByAttemptId" = a\."id"/);
    expect(backfill).toMatch(/c\."status" = 'PAID'/);
    expect(backfill).toMatch(/a\."status" = 'SUCCEEDED'/);
    // Only the payment that was counted, never one held for staff review.
    expect(backfill).toMatch(/a\."failureCode" IS NULL/);
    expect(backfill).toMatch(/c\."paidByAttemptId" IS NULL/);
  });
});
