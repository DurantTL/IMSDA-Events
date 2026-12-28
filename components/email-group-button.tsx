"use client";

import { useState } from "react";
import { Mail } from "lucide-react";
import { SelectedAudienceDialog } from "@/components/selected-audience-dialog";

/** A group email starts as an announcement staff write themselves; the group's name is never put into it for them. */
const EMAIL_DRAFT = { templateKey: "EVENT_ANNOUNCEMENT", title: "", body: "" } as const;

/**
 * Opens the selected-registrations review for an attendee group (#89). Only the group's id goes to the server, which
 * reads its current members when the review opens and again when it is sent. Nothing sends until staff confirm.
 */
export function EmailGroupButton({ eventId, attendeeGroupId }: { eventId: string; attendeeGroupId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="secondary-button" onClick={() => setOpen(true)} type="button">
        <Mail aria-hidden="true" size={15} /> Email this group
      </button>
      {open && <SelectedAudienceDialog attendeeGroupId={attendeeGroupId} eventId={eventId} initialDraft={EMAIL_DRAFT} onClose={() => setOpen(false)} />}
    </>
  );
}
