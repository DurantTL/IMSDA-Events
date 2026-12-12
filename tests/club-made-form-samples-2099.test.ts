import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseMadeFormInput } from "@/modules/club-made-forms/domain";

/**
 * #2099: the three starter samples are inserted by the migration as text. Parsing that text through the same rules a
 * club's own form must pass keeps the SQL from drifting away from them. Synthetic data only.
 */
const sql = readFileSync(join(process.cwd(), "prisma/migrations/20270200700000_club_made_form_samples/migration.sql"), "utf8");
const rows = [...sql.matchAll(/\('([a-z_]+)', '([^']*)', '([^']*)', \$q\$([\s\S]*?)\$q\$::jsonb, true, (\d+), CURRENT_TIMESTAMP\)/g)].map((match) => ({
  id: match[1], name: match[2], note: match[3], questions: JSON.parse(match[4]) as unknown,
}));

describe("starter sample forms in the migration (#2099)", () => {
  it("inserts the three named samples", () => {
    expect(rows.map((row) => row.name)).toEqual(["Camp-out sign-up", "Shirt sizes", "Parent driver sign-up"]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
  });

  it.each(rows.map((row) => [row.name, row] as const))("%s passes the club-made form rules", (_name, row) => {
    const parsed = parseMadeFormInput({ name: row.name, note: row.note, questions: row.questions });
    expect(parsed.questions.length).toBeGreaterThan(0);
    // The stored questions are already in the canonical shape: parsing changes nothing.
    expect(parsed.questions).toEqual(row.questions);
  });

  it("adds the reply-alert column and the email key without touching other tables", () => {
    expect(sql).toContain('ALTER TABLE "ClubMadeForm" ADD COLUMN "replyAlertEmails" TEXT[] DEFAULT ARRAY[]::TEXT[]');
    expect(sql).toContain("ALTER TYPE \"MessageTemplateKey\" ADD VALUE 'CLUB_MADE_FORM_REPLY'");
    expect(sql).not.toMatch(/DROP |DELETE FROM|UPDATE "/);
  });
});
