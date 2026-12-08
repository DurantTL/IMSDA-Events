"use client";

import { useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { familyContactStatusText } from "@/modules/youth-directory/family-contact-domain";
import type { FamilyChild } from "@/modules/youth-directory/family-contact";
import styles from "./youth-contact-choices.module.css";

/**
 * A family's own choice about direct contact from the conference youth director (#1685), on the account profile. Shown only
 * to an account that received a child's membership application link. Allowing or removing it never changes whether the
 * child is in the club or on the roster; it only says whether the youth director may contact the family directly.
 */
export function YouthContactChoices({ initialChildren }: { initialChildren: FamilyChild[] }) {
  const [children, setChildren] = useState(initialChildren);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function choose(child: FamilyChild, allow: boolean) {
    if (busyId) return;
    setBusyId(child.memberId);
    setMessage(null);
    try {
      const response = await submitJson("/api/attendee/youth-contact", { memberId: child.memberId, allow }, { method: "PATCH", init: { cache: "no-store" } });
      if (response.unavailable) throw new Error(unavailableMessage(response));
      const payload = response.body as { child?: FamilyChild; message?: string } | null;
      if (!response.ok || !payload?.child) throw new Error(payload?.message ?? "Your choice could not be saved.");
      const saved = payload.child;
      setChildren((current) => current.map((item) => (item.memberId === saved.memberId ? saved : item)));
      setMessage({ tone: "success", text: savedMessage(allow ? `The youth director may contact the family of ${saved.firstName} directly.` : `The youth director may not contact the family of ${saved.firstName} directly.`) });
    } catch (error) {
      setMessage({ tone: "error", text: notSavedMessage(error instanceof Error ? error.message : "Your choice could not be saved.") });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="youth-contact-heading" className="public-manage-contact-card">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">Club families</p>
        <h2 id="youth-contact-heading">Contact from the conference youth director</h2>
        <p>
          You can let the conference youth director contact your family directly about youth events and opportunities, or remove that at any time.
          Your child stays in the club either way.
        </p>
      </div>
      <ul className={styles.list}>
        {children.map((child) => {
          const agreed = child.directContact === "AGREED";
          return (
            <li className={styles.child} key={child.memberId}>
              <strong translate="no">{child.firstName} · {child.club}</strong>
              <p className={styles.status}>{familyContactStatusText(child.directContact)}</p>
              <div className={styles.actions}>
                <button aria-busy={busyId === child.memberId} className="secondary-button" disabled={busyId !== null} onClick={() => void choose(child, !agreed)} type="button">
                  {busyId === child.memberId ? "Saving…" : agreed ? `Remove direct contact for ${child.firstName}` : `Allow direct contact for ${child.firstName}`}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {message && <FormMessage tone={message.tone} message={message.text} />}
    </section>
  );
}
