import sharp from "sharp";
import { HEADER_HEIGHT, HEADER_NAVY, HEADER_WIDTH } from "@/modules/image-generation/house-style";

let cachedOverlay: Buffer | null = null;

/** The 6 MB fade overlay is the same for every option, so it is built once. */
function getOverlay(): Buffer {
  if (cachedOverlay) return cachedOverlay;
  const fadeStart = Math.round((HEADER_HEIGHT * 2) / 3);
  const fadeRows = HEADER_HEIGHT - fadeStart;
  // A gradient of navy from fully clear at the start of the last third to solid at the bottom edge.
  const overlay = Buffer.alloc(HEADER_WIDTH * HEADER_HEIGHT * 4);
  for (let y = 0; y < HEADER_HEIGHT; y += 1) {
    const alpha = y < fadeStart ? 0 : Math.round(255 * Math.min(1, (y - fadeStart + 1) / fadeRows));
    for (let x = 0; x < HEADER_WIDTH; x += 1) {
      const offset = (y * HEADER_WIDTH + x) * 4;
      overlay[offset] = HEADER_NAVY.r;
      overlay[offset + 1] = HEADER_NAVY.g;
      overlay[offset + 2] = HEADER_NAVY.b;
      overlay[offset + 3] = alpha;
    }
  }
  cachedOverlay = overlay;
  return overlay;
}

/**
 * Makes a provider's picture into the exact header banner (#1913 part 2): cropped to 1920 x 800, then the bottom third
 * fades into the site's dark navy. Done here, in code, so every option is exactly the same size and the fade is exact
 * whatever the provider drew. Returns a JPEG.
 */
export async function finishHeaderImage(source: Uint8Array): Promise<Buffer> {
  const overlay = getOverlay();
  return sharp(source, { failOn: "error" })
    .rotate()
    .resize(HEADER_WIDTH, HEADER_HEIGHT, { fit: "cover", position: "centre" })
    .composite([{ input: overlay, raw: { width: HEADER_WIDTH, height: HEADER_HEIGHT, channels: 4 } }])
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer();
}
