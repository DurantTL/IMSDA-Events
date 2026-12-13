-- Health record retention periods a system administrator can edit (#2139). One conference-wide row, seeded with the values
-- the code has used (see modules/health-records/snapshot-retention.ts). Existing sealed copies keep their stored expiry;
-- a change applies to copies sealed afterwards. No health data and no personal data in this table.

CREATE TABLE "HealthRetentionSettings" (
  "id" TEXT NOT NULL DEFAULT 'health-retention',
  "minorKeepUntilAge" INTEGER NOT NULL DEFAULT 26,
  "adultYearsAfterEvent" INTEGER NOT NULL DEFAULT 5,
  "graceDays" INTEGER NOT NULL DEFAULT 90,
  "campStaffYearsAfterLeaving" INTEGER NOT NULL DEFAULT 7,
  "incidentMinorKeepUntilAge" INTEGER NOT NULL DEFAULT 31,
  "settledClaimYearsAfterSettlement" INTEGER NOT NULL DEFAULT 7,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedByUserId" TEXT,
  CONSTRAINT "HealthRetentionSettings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "HealthRetentionSettings" ("id") VALUES ('health-retention') ON CONFLICT ("id") DO NOTHING;
