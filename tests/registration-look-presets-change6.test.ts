import { describe, expect, it } from "vitest";
import { checkThemeContrast } from "@/modules/registration-themes/contrast";
import { applyRegistrationLook, matchRegistrationLook, REGISTRATION_LOOKS } from "@/modules/registration-themes/looks";
import { PLATFORM_DEFAULT_THEME, registrationThemeTokensSchema } from "@/modules/registration-themes/tokens";

describe("ready-made registration looks (design change 6)", () => {
  it("offers the five looks, the first being today's platform look", () => {
    expect(REGISTRATION_LOOKS.map((look) => look.name)).toEqual(["Conference blue", "Forest green", "Sunrise", "Slate and teal", "Deep purple"]);
    expect(matchRegistrationLook(PLATFORM_DEFAULT_THEME)?.key).toBe("conference-blue");
  });

  for (const look of REGISTRATION_LOOKS) {
    it(`${look.name} is a valid look that passes every readability check`, () => {
      const tokens = applyRegistrationLook(PLATFORM_DEFAULT_THEME, look);
      expect(registrationThemeTokensSchema.safeParse(tokens).success).toBe(true);
      const report = checkThemeContrast(tokens);
      expect(report.failing.map((check) => `${check.label} ${check.ratio}:1 needs ${check.minimum}:1`)).toEqual([]);
    });
  }

  it("keeps the picture descriptions and banner focus when a look is picked", () => {
    const current = { ...PLATFORM_DEFAULT_THEME, logoAlt: "Camp logo", heroAlt: "Tents at dawn", heroFocus: "top" as const };
    const next = applyRegistrationLook(current, REGISTRATION_LOOKS[1]!);
    expect(next.logoAlt).toBe("Camp logo");
    expect(next.heroAlt).toBe("Tents at dawn");
    expect(next.heroFocus).toBe("top");
    expect(next.primary).toBe(REGISTRATION_LOOKS[1]!.tokens.primary);
    expect(matchRegistrationLook(next)?.key).toBe("forest-green");
  });

  it("reads as custom as soon as one value differs, and ignores upper or lower case", () => {
    expect(matchRegistrationLook({ ...PLATFORM_DEFAULT_THEME, primary: "#003b5d" })).toBeNull();
    expect(matchRegistrationLook({ ...PLATFORM_DEFAULT_THEME, primary: PLATFORM_DEFAULT_THEME.primary.toUpperCase() })?.key).toBe("conference-blue");
  });
});
