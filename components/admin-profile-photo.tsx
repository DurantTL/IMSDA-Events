"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";
import styles from "./profile-photo-card.module.css";

/**
 * A system administrator's view of a staff member's or registration account's profile photo, with the one action allowed on it: removing an
 * inappropriate photo (#1640). The removal is logged and the person is told on their own profile page.
 */
export function AdminProfilePhoto({ userId, version, displayName, account = false }: { userId: string; version: number; displayName: string; account?: boolean }) {
  // An account's own photo, the one it may show to other members, has its own route and its own heading.
  const address = account ? `/api/member-photos/account/${encodeURIComponent(userId)}` : `/api/profile-photos/${encodeURIComponent(userId)}`;
  const heading = account ? "Registration account photo" : "Profile photo";
  const headingId = account ? "admin-account-photo-heading" : "admin-profile-photo-heading";
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    const confirmed = await confirm({
      title: `Remove ${displayName}'s ${heading.toLowerCase()}`,
      body: "The stored photo is deleted and the person is told on their profile page that a staff member removed it. The removal is recorded.",
      confirmLabel: "Remove photo",
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(address, { method: "DELETE" });
      if (!response.ok) throw new Error("The photo could not be removed. Please try again.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The photo could not be removed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={headingId} className={`panel ${styles.card}`}>
      <h2 id={headingId}>{heading}</h2>
      <div className={styles.row}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a signed-in route, not a static asset */}
        <img alt="" className={styles.photo} height={96} src={`${address}?size=full&v=${version}`} width={96} />
        <div className={styles.actions}>
          <button aria-busy={busy} className="secondary-button" disabled={busy} onClick={() => { void remove(); }} type="button">
            <Trash2 aria-hidden="true" size={16} />
            {busy ? "Removing…" : "Remove photo"}
          </button>
        </div>
      </div>
      <p className={`field-help ${styles.help}`}>Only remove a photo that is not appropriate. The person can add a different one.</p>
      <div role="alert">{error && <p className="form-error">{error}</p>}</div>
      {confirmDialog}
    </section>
  );
}
