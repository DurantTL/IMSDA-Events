import { describe, expect, it } from "vitest";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { resolveBranding } from "@/modules/system-admin/branding-domain";
import { certificateLogos, defaultCertificateLogo, parseCertificateLogo, resolveCertificateLogo } from "@/modules/club-certificates/logo";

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
    // An address on another host (or protocol-relative) is not allowed in the page's images, so the symbol prints.
    for (const logoUrl of ["https://cdn.example.test/logo.png", "//cdn.example.test/logo.png"]) {
      expect(certificateLogos(resolveBranding({ productName: "Example Hub", logoUrl }))[0]!.path).toBe(BRAND_SYMBOL_PATH);
    }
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
