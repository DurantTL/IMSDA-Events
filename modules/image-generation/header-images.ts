import "server-only";

import { logWarn } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { addGeneratedImageToLibrary, ImageLibraryError } from "@/modules/events/image-library";
import { getImageGenerationAdapter, ImageGenerationError, OPENAI_IMAGE_MODEL } from "@/modules/image-generation/adapter";
import { finishHeaderImage } from "@/modules/image-generation/finish";
import {
  buildHeaderPrompt,
  checkDescription,
  clampOptionCount,
  HEADER_HEIGHT,
  HEADER_WIDTH,
  isStylePresetId,
  STYLE_PRESETS,
  type StylePresetId,
} from "@/modules/image-generation/house-style";
import { isOpenAiKeyConfigured, readOpenAiKey } from "@/modules/image-generation/key-settings";
import { reserveScopedImages, settleScopeReservation } from "@/modules/image-generation/scope-limits";
import { getUsage, refundImages, reserveImages, type UsageSnapshot } from "@/modules/image-generation/usage";
import sharp from "sharp";

/**
 * The AI header image generator (#1913 part 2). Event editors type a short description; this adds the house style,
 * counts the images against the monthly cap, asks the provider, finishes each picture to exactly 1920 x 800 with the
 * navy fade, and hands the options back. Options are not stored. Only the one staff choose is saved to the shared
 * library (with its prompt and author), and nothing is published by either step.
 */

export class HeaderImageError extends Error {
  constructor(
    public readonly code: "NOT_CONFIGURED" | "INVALID_REQUEST" | "CAP_REACHED" | "GENERATION_FAILED" | "INVALID_IMAGE",
    message: string,
  ) {
    super(message);
    this.name = "HeaderImageError";
  }
}

const MAX_CHOSEN_BYTES = 6 * 1024 * 1024;

export type HeaderGeneratorStatus = {
  available: boolean;
  used: number;
  cap: number;
  remaining: number;
  presets: Array<{ id: StylePresetId; label: string; help: string }>;
};

/** What the editor needs to decide whether to show the button. The key itself is never part of it. */
export async function getHeaderGeneratorStatus(now = new Date()): Promise<HeaderGeneratorStatus> {
  const available = await isOpenAiKeyConfigured();
  const usage: UsageSnapshot = await getUsage(now);
  return {
    available,
    used: usage.used,
    cap: usage.cap,
    remaining: Math.max(0, usage.cap - usage.used),
    presets: STYLE_PRESETS.map(({ id, label, help }) => ({ id, label, help })),
  };
}

export type HeaderOption = { id: string; dataUrl: string };

export async function generateHeaderOptions(input: {
  eventId: string;
  actorUserId: string;
  description: unknown;
  preset: unknown;
  count: unknown;
  now?: Date;
}): Promise<{ options: HeaderOption[]; usage: { used: number; cap: number; remaining: number } }> {
  const checked = checkDescription(input.description);
  if (!checked.ok) throw new HeaderImageError("INVALID_REQUEST", checked.message);
  const preset: StylePresetId = isStylePresetId(input.preset) ? input.preset : "natural";
  const count = clampOptionCount(input.count);

  const apiKey = await readOpenAiKey();
  if (!apiKey) throw new HeaderImageError("NOT_CONFIGURED", "Header image generation is not set up. Ask a system administrator to add the key in Platform settings.");

  // The shared allowance is named first when the request is larger than what is left of it. Then one editor or one
  // event cannot use the whole allowance: that check and its record are written together before anything is reserved.
  const shared = await getUsage(input.now);
  const auditMetadata = { description: checked.description, preset, model: OPENAI_IMAGE_MODEL };
  const scope = await reserveScopedImages({
    eventId: input.eventId,
    actorUserId: input.actorUserId,
    requested: count,
    month: shared.month,
    cap: shared.cap,
    sharedLeft: Math.max(0, shared.cap - shared.used),
    metadata: auditMetadata,
    now: input.now,
  });
  if (!scope.ok) throw new HeaderImageError("CAP_REACHED", scope.decision.message);
  const settle = (generated: number) =>
    settleScopeReservation(scope.auditId, generated, { ...auditMetadata, month: shared.month, requested: count }).catch((error) =>
      logWarn("Could not update the header image record.", { error: error instanceof Error ? error.name : typeof error }),
    );

  const reservation = await reserveImages(count, input.now).catch(async (error) => {
    await settle(0);
    throw error;
  });
  if (!reservation.ok) {
    await settle(0);
    const left = Math.max(0, reservation.cap - reservation.used);
    throw new HeaderImageError(
      "CAP_REACHED",
      left === 0
        ? `This month's limit of ${reservation.cap} generated images has been reached. A system administrator can raise it in Platform settings.`
        : `Only ${left} generated image${left === 1 ? "" : "s"} left this month. Ask for fewer options.`,
    );
  }

  let finished: Buffer[] = [];
  try {
    const raw = await getImageGenerationAdapter().generate({ apiKey, prompt: buildHeaderPrompt(checked.description, preset), count });
    const results = await Promise.allSettled(raw.slice(0, count).map((bytes) => finishHeaderImage(bytes)));
    finished = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    if (finished.length === 0) throw new ImageGenerationError("bad-response");
  } catch (error) {
    // A failed request does not count against the cap.
    await settle(0);
    await refundImages(reservation.month, count).catch((refundError) =>
      logWarn("Giving back the reserved image count failed.", { error: refundError instanceof Error ? refundError.name : typeof refundError }),
    );
    const kind = error instanceof ImageGenerationError ? error.kind : "unexpected";
    logWarn("A header image request failed.", { eventId: input.eventId, kind });
    if (error instanceof ImageGenerationError) throw new HeaderImageError("GENERATION_FAILED", error.message);
    throw new HeaderImageError("GENERATION_FAILED", "The pictures could not be made. Try again in a few minutes.");
  }

  const unmade = count - finished.length;
  if (unmade > 0) await refundImages(reservation.month, unmade).catch(() => undefined);
  const used = reservation.used - unmade;

  // The record written before generation (event, person by id, staff-typed description, numbers; never the key or the
  // full prompt) now holds the number of pictures actually made.
  await settle(finished.length);

  return {
    options: finished.map((bytes, index) => ({ id: `option-${index + 1}`, dataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` })),
    usage: { used, cap: reservation.cap, remaining: Math.max(0, reservation.cap - used) },
  };
}

/** Saves the chosen option to the library. The browser sends back the picture it was shown. */
export async function saveChosenHeaderImage(input: {
  eventId: string;
  actorUserId: string;
  description: unknown;
  preset: unknown;
  imageBase64: unknown;
}): Promise<{ imageId: string; created: boolean; altText: string }> {
  const checked = checkDescription(input.description);
  if (!checked.ok) throw new HeaderImageError("INVALID_REQUEST", checked.message);
  const preset: StylePresetId = isStylePresetId(input.preset) ? input.preset : "natural";
  if (typeof input.imageBase64 !== "string" || input.imageBase64.length === 0 || input.imageBase64.length > MAX_CHOSEN_BYTES * 1.4) {
    throw new HeaderImageError("INVALID_IMAGE", "That picture could not be read. Make the options again.");
  }
  const bytes = new Uint8Array(Buffer.from(input.imageBase64, "base64"));
  try {
    const meta = await sharp(bytes).metadata();
    if (meta.format !== "jpeg" || meta.width !== HEADER_WIDTH || meta.height !== HEADER_HEIGHT) {
      throw new HeaderImageError("INVALID_IMAGE", "That picture is not one of the options. Make the options again.");
    }
  } catch (error) {
    if (error instanceof HeaderImageError) throw error;
    throw new HeaderImageError("INVALID_IMAGE", "That picture could not be read. Make the options again.");
  }
  const slug = checked.description.slice(0, 50);
  let saved: { id: string; created: boolean };
  try {
    saved = await addGeneratedImageToLibrary(bytes, {
      actorUserId: input.actorUserId,
      prompt: checked.description,
      style: preset,
      altText: checked.description.slice(0, 200),
      displayName: `AI header ${slug}.jpg`,
    });
  } catch (error) {
    if (error instanceof ImageLibraryError) throw new HeaderImageError("INVALID_IMAGE", error.message);
    throw error;
  }
  try {
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId: input.actorUserId,
      action: "EVENT_HEADER_IMAGE_GENERATED_SAVED",
      entityType: "EventImageLibraryImage",
      entityId: saved.id,
      summary: "Saved a generated header image to the shared library.",
      metadata: { imageId: saved.id, description: checked.description, preset, created: saved.created },
    });
  } catch (error) {
    logWarn("Header image saved but its audit row could not be written", { imageId: saved.id, error: error instanceof Error ? error.message : String(error) });
  }
  return { imageId: saved.id, created: saved.created, altText: checked.description.slice(0, 200) };
}

/** Used by the Platform settings page. */
export async function getMonthUsed(now = new Date()) {
  return (await getUsage(now)).used;
}
