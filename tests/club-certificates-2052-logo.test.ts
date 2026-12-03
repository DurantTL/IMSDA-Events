import { describe, expect, it } from "vitest";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { resolveBranding } from "@/modules/system-admin/branding-domain";
import { certificateLogos, defaultCertificateLogo, isStoredLogo, sameSiteLogoPath, parseCertificateLogo, resolveCertificateLogo } from "@/modules/club-certificates/logo";

describe("certificate logos (#2052)", () => {
  it("offers the four logos with a path and label each", () => {
    expect(certificateLogos().map((entry) => entry.value)).toEqual(["imadventist", "pathfinder", "adventurer", "tlt"]);
    expect(certificateLogos().find((entry) => entry.value === "tlt")?.label).toBe("Teen Leadership Training");
    expect(certificateLogos().find((entry) => entry.value === "imadventist")?.path).toBe(BRAND_SYMBOL_PATH);
    for (const entry of certificateLogos()) {
      expect(entry.label).not.toBe("");
      expect(entry.path.startsWith("/")).toBe(true);
    }
  });

  it("labels the product's logo with the product name and prints a stored logo served from this site (#2026)", () => {
    const seeded = certificateLogos(resolveBranding({ productName: "IMAdventist" }));
    expect(seeded[0]).toEqual({ value: "imadventist", label: "IMAdventist", path: BRAND_SYMBOL_PATH });
    const example = certificateLogos(resolveBranding({ productName: "Example Hub", logoUrl: "/brand/example.png" }));
    expect(example[0]).toEqual({ value: "imadventist", label: "Example Hub", path: "/brand/example.png" });
    expect(resolveCertificateLogo(null, null, resolveBranding({ productName: "Example Hub", logoUrl: "/brand/example.png" })).path).toBe("/brand/example.png");
    const site = "https://events.example.test";
    const path = (logoUrl: string, origin?: string) => certificateLogos(resolveBranding({ productName: "Example Hub", logoUrl }), origin)[0]!.path;
    // The site's own absolute address prints as a path on this site (the settings form stores absolute addresses).
    expect(path("https://events.example.test/brand/a.png?v=2", site)).toBe("/brand/a.png?v=2");
    expect(path("http://events.example.test/brand/a.png", site)).toBe(BRAND_SYMBOL_PATH);
    expect(path("https://events.example.test/brand/a.png")).toBe(BRAND_SYMBOL_PATH);
    // Another host, and every site path that could leave this site, prints the symbol.
    for (const logoUrl of ["https://cdn.example.test/logo.png", "//cdn.example.test/logo.png", "/\\cdn.example.test/logo.png", "/\tcdn.example.test/logo.png", "/\t/cdn.example.test/logo.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "https://events.example.test\\.cdn.example.test/a.png"]) {
      expect(path(logoUrl, site), logoUrl).toBe(BRAND_SYMBOL_PATH);
    }
    expect(sameSiteLogoPath("/a.png")).toBe("/a.png");
    expect(sameSiteLogoPath("//host/a.png")).toBeNull();
    expect(sameSiteLogoPath("/\\host/a.png")).toBeNull();
    expect(sameSiteLogoPath("/\tfoo/a.png")).toBeNull();
    expect(sameSiteLogoPath("/a\n.png")).toBeNull();
    const stored = resolveCertificateLogo(null, null, resolveBranding({ productName: "Example Hub", logoUrl: "/brand/example.png" }));
    expect(isStoredLogo(stored)).toBe(true);
    expect(isStoredLogo(resolveCertificateLogo(null, null))).toBe(false);
    expect(isStoredLogo(resolveCertificateLogo(null, "PATHFINDER"))).toBe(false);
    const blank = certificateLogos(resolveBranding(null));
    expect(blank[0]).toEqual({ value: "imadventist", label: "Events", path: BRAND_SYMBOL_PATH });
    expect(blank.map((entry) => entry.label).join(" ")).not.toMatch(/undefined|IMAdventist/);
  });

  it("reads the logo and treats anything missing or unknown as no choice", () => {
    for (const entry of certificateLogos()) expect(parseCertificateLogo(entry.value)).toBe(entry.value);
    for (const bad of [undefined, "", "Pathfinder", "other", "<script>", "pathfinder "]) expect(parseCertificateLogo(bad)).toBeNull();
    expect(parseCertificateLogo(["tlt", "adventurer"])).toBe("tlt");
    expect(parseCertificateLogo([])).toBeNull();
  });

  it("defaults to the club's own logo by its kind", () => {
    expect(defaultCertificateLogo("PATHFINDER")).toBe("pathfinder");
    expect(defaultCertificateLogo("ADVENTURER")).toBe("adventurer");
    for (const other of [null, undefined, "", "OTHER"]) expect(defaultCertificateLogo(other)).toBe("imadventist");
  });

  it("uses an explicit choice over the club's kind", () => {
    expect(resolveCertificateLogo(null, "ADVENTURER").path).toBe("/club-logos/adventurer.png");
    expect(resolveCertificateLogo("tlt", "ADVENTURER").path).toBe("/club-logos/tlt.png");
    expect(resolveCertificateLogo(null, null).path).toBe(BRAND_SYMBOL_PATH);
  });
});
