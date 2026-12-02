-- #2052: conference-issued certificates for whole-club awards reuse the club certificate record.
-- Additive only: one new value on the existing certificate kind enum; no table or row changes.

-- AlterEnum
ALTER TYPE "ClubCertificateKind" ADD VALUE 'CLUB_AWARD';
