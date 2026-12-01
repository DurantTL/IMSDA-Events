-- #2080: a coach on several teams of one club counts and pays once per event,
-- on the team registered first. Their row on a later team keeps showing on that
-- team's roster but is not counted: no seat, no charge, no check-in entry.
-- Additive only: every existing row stays counted.

-- AlterTable
ALTER TABLE "RegistrationAttendee" ADD COLUMN "countsForEvent" BOOLEAN NOT NULL DEFAULT true;

-- AlterEnum: the ledger entry written when a shared coach's charge moves between teams.
ALTER TYPE "RegistrationLedgerSourceType" ADD VALUE 'SHARED_COACH_SEAT';
