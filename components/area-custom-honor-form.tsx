"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CUSTOM_HONOR_NOTE } from "@/modules/honors/honor-labels";

/**
 * An Area Coordinator adds a custom honor (Caleb, 2026-12-14). It is catalog wide: every club can record it, it can be
 * printed on certificates, and it never goes on a patch order.
 */
export function AreaCustomHonorForm() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setSaving(true);
    setError("");
    setAdded("");
    try {
      const response = await fetch("/api/attendee/area-clubs/honors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: String(data.get("name") ?? ""), description: String(data.get("description") ?? "") }),
      });
      const result = await response.json().catch(() => ({})) as { honor?: { name: string }; message?: string };
      if (!response.ok || !result.honor) throw new Error(result.message ?? "The honor could not be added.");
      setAdded(result.honor.name);
      form.reset();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The honor could not be added.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="custom-honor-heading" className="panel">
      <h2 id="custom-honor-heading">Add a custom honor</h2>
      <p>{CUSTOM_HONOR_NOTE} Every club can record it once it is added.</p>
      <form className="form-stack" onSubmit={save}>
        <label>
          Honor name
          <input maxLength={120} name="name" required />
        </label>
        <label>
          Description (optional)
          <textarea maxLength={2000} name="description" rows={2} />
        </label>
        {error ? <div className="inline-notice error" role="alert">{error}</div> : null}
        {added ? <div className="inline-notice success" role="status">Added <span translate="no">{added}</span>.</div> : null}
        <div className="form-actions">
          <button className="primary-button" disabled={saving} type="submit">{saving ? "Adding…" : "Add custom honor"}</button>
        </div>
      </form>
    </section>
  );
}
