import { PLATFORM_DEFAULT_THEME, THEME_COLOR_KEYS, normalizeThemeTokens, type RegistrationThemeTokens } from "@/modules/registration-themes/tokens";

/**
 * Ready-made registration looks (design change 6). A look is only a shortcut: picking one fills in the same colors, fonts
 * and layout choices a person could type, so nothing is stored differently and the usual readability checks still judge
 * the result. Every look here must pass `checkThemeContrast` (a test asserts it). The first one is today's platform look.
 */
export type RegistrationLookStyle = Omit<RegistrationThemeTokens, "logoAlt" | "heroAlt" | "heroFocus">;

export type RegistrationLook = { key: string; name: string; description: string; tokens: RegistrationLookStyle };

const { logoAlt: _logoAlt, heroAlt: _heroAlt, heroFocus: _heroFocus, ...platformStyle } = PLATFORM_DEFAULT_THEME;
void _logoAlt; void _heroAlt; void _heroFocus;

export const REGISTRATION_LOOKS: readonly RegistrationLook[] = [
  { key: "conference-blue", name: "Conference blue", description: "The platform default: navy and purple, soft corners.", tokens: platformStyle },
  {
    key: "forest-green",
    name: "Forest green",
    description: "Calm green for camp meetings and outdoor events.",
    tokens: { ...platformStyle, primary: "#1f5c3a", accent: "#7a4a00", text: "#1f2d26", muted: "#4c5f55", success: "#1f6b45", warning: "#805807", error: "#a33a2c", pageBackground: "#f3f7f2" },
  },
  {
    key: "sunrise",
    name: "Sunrise",
    description: "Warm orange for youth and family weekends, rounder buttons.",
    tokens: { ...platformStyle, primary: "#9a4a10", accent: "#7a2e65", text: "#2f2620", muted: "#6a5546", success: "#2a6b4a", warning: "#7a5200", error: "#a8402f", pageBackground: "#fbf6f0", cardRadius: "round", buttonShape: "pill" },
  },
  {
    key: "slate-teal",
    name: "Slate and teal",
    description: "Cool grey-blue with square corners and tighter spacing.",
    tokens: { ...platformStyle, primary: "#1d5560", accent: "#3f4f8c", text: "#1e2b32", muted: "#4f626b", success: "#25705a", warning: "#7a5600", error: "#a14b3c", pageBackground: "#f1f4f6", density: "compact", cardRadius: "square", buttonShape: "square", shadow: "none" },
  },
  {
    key: "deep-purple",
    name: "Deep purple",
    description: "Rich purple for retreats and special services.",
    tokens: { ...platformStyle, primary: "#5a2d82", accent: "#8f3f6b", text: "#2a2430", muted: "#5e5468", success: "#2a6a50", warning: "#7a5300", error: "#a53f4a", pageBackground: "#f6f3f9" },
  },
];

const STYLE_KEYS = Object.keys(platformStyle) as (keyof RegistrationLookStyle)[];

/** The look whose colors, fonts and layout match these tokens exactly, or null when the person has customized them. Descriptions and banner focus are not styling. */
export function matchRegistrationLook(tokens: RegistrationThemeTokens): RegistrationLook | null {
  const a = normalizeThemeTokens(tokens);
  return REGISTRATION_LOOKS.find((look) => STYLE_KEYS.every((key) => a[key] === normalizeThemeTokens({ ...tokens, ...look.tokens })[key])) ?? null;
}

/** The tokens after picking a look: its styling replaces every color and style choice; the logo and banner descriptions and focus stay. */
export function applyRegistrationLook(current: RegistrationThemeTokens, look: RegistrationLook): RegistrationThemeTokens {
  return { ...current, ...look.tokens };
}

export const LOOK_COLOR_KEYS = THEME_COLOR_KEYS;
