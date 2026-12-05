"use client";

import { Eye, EyeOff, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useConfirm } from "@/components/use-confirm";
import styles from "./club-made-form-extras.module.css";

const base = "/api/admin/club-forms/made-form-samples";

/** Hide, show and delete for one sample form (#2099), for system administrators. Forms clubs already started from it stay. */
export function SampleFormActions({ sampleId, name, isActive, children }: { sampleId: string; name: string; isActive: boolean; children?: ReactNode }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function run(request: () => Promise<Response>, failure: string) {
    setSaving(true);
    setError("");
    try {
      const response = await request();
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? failure);
        return;
      }
      router.refresh();
    } catch {
      setError(`${failure} Check your connection and try again.`);
    } finally {
      setSaving(false);
    }
  }

  const toggle = () => run(() => fetch(`${base}/${encodeURIComponent(sampleId)}/active`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active: !isActive }) }), "The sample could not be changed.");

  async function remove() {
    if (!(await askConfirm({
      title: `Delete the sample "${name}"`,
      body: <p>The sample is removed for every club. Forms clubs already started from it are their own and stay. This can&apos;t be undone.</p>,
      confirmLabel: "Delete sample",
      destructive: true,
    }))) return;
    await run(() => fetch(`${base}/${encodeURIComponent(sampleId)}`, { method: "DELETE" }), "The sample could not be deleted.");
  }

  return (
    <div className={styles.actions}>
      {confirmDialog}
      {children}
      <button className="secondary-button" disabled={saving} onClick={() => void toggle()} type="button">
        {isActive ? <EyeOff aria-hidden="true" size={13} /> : <Eye aria-hidden="true" size={13} />} {isActive ? "Hide" : "Show"}<span className="sr-only"> {name}</span>
      </button>
      <button className="secondary-button" disabled={saving} onClick={() => void remove()} type="button">
        <Trash2 aria-hidden="true" size={13} /> Delete<span className="sr-only"> {name}</span>
      </button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </div>
  );
}
