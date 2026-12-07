import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(join(process.cwd(), "prisma/migrations/20270201100000_club_form_fees/migration.sql"), "utf8");

describe("club form fees migration (#2100)", () => {
  it("is additive: no drops, no column type changes and no NOT NULL column without a default", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/ALTER COLUMN/i);
    expect(sql).not.toMatch(/NOT NULL/i);
  });

  it("adds the fee, the amount owed and one charge per reply", () => {
    expect(sql).toMatch(/ALTER TABLE "ClubMadeForm" ADD COLUMN "fee" JSONB;/);
    expect(sql).toMatch(/ALTER TABLE "ClubMadeFormReply" ADD COLUMN "feeCents" INTEGER;/);
    expect(sql).toMatch(/ALTER TABLE "ClubCharge" ADD COLUMN "formReplyId" TEXT;/);
    expect(sql).toMatch(/ALTER TABLE "ClubMadeFormReply" ADD COLUMN "cardClosedByTickAt" TIMESTAMP\(3\);/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "ClubCharge_formReplyId_key"/);
    expect(sql).toMatch(/ON DELETE SET NULL/);
  });
});
