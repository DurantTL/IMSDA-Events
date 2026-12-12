import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }));

import { BRAND_SYMBOL_PATH, BRAND_EMAIL_SYMBOL_PATH } from "@/lib/brand";
import { loadBranding } from "@/modules/system-admin/branding";
import { DEFAULT_BRANDING, NEUTRAL_ORGANIZATION_NAME, resolveBranding } from "@/modules/system-admin/branding-domain";

const full = {
  organizationName: "Synthetic Conference of Churches",
  shortName: "Synthetic",
  productName: "Synthetic Events",
  productDescriptor: "Events and Clubs",
  regionLine: "North and South",
  youthOfficeMailingAddress: "1 Example Road, Testville, ZZ 00000",
  logoUrl: "https://example.test/logo.png",
  publicWebsiteUrl: "https://example.test",
  clubHelpEmail: "youth@example.test",
  publicHelpEmail: "help@example.test",
  emailHelpEmail: "support@example.test",
  publicHelpPhone: "(515) 555-0100",
  emailHelpPhone: "(515) 555-0101",
};

describe("organization branding rules (#2026)", () => {
  it("returns every stored value", () => {
    const branding = resolveBranding(full);
    expect(branding).toMatchObject({
      organizationName: "Synthetic Conference of Churches",
      shortName: "Synthetic",
      productName: "Synthetic Events",
      productDescriptor: "Events and Clubs",
      regionLine: "North and South",
      youthOfficeMailingAddress: "1 Example Road, Testville, ZZ 00000",
      logoUrl: "https://example.test/logo.png",
      publicWebsiteUrl: "https://example.test",
      clubHelpEmail: "youth@example.test",
      generalHelpEmail: "help@example.test",
      generalHelpPhone: "(515) 555-0100",
      calendarLabel: "Synthetic Events calendar",
      homeLabel: "Synthetic Events home",
    });
    expect(branding.logo).toMatchObject({ isDefault: false, src: full.logoUrl, emailSrc: full.logoUrl, icon512Src: full.logoUrl });
  });

  it("falls a blank short name and product name back to the organization name, and hides blank optional lines", () => {
    const branding = resolveBranding({
      ...full, shortName: "  ", productName: null, productDescriptor: "", regionLine: " ", clubHelpEmail: null,
    });
    expect(branding.shortName).toBe("Synthetic Conference of Churches");
    expect(branding.productName).toBe("Synthetic Conference of Churches");
    expect(branding.calendarLabel).toBe("Synthetic Conference of Churches calendar");
    expect(branding.productDescriptor).toBeNull();
    expect(branding.regionLine).toBeNull();
    expect(resolveBranding({ ...full, youthOfficeMailingAddress: "  " }).youthOfficeMailingAddress).toBeNull();
    expect(resolveBranding(null).youthOfficeMailingAddress).toBeNull();
  });

  it("sends a blank club help address to the general help address, and to nothing when there is none", () => {
    expect(resolveBranding({ ...full, clubHelpEmail: "" }).clubHelpEmail).toBe("help@example.test");
    expect(resolveBranding({ ...full, clubHelpEmail: null, publicHelpEmail: null }).clubHelpEmail).toBe("support@example.test");
    expect(resolveBranding({ organizationName: "Synthetic", clubHelpEmail: null }).clubHelpEmail).toBeNull();
  });

  it("uses the product symbol, in the size each place needs, when no logo is set", () => {
    const branding = resolveBranding({ ...full, logoUrl: " " });
    expect(branding.logoUrl).toBeNull();
    expect(branding.logo).toMatchObject({ isDefault: true, src: BRAND_SYMBOL_PATH, emailSrc: BRAND_EMAIL_SYMBOL_PATH });
  });

  it("names no specific organization when nothing is stored", () => {
    for (const branding of [resolveBranding(null), resolveBranding({}), DEFAULT_BRANDING]) {
      expect(branding.organizationName).toBe(NEUTRAL_ORGANIZATION_NAME);
      expect(branding.shortName).toBe(NEUTRAL_ORGANIZATION_NAME);
      expect(branding.productName).toBe(NEUTRAL_ORGANIZATION_NAME);
      expect(branding.productDescriptor).toBeNull();
      expect(branding.regionLine).toBeNull();
      expect(JSON.stringify(branding.calendarLabel)).not.toMatch(/imsda|iowa|missouri|imadventist/i);
    }
  });

  it("is read from Platform settings by loadBranding, never creating the row", async () => {
    const findUnique = vi.fn().mockResolvedValue(full);
    const branding = await loadBranding({ platformSettings: { findUnique } });
    expect(branding.productName).toBe("Synthetic Events");
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "platform" } }));
  });

  it("returns the neutral branding when the row is missing or the database fails", async () => {
    expect((await loadBranding({ platformSettings: { findUnique: vi.fn().mockResolvedValue(null) } })).organizationName).toBe(NEUTRAL_ORGANIZATION_NAME);
    expect(await loadBranding({ platformSettings: { findUnique: vi.fn().mockRejectedValue(new Error("down")) } })).toEqual(DEFAULT_BRANDING);
    // A write conflict inside a caller's transaction is passed on, so that transaction's retry runs (#2026).
    const conflict = new Prisma.PrismaClientKnownRequestError("Transaction failed due to a write conflict or a deadlock.", { code: "P2034", clientVersion: "test" });
    await expect(loadBranding({ platformSettings: { findUnique: vi.fn().mockRejectedValue(conflict) } })).rejects.toBe(conflict);
    expect(await loadBranding({})).toEqual(DEFAULT_BRANDING);
  });
});
