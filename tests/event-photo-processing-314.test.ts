import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

vi.mock("server-only", () => ({}));

import { MAX_EVENT_PHOTO_BYTES, processEventPhoto } from "@/modules/event-photos/processing";

// Synthetic images only: flat colour built in memory, never a real photo.
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 90 } } });

describe("event photo processing (#314)", () => {
  it("keeps the photo's shape and shrinks it to WebP", async () => {
    const { full, thumb } = await processEventPhoto(await image(4000, 2000).jpeg().toBuffer());
    expect([full.width, full.height]).toEqual([2048, 1024]);
    expect([thumb.width, thumb.height]).toEqual([480, 240]);
    expect((await sharp(full.bytes).metadata()).format).toBe("webp");
  });

  it("does not enlarge a small photo", async () => {
    const { full } = await processEventPhoto(await image(300, 200).png().toBuffer());
    expect([full.width, full.height]).toEqual([300, 200]);
  });

  it("applies the camera orientation and drops embedded metadata", async () => {
    const input = await image(800, 400)
      .jpeg()
      .withExif({ IFD0: { Copyright: "Synthetic Owner", ImageDescription: "GPS 41.6,-93.6 synthetic" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const { full, thumb } = await processEventPhoto(input);
    expect([full.width, full.height]).toEqual([400, 800]);
    for (const output of [full.bytes, thumb.bytes]) {
      const meta = await sharp(output).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(output.includes("GPS 41.6")).toBe(false);
    }
  });

  it("refuses files that are not photos, broken photos and oversized files", async () => {
    await expect(processEventPhoto(Buffer.from("<svg onload=alert(1)></svg>"))).rejects.toMatchObject({ code: "UNREADABLE" });
    await expect(processEventPhoto(Buffer.from("ffd8ffe000104a464946", "hex"))).rejects.toMatchObject({ code: "UNREADABLE" });
    await expect(processEventPhoto(new Uint8Array(MAX_EVENT_PHOTO_BYTES + 1))).rejects.toMatchObject({ code: "TOO_LARGE" });
  });

  it("refuses a photo with too many pixels and says why", async () => {
    await expect(processEventPhoto(await image(8000, 7000).png().toBuffer())).rejects.toMatchObject({ code: "TOO_LARGE" });
  });
});
