-- Emails that tell a person staff turned down, cancelled or returned their request, with the reason. Adds values only.
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'CLUB_FORM_DELETION_DECLINED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'CONFERENCE_CLUB_ORDER_CANCELLED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'ADVENTURER_REPORT_RETURNED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'LODGING_ROOMMATE_DECISION';
