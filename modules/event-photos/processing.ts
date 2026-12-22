import "server-only";

import { detectProfilePhotoType } from "@/modules/profile-photos/processing";

/**
 * Groundwork for attendee event photos (#314): makes an upload safe to store. Nothing calls it yet; who may upload, see
 * and remove photos waits on the owner's rules.
 */
export const MAX_EVENT_PHOTO_BYTES = 10 * 1024 * 1024;
export const EVENT_PHOTO_FULL_EDGE = 2048;
export const EVENT_PHOTO_THUMB_EDGE = 480;
/** Refuses images that would decode to an enormous bitmap. A phone's "50 MP" mode is 8192 x 6144, just over 50 million. */
const MAX_INPUT_PIXELS = 52_000_000;

export type EventPhotoErrorCode = "UNREADABLE" | "TOO_LARGE";

export class EventPhotoError extends Error {
  constructor(public readonly code: EventPhotoErrorCode, message: string) {
    super(message);
    this.name = "EventPhotoError";
  }
}

const UNREADABLE_MESSAGE = "That photo could not be read. Please choose a JPG, PNG or WebP.";

export type ProcessedEventPhoto = {
  full: { bytes: Buffer; width: number; height: number };
  thumb: { bytes: Buffer; width: number; height: number };
};

/**
 * Re-encodes an upload as two new WebP files that keep the photo's shape. The camera's orientation is applied and no
 * metadata is carried over, so location (GPS), camera and owner details are dropped, and only decoded pixels are kept.
 */
export async function processEventPhoto(upload: Uint8Array): Promise<ProcessedEventPhoto> {
  if (upload.byteLength > MAX_EVENT_PHOTO_BYTES) {
    throw new EventPhotoError("TOO_LARGE", "Photos must be 10 MB or smaller.");
  }
  if (!detectProfilePhotoType(upload)) throw new EventPhotoError("UNREADABLE", UNREADABLE_MESSAGE);
  // Outside the try, so a broken install reads as a server fault and not as a bad photo.
  const sharp = (await import("sharp")).default;
  try {
    const encode = async (source: Buffer, edge: number) => {
      const { data, info } = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
      return { bytes: data, width: info.width, height: info.height };
    };
    // The thumbnail comes from the shrunk copy, so the large original is decoded only once.
    const full = await encode(Buffer.from(upload), EVENT_PHOTO_FULL_EDGE);
    const thumb = await encode(full.bytes, EVENT_PHOTO_THUMB_EDGE);
    return { full, thumb };
  } catch (error) {
    if (error instanceof Error && error.message.includes("pixel limit")) {
      throw new EventPhotoError("TOO_LARGE", "That photo has too many pixels. Please choose a smaller copy.");
    }
    throw new EventPhotoError("UNREADABLE", UNREADABLE_MESSAGE);
  }
}
