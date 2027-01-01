-- Emails that tell a person staff cancelled their order or removed them from a waitlist, with the reason. Adds values only.
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'MERCHANDISE_ORDER_CANCELLED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'DAY_PASS_ORDER_CANCELLED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'MEAL_ORDER_CANCELLED';
ALTER TYPE "MessageTemplateKey" ADD VALUE IF NOT EXISTS 'LODGING_WAITLIST_REMOVED';
