-- Which kinds of club can register for a club event (#1517). Additive: one new defaulted column; safe to re-run.
-- Both kinds by default, so every existing event works as it did before.
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "clubKinds" "ClubKind"[] NOT NULL DEFAULT ARRAY['PATHFINDER', 'ADVENTURER']::"ClubKind"[];
