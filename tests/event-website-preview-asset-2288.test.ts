import { describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn(async () => null));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ eventAsset: { findFirst } }) }));

import { findPreviewEventAsset } from "@/modules/events/preview-link-repository";

describe("preview files and the registration look (#2288)", () => {
  it("reaches only this event's sections and its published look's logo and header photo", async () => {
    await findPreviewEventAsset("event-1", "asset-1");
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
      id: "asset-1",
      eventId: "event-1",
      OR: [
        { links: { some: { section: { eventId: "event-1" } } } },
        { blockRefs: { some: { section: { eventId: "event-1" } } } },
        { themeLogoVersions: { some: { eventId: "event-1", status: "PUBLISHED" } } },
        { themeHeroVersions: { some: { eventId: "event-1", status: "PUBLISHED" } } },
      ],
    } }));
  });
});
