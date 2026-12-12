-- #2099: sample club-made forms the conference offers every club, and the reply-alert address list on a form.
-- Additive: one new table with three starter samples, one new column that defaults to an empty list, and one new email
-- template key. No existing row changes, and no form emails anyone until a director lists an address.

-- AlterEnum
ALTER TYPE "MessageTemplateKey" ADD VALUE 'CLUB_MADE_FORM_REPLY';

-- AlterTable
ALTER TABLE "ClubMadeForm" ADD COLUMN "replyAlertEmails" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "ClubMadeFormSample" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "questions" JSONB NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByUserId" TEXT,

    CONSTRAINT "ClubMadeFormSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubMadeFormSample_isActive_sortOrder_idx" ON "ClubMadeFormSample"("isActive", "sortOrder");

-- Starter samples. The questions are checked against the form rules by tests/club-made-form-samples-2099.test.ts.
INSERT INTO "ClubMadeFormSample" ("id", "name", "note", "questions", "isActive", "sortOrder", "updatedAt") VALUES
  ('clubmadesample_campout', 'Camp-out sign-up', 'Tell us if your family is coming so we can plan the camp-out. Bring any fee to the next club meeting.', $q$[{"label": "Will your child come to the camp-out?", "type": "YES_NO", "required": true, "options": []}, {"label": "Which nights will your child stay?", "type": "PICK_SEVERAL", "required": false, "options": ["Friday night", "Saturday night"]}, {"label": "How many adults from your family are coming?", "type": "NUMBER", "required": false, "options": []}, {"label": "Anything else we should know about your plans?", "type": "PARAGRAPH", "required": false, "options": []}]$q$::jsonb, true, 10, CURRENT_TIMESTAMP),
  ('clubmadesample_shirts', 'Shirt sizes', 'Choose a size so we can order club shirts for everyone.', $q$[{"label": "Shirt size", "type": "PICK_ONE", "required": true, "options": ["Youth small", "Youth medium", "Youth large", "Adult small", "Adult medium", "Adult large", "Adult extra large"]}, {"label": "Would you like an extra shirt for a family member?", "type": "YES_NO", "required": false, "options": []}]$q$::jsonb, true, 20, CURRENT_TIMESTAMP),
  ('clubmadesample_drivers', 'Parent driver sign-up', 'Thank you for offering to help with rides. Tell us what you can do for this trip.', $q$[{"label": "Can you drive for this trip?", "type": "YES_NO", "required": true, "options": []}, {"label": "How many passengers can you take, not counting yourself?", "type": "NUMBER", "required": false, "options": []}, {"label": "Which days can you drive?", "type": "SHORT_TEXT", "required": false, "options": []}]$q$::jsonb, true, 30, CURRENT_TIMESTAMP);
