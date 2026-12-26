-- Attendee groups (#89): capacity and eligibility settings per group type, a private-by-default flag,
-- keep-together and keep-apart rules, and the reason recorded when a rule is overridden. Additive only.
ALTER TABLE "AttendeeGroupType"
  ADD COLUMN "capacityHardLimit" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "eligibleAttendeeTypeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "minimumAge" INTEGER,
  ADD COLUMN "maximumAge" INTEGER,
  ADD COLUMN "keepRegistrationsTogether" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isPrivate" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "AttendeeGroupType" ADD CONSTRAINT "AttendeeGroupType_age_range_check" CHECK (
  ("minimumAge" IS NULL OR "minimumAge" BETWEEN 0 AND 130)
  AND ("maximumAge" IS NULL OR "maximumAge" BETWEEN 0 AND 130)
  AND ("minimumAge" IS NULL OR "maximumAge" IS NULL OR "minimumAge" <= "maximumAge")
);

ALTER TABLE "AttendeeGroupMembership"
  ADD COLUMN "overrideReason" TEXT,
  ADD COLUMN "overriddenKinds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "overriddenRuleKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "overrideAboutPersonIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TYPE "AttendeeGroupRuleKind" AS ENUM ('KEEP_TOGETHER', 'KEEP_APART');

CREATE TABLE "AttendeeGroupRule" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "groupTypeId" TEXT,
    "kind" "AttendeeGroupRuleKind" NOT NULL,
    "personAId" TEXT NOT NULL,
    "personBId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByUserId" TEXT NOT NULL,
    "removedAt" TIMESTAMP(3),
    "removedByUserId" TEXT,
    "copiedFromRuleId" TEXT,
    CONSTRAINT "AttendeeGroupRule_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AttendeeGroupRule" ADD CONSTRAINT "AttendeeGroupRule_two_people_check" CHECK ("personAId" <> "personBId");
CREATE INDEX "AttendeeGroupRule_eventId_idx" ON "AttendeeGroupRule"("eventId");
CREATE INDEX "AttendeeGroupRule_groupTypeId_idx" ON "AttendeeGroupRule"("groupTypeId");
-- One current rule for a pair of people in one place (one group type, or every group type).
CREATE UNIQUE INDEX "AttendeeGroupRule_live_pair_key" ON "AttendeeGroupRule"("eventId", (COALESCE("groupTypeId", '')), "personAId", "personBId") WHERE "removedAt" IS NULL;

ALTER TABLE "AttendeeGroupRule" ADD CONSTRAINT "AttendeeGroupRule_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroupRule" ADD CONSTRAINT "AttendeeGroupRule_groupTypeId_fkey" FOREIGN KEY ("groupTypeId") REFERENCES "AttendeeGroupType"("id") ON DELETE CASCADE ON UPDATE CASCADE;
