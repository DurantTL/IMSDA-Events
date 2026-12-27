-- Opt-in to show an account's own profile photo to other members. Off for every existing account.
ALTER TABLE "AttendeeAccount" ADD COLUMN "showPhotoToMembers" BOOLEAN NOT NULL DEFAULT false;
