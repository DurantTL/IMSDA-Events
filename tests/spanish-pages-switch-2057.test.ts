import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), cookie: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ platformSettings: { findUnique: mocks.findUnique } }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: mocks.cookie }) }));

import { getPageLanguage } from "@/modules/i18n/server";

beforeEach(() => {
  mocks.findUnique.mockReset();
  mocks.cookie.mockReset().mockReturnValue({ value: "es" });
});

describe("getPageLanguage (#2057)", () => {
  it("is English and offers no choice while the switch is off, whatever the cookie says", async () => {
    mocks.findUnique.mockResolvedValue({ spanishPagesEnabled: false });
    expect(await getPageLanguage()).toEqual({ language: "en", offered: false });
  });

  it("is English when the settings row is missing or cannot be read", async () => {
    mocks.findUnique.mockResolvedValue(null);
    expect(await getPageLanguage()).toEqual({ language: "en", offered: false });
    mocks.findUnique.mockRejectedValue(new Error("down"));
    expect(await getPageLanguage()).toEqual({ language: "en", offered: false });
  });

  it("follows the cookie while the switch is on", async () => {
    mocks.findUnique.mockResolvedValue({ spanishPagesEnabled: true });
    expect(await getPageLanguage()).toEqual({ language: "es", offered: true });
    mocks.cookie.mockReturnValue({ value: "fr" });
    expect(await getPageLanguage()).toEqual({ language: "en", offered: true });
    mocks.cookie.mockReturnValue(undefined);
    expect(await getPageLanguage()).toEqual({ language: "en", offered: true });
  });
});
