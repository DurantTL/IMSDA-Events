-- Registrants choosing their own group (#2444). A null "startedByUserId" means the registrant chose the group.
ALTER TABLE "AttendeeGroupType" ADD COLUMN "selfChoice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AttendeeGroupMembership" ALTER COLUMN "startedByUserId" DROP NOT NULL;
ALTER TABLE "AttendeeGroupMembership" ADD COLUMN "endedByRegistrantChoice" BOOLEAN NOT NULL DEFAULT false;
