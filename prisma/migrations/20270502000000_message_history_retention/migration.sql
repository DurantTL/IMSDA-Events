-- #179: message history is deleted after one year. A stored attachment may now be deleted by the retention step
-- (which says so for its own transaction) once no message, invoice document or registration PDF holds it. Every other delete and every
-- rewrite is refused as before.
CREATE OR REPLACE FUNCTION "MessageAttachment_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 AND OLD."eventId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Event" WHERE "id" = OLD."eventId") THEN
      RETURN OLD;
    END IF;
    IF current_setting('imsda.message_retention', true) = 'on'
      AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" WHERE "attachmentId" = OLD."id")
      AND NOT EXISTS (SELECT 1 FROM "InvoiceVersionDocument" WHERE "attachmentId" = OLD."id")
      AND NOT EXISTS (SELECT 1 FROM "RegistrationPdfDocument" WHERE "attachmentId" = OLD."id") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'A message attachment is never deleted.' USING ERRCODE = '23001';
  END IF;
  RAISE EXCEPTION 'A message attachment is not rewritten.' USING ERRCODE = '23001';
END;
$$ LANGUAGE plpgsql;
