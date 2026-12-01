import { z } from "zod";
import { normalizeThemeTokens, registrationThemeTokensSchema, type RegistrationThemeTokens } from "./tokens";

/**
 * What an event template or an annual clone carries from an event's registration look (#283). Pure and client-safe.
 *
 * Only the published look is read. The colors, fonts and layout choices travel, with the banner's crop point. The logo and
 * banner do not: an image is an upload that belongs to one event, and uploaded files are never duplicated, so the new
 * event's look starts with no images and no image descriptions (a description of a picture that is not there would be wrong).
 * The copy always lands as a draft; a person reads it and publishes it.
 */

export const carriedLookTokensSchema = registrationThemeTokensSchema.omit({ logoAlt: true, heroAlt: true });

export const carriedLookSchema = z
  .object({
    tokens: carriedLookTokensSchema,
    clubEmailsUseRegistrationLook: z.boolean(),
  })
  .strict();

export type CarriedLook = z.infer<typeof carriedLookSchema>;

/** The carried look plus what was left behind, as the source configuration holds it. */
export type SourceRegistrationLook = CarriedLook & { hadLogo: boolean; hadBanner: boolean };

/** Builds the carried look from a published version's stored tokens, or null when they no longer pass the token rules. */
export function carriedLookFrom(input: { tokens: unknown; logoAssetId: string | null; heroAssetId: string | null; clubEmailsUseRegistrationLook: boolean }): SourceRegistrationLook | null {
  const parsed = registrationThemeTokensSchema.safeParse(input.tokens);
  if (!parsed.success) return null;
  const { logoAlt, heroAlt, ...rest } = normalizeThemeTokens(parsed.data);
  void logoAlt;
  void heroAlt;
  return {
    tokens: rest,
    clubEmailsUseRegistrationLook: input.clubEmailsUseRegistrationLook,
    hadLogo: input.logoAssetId !== null,
    hadBanner: input.heroAssetId !== null,
  };
}

/** The sentence shown in the preview and on the new event's panel about the images that were not copied. */
export const CARRIED_LOOK_IMAGE_NOTE = "Pick the logo and banner again: uploaded files are not copied to a new event.";

export function carriedLookNotes(look: Pick<SourceRegistrationLook, "hadLogo" | "hadBanner" | "clubEmailsUseRegistrationLook">): string[] {
  return [
    "Colors, fonts and layout copied as a draft look. Read it and publish it on the new event; it is never published for you.",
    ...(look.hadLogo || look.hadBanner ? [CARRIED_LOOK_IMAGE_NOTE] : []),
    ...(look.clubEmailsUseRegistrationLook ? ["Club emails will use this look once it is published."] : []),
  ];
}

export type CarriedLookTokens = RegistrationThemeTokens;
