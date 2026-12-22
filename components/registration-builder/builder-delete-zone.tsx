// "Delete this form": only for a form nothing was built on; the server says why when it must stay.
import { Trash2 } from "lucide-react";
import { DangerZone, DangerZoneItem } from "@/components/danger-zone";
import { useBuilder } from "./builder-context";

export function BuilderDeleteZone() {
  const { selectedForm, busy, deleteForm, information } = useBuilder();
  if (!selectedForm || information) return null;
  return (
    <DangerZone className="builder-danger-zone" heading="Delete this form">
      <DangerZoneItem title="Delete an unused form">
        <p>For a form added by mistake. A published form is withdrawn first, and a form with registrations or saved drafts can&apos;t be deleted.</p>
        <button className="secondary-button danger-outline-button" type="button" disabled={busy !== null} onClick={deleteForm}><Trash2 size={15} aria-hidden="true" /> Delete {selectedForm.name}…</button>
      </DangerZoneItem>
    </DangerZone>
  );
}
