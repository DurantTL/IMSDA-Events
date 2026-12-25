-- Session sign-up from the private registration page (#207). Additive: two new tables, one index, a function and two triggers.
CREATE TABLE "EventSessionSignupSetting" (
    "eventId" TEXT NOT NULL,
    "isOpen" BOOLEAN NOT NULL DEFAULT false,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EventSessionSignupSetting_pkey" PRIMARY KEY ("eventId")
);

CREATE TABLE "EventSessionSignup" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "attendeeId" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EventSessionSignup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EventSessionOccurrence_id_eventId_key" ON "EventSessionOccurrence"("id", "eventId");
CREATE UNIQUE INDEX "EventSessionSignup_occurrenceId_attendeeId_key" ON "EventSessionSignup"("occurrenceId", "attendeeId");
CREATE INDEX "EventSessionSignup_eventId_idx" ON "EventSessionSignup"("eventId");
CREATE INDEX "EventSessionSignup_registrationId_idx" ON "EventSessionSignup"("registrationId");
CREATE INDEX "EventSessionSignup_attendeeId_idx" ON "EventSessionSignup"("attendeeId");

ALTER TABLE "EventSessionSignupSetting" ADD CONSTRAINT "EventSessionSignupSetting_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionSignup" ADD CONSTRAINT "EventSessionSignup_occurrenceId_eventId_fkey" FOREIGN KEY ("occurrenceId", "eventId") REFERENCES "EventSessionOccurrence"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionSignup" ADD CONSTRAINT "EventSessionSignup_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSessionSignup" ADD CONSTRAINT "EventSessionSignup_attendeeId_fkey" FOREIGN KEY ("attendeeId") REFERENCES "RegistrationAttendee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A sign-up belongs to a person on an active registration. These keep that true for every flow that changes either.
-- Removes sign-ups and writes one history entry for each.
CREATE FUNCTION "event_session_signup_drop"(of_registration TEXT, of_attendee TEXT, reason TEXT) RETURNS void AS $$
  WITH removed AS (
      DELETE FROM "EventSessionSignup" WHERE "registrationId" = of_registration OR "attendeeId" = of_attendee RETURNING *
    )
    INSERT INTO "AuditLog" ("id", "eventId", "action", "entityType", "entityId", "correlationId", "summary", "metadata")
    SELECT gen_random_uuid()::text, "eventId", 'EVENT_SESSION_SIGNUP_REMOVED', 'EventSessionSignup', "id", gen_random_uuid()::text,
      reason, jsonb_build_object('occurrenceId', "occurrenceId", 'registrationId', "registrationId", 'attendeeId', "attendeeId")
    FROM removed;
$$ LANGUAGE sql;

CREATE FUNCTION "event_session_signup_registration_status"() RETURNS trigger AS $$
BEGIN
  IF NEW."status" NOT IN ('SUBMITTED', 'CONFIRMED') THEN
    PERFORM "event_session_signup_drop"(NEW."id", NULL, 'Removed a session sign-up: the registration is no longer active.');
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EventSessionSignup_registration_status"
AFTER UPDATE OF "status" ON "Registration"
FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status")
EXECUTE FUNCTION "event_session_signup_registration_status"();

-- A different person in the row (substitution) loses the sign-ups. The same person moved to another registration
-- (club transfer) keeps them, if that registration is active.
CREATE FUNCTION "event_session_signup_attendee_change"() RETURNS trigger AS $$
BEGIN
  -- The app names the row when a corrected name only gave the same human a new Person record.
  IF NEW."personId" IS DISTINCT FROM OLD."personId" AND current_setting('event_sessions.same_person_attendee', true) IS DISTINCT FROM NEW."id" THEN
    PERFORM "event_session_signup_drop"(NULL, NEW."id", 'Removed a session sign-up: another person took the place.');
  ELSIF NEW."registrationId" IS DISTINCT FROM OLD."registrationId" THEN
    IF EXISTS (SELECT 1 FROM "Registration" WHERE "id" = NEW."registrationId" AND "status" IN ('SUBMITTED', 'CONFIRMED')) THEN
      UPDATE "EventSessionSignup" SET "registrationId" = NEW."registrationId" WHERE "attendeeId" = NEW."id";
    ELSE
      PERFORM "event_session_signup_drop"(NULL, NEW."id", 'Removed a session sign-up: the new registration is not active.');
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EventSessionSignup_attendee_change"
AFTER UPDATE OF "personId", "registrationId" ON "RegistrationAttendee"
FOR EACH ROW EXECUTE FUNCTION "event_session_signup_attendee_change"();
