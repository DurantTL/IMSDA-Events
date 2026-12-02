import { describe, expect, it } from "vitest";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { CERTIFICATE_LOGOS, defaultCertificateLogo, parseCertificateLogo, resolveCertificateLogo } from "@/modules/club-certificates/logo";

describe("certificate logos (#2052)", () => {
  it("offers the four logos with a path, label and alt text each", () => {
    expect(CERTIFICATE_LOGOS.map((entry) => entry.value)).toEqual(["imadventist", "pathfinder", "adventurer", "tlt"]);
    expect(CERTIFICATE_LOGOS.find((entry) => entry.value === "tlt")?.label).toBe("Teen Leadership Training");
    expect(CERTIFICATE_LOGOS.find((entry) => entry.value === "imadventist")?.path).toBe(BRAND_SYMBOL_PATH);
    for (const entry of CERTIFICATE_LOGOS) {
      expect(entry.label).not.toBe("");
      expect(entry.alt).not.toBe("");
      expect(entry.path.startsWith("/")).toBe(true);
    }
  });

  it("reads the logo and treats anything missing or unknown as no choice", () => {
    for (const entry of CERTIFICATE_LOGOS) expect(parseCertificateLogo(entry.value)).toBe(entry.value);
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
