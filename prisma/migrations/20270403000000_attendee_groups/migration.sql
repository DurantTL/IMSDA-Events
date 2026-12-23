-- General attendee grouping (#89, first slice): group types, groups and hand-made memberships with history.
CREATE TABLE "AttendeeGroupType" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "defaultCapacity" INTEGER,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttendeeGroupType_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AttendeeGroup" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "groupTypeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "locationText" TEXT NOT NULL DEFAULT '',
    "leaderName" TEXT NOT NULL DEFAULT '',
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttendeeGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AttendeeGroupMembership" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "groupTypeId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "attendeeId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedByUserId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedByUserId" TEXT,
    CONSTRAINT "AttendeeGroupMembership_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AttendeeGroupType" ADD CONSTRAINT "AttendeeGroupType_defaultCapacity_check" CHECK ("defaultCapacity" IS NULL OR "defaultCapacity" > 0);
ALTER TABLE "AttendeeGroup" ADD CONSTRAINT "AttendeeGroup_capacity_check" CHECK ("capacity" > 0);

CREATE UNIQUE INDEX "AttendeeGroupType_id_eventId_key" ON "AttendeeGroupType"("id", "eventId");
CREATE INDEX "AttendeeGroupType_eventId_idx" ON "AttendeeGroupType"("eventId");
-- A removed type or group frees its name.
CREATE UNIQUE INDEX "AttendeeGroupType_live_name_key" ON "AttendeeGroupType"("eventId", "nameKey") WHERE "removedAt" IS NULL;
CREATE UNIQUE INDEX "AttendeeGroup_id_groupTypeId_key" ON "AttendeeGroup"("id", "groupTypeId");
CREATE INDEX "AttendeeGroup_eventId_idx" ON "AttendeeGroup"("eventId");
CREATE INDEX "AttendeeGroup_groupTypeId_idx" ON "AttendeeGroup"("groupTypeId");
CREATE UNIQUE INDEX "AttendeeGroup_live_name_key" ON "AttendeeGroup"("groupTypeId", "nameKey") WHERE "removedAt" IS NULL;
CREATE INDEX "AttendeeGroupMembership_eventId_idx" ON "AttendeeGroupMembership"("eventId");
CREATE INDEX "AttendeeGroupMembership_groupId_idx" ON "AttendeeGroupMembership"("groupId");
CREATE INDEX "AttendeeGroupMembership_attendeeId_idx" ON "AttendeeGroupMembership"("attendeeId");
-- At most one current group per type for each person.
CREATE UNIQUE INDEX "AttendeeGroupMembership_one_current_key" ON "AttendeeGroupMembership"("groupTypeId", "personId") WHERE "endedAt" IS NULL;

ALTER TABLE "AttendeeGroupType" ADD CONSTRAINT "AttendeeGroupType_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroup" ADD CONSTRAINT "AttendeeGroup_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroup" ADD CONSTRAINT "AttendeeGroup_groupTypeId_eventId_fkey" FOREIGN KEY ("groupTypeId", "eventId") REFERENCES "AttendeeGroupType"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroupMembership" ADD CONSTRAINT "AttendeeGroupMembership_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AttendeeGroupMembership" ADD CONSTRAINT "AttendeeGroupMembership_groupId_groupTypeId_fkey" FOREIGN KEY ("groupId", "groupTypeId") REFERENCES "AttendeeGroup"("id", "groupTypeId") ON DELETE CASCADE ON UPDATE CASCADE;
-- Removing an attendee from a registration keeps the history row.
ALTER TABLE "AttendeeGroupMembership" ADD CONSTRAINT "AttendeeGroupMembership_attendeeId_fkey" FOREIGN KEY ("attendeeId") REFERENCES "RegistrationAttendee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
