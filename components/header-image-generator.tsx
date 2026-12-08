"use client";

import { useEffect, useId, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import type { EventAssetRecord } from "@/modules/events/asset-repository";
import { DEFAULT_OPTIONS, MAX_DESCRIPTION_LENGTH, MAX_OPTIONS, MIN_OPTIONS } from "@/modules/image-generation/house-style";
import type { HeaderGeneratorStatus, HeaderOption } from "@/modules/image-generation/header-images";
import styles from "./header-image-generator.module.css";

type Json = Record<string, unknown> & { message?: string };
const readJson = (response: Response) => response.json().catch(() => ({})) as Promise<Json>;

/**
 * "Generate header image" in the banner editor (#1913 part 2). It asks the server whether a key is set and shows nothing
 * when it is not. The server decides who may use it (event editors), the monthly cap and the house style; this asks and
 * shows. Options live only in this page until one is chosen; choosing saves it to the library and puts it in the draft,
 * and nothing is published until the page itself is.
 */
export function HeaderImageGenerator({
  eventId,
  onChoose,
}: {
  eventId: string;
  onChoose: (result: { assets: EventAssetRecord[]; asset: EventAssetRecord; altText: string }) => void;
}) {
  const [status, setStatus] = useState<HeaderGeneratorStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState("natural");
  const [count, setCount] = useState(DEFAULT_OPTIONS);
  const [busy, setBusy] = useState<"" | "make" | "save">("");
  const [options, setOptions] = useState<HeaderOption[]>([]);
  const [madeFor, setMadeFor] = useState({ description: "", preset: "natural" });
  const [error, setError] = useState("");
  const uid = useId();
  // A typed description (or options not yet chosen) is lost on leaving the page; the outer page guard only knows its own fields.
  useUnsavedChangesGuard(open && (description.trim() !== "" || options.length > 0), "The picture description or options have not been used. Leave and discard them?");

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/events/${eventId}/image-library/generate`, { cache: "no-store" })
      .then(async (response) => {
        const body = await readJson(response);
        if (!cancelled && response.ok && body.status) setStatus(body.status as HeaderGeneratorStatus);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [eventId]);

  // No key (or no access): the button is simply not there.
  if (!status?.available) return null;

  const enough = status.remaining >= count;

  async function generate() {
    setBusy("make");
    setError("");
    setOptions([]);
    try {
      const response = await fetch(`/api/events/${eventId}/image-library/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description, preset, count }),
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(body.message ?? "The pictures could not be made. Try again.");
      const usage = body.usage as { used: number; cap: number; remaining: number };
      setOptions(body.options as HeaderOption[]);
      setMadeFor({ description, preset });
      setStatus((current) => (current ? { ...current, ...usage } : current));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The pictures could not be made. Try again.");
      // The count may have moved (a failed request is given back), so ask again.
      fetch(`/api/events/${eventId}/image-library/generate`, { cache: "no-store" })
        .then(async (response) => { const body = await readJson(response); if (response.ok && body.status) setStatus(body.status as HeaderGeneratorStatus); })
        .catch(() => undefined);
    } finally {
      setBusy("");
    }
  }

  async function choose(option: HeaderOption) {
    setBusy("save");
    setError("");
    try {
      const imageBase64 = option.dataUrl.slice(option.dataUrl.indexOf(",") + 1);
      const saved = await fetch(`/api/events/${eventId}/image-library/generate/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: madeFor.description, preset: madeFor.preset, imageBase64 }),
      });
      const savedBody = await readJson(saved);
      if (!saved.ok) throw new Error(savedBody.message ?? "That picture could not be saved. Try again.");
      const used = await fetch(`/api/events/${eventId}/image-library/${savedBody.imageId as string}/use`, { method: "POST" });
      const usedBody = await readJson(used);
      if (!used.ok || !usedBody.asset) throw new Error(usedBody.message ?? "That picture could not be used. Try again.");
      onChoose({ assets: usedBody.assets as EventAssetRecord[], asset: usedBody.asset as EventAssetRecord, altText: savedBody.altText as string });
      setOptions([]);
      setDescription("");
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That picture could not be saved. Try again.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="form-stack">
      <div>
        <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          Generate header image
        </button>
      </div>
      {open && (
        <div className={styles.panel} role="group" aria-labelledby={`${uid}-title`} aria-busy={busy === "make" || undefined}>
          <h3 className={styles.title} id={`${uid}-title`}>Generate header image</h3>
          <label className={styles.field}>
            Describe the picture
            <textarea
              value={description}
              maxLength={MAX_DESCRIPTION_LENGTH}
              disabled={busy !== ""}
              aria-describedby={`${uid}-help`}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Pine forest at dawn, open Bible and lantern on a stump"
            />
            <small className={`field-help ${styles.help}`} id={`${uid}-help`}>
              Describe the scene only. The wide banner shape, soft light and the dark navy fade at the bottom are added for you. Do not type names, phone numbers or other personal details; what you type is sent to OpenAI and kept in the library.
            </small>
          </label>
          <fieldset className={styles.presets} disabled={busy !== ""}>
            <legend>Style</legend>
            {status.presets.map((entry) => (
              <label className={styles.preset} key={entry.id}>
                <input type="radio" name={`${uid}-preset`} value={entry.id} checked={preset === entry.id} onChange={() => setPreset(entry.id)} />
                <span><strong>{entry.label}</strong><small>{entry.help}</small></span>
              </label>
            ))}
          </fieldset>
          <label className={styles.field}>
            How many options
            <select value={count} disabled={busy !== ""} onChange={(event) => setCount(Number(event.target.value))}>
              {Array.from({ length: MAX_OPTIONS - MIN_OPTIONS + 1 }, (_, index) => MIN_OPTIONS + index).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <p className={styles.counter}>
            {status.used} of {status.cap} images used this month. Each option counts as one image.
            {!enough && " Not enough left for that many options."}
          </p>
          <div className={styles.actions}>
            <button type="button" className="primary-button" disabled={busy !== "" || !enough || description.trim() === ""} onClick={() => void generate()}>
              {busy === "make" ? "Making pictures…" : options.length > 0 ? "Make new options" : "Make pictures"}
            </button>
            <button type="button" className="secondary-button" disabled={busy !== ""} onClick={() => { setOpen(false); setOptions([]); setError(""); }}>
              Close
            </button>
          </div>
          {busy === "make" && <p className={styles.counter} role="status">This can take up to two minutes. Please wait.</p>}
          <FormMessage tone="error" message={error} alwaysMounted />
          {options.length > 0 && (
            <>
              <p className={styles.counter} role="status">Choose one. The others are thrown away. Nothing is published until you save and publish the page.</p>
              <ul className={styles.options}>
                {options.map((option, index) => (
                  <li className={styles.option} key={option.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className={styles.thumb} src={option.dataUrl} alt={`Option ${index + 1}: ${madeFor.description}`} />
                    <button type="button" className="primary-button" disabled={busy !== ""} onClick={() => void choose(option)}>
                      {busy === "save" ? "Saving…" : `Use option ${index + 1}`}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
