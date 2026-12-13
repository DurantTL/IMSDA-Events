-- Lifting a legal hold records the name of the person who gave legal approval (#2140). Free text typed at lift time; holds
-- already lifted keep it empty. No health data in this column.
ALTER TABLE "HealthSnapshotHold" ADD COLUMN "liftApprovedBy" TEXT;
