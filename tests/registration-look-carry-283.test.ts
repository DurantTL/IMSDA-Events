import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { buildClonePlan, cloneDomainKeys, confirmEventCloneInputSchema, type SourceConfiguration } from "@/modules/event-clones/domain";
import { eventTemplatePayloadSchema } from "@/modules/event-templates/domain";
import { buildTemplateFromEvent } from "@/modules/event-templates/from-event-domain";
import { carriedLookFrom, carriedLookSchema, CARRIED_LOOK_IMAGE_NOTE } from "@/modules/registration-themes/carry";
import { createDraftLookFromCarry, loadPublishedLookForCarry } from "@/modules/registration-themes/carry-repository";
import { PLATFORM_DEFAULT_THEME } from "@/modules/registration-themes/tokens";

const publishedTokens = {
  ...PLATFORM_DEFAULT_THEME, primary: "#0A3D62", headingFont: "classic-serif" as const, buttonShape: "pill" as const,
  logoAlt: "Synthetic Camp logo", heroAlt: "Synthetic Camp banner", heroFocus: "bottom" as const,
};

function look(overrides: Partial<Parameters<typeof carriedLookFrom>[0]> = {}) {
  return carriedLookFrom({ tokens: publishedTokens, logoAssetId: "asset-logo", heroAssetId: "asset-hero", clubEmailsUseRegistrationLook: true, ...overrides });
}

function config(registrationLook: SourceConfiguration["registrationLook"]): SourceConfiguration {
  return {
    event: { id: "event-src", name: "Synthetic Camp 2027", slug: "synthetic-camp-2027", startsOn: "2027-05-05", endsOn: "2027-05-07", isPublished: true },
    eventDetails: {
      location: null, timezone: "America/Chicago", publicInfoUrl: null, supportContact: null, tagline: null, subtitle: null, helpEmail: null, refundPolicy: null, calendarCategory: null, showOnCalendar: false,
      hotelName: null, hotelBookingUrl: null, hotelPhone: null, hotelGroupName: null, hotelRate: null, hotelInstructions: null, audience: "GENERAL", billingMode: "ATTENDEE_PAY",
    },
    moduleToggles: { waitlistEnabled: false, autoPromoteWaitlist: false, collectsShirtSizes: false, checksAdultBackgrounds: false, community: null },
    contentSections: [], registrationForms: [], formsWithoutPublishedVersion: 0, attendeeTypes: [], attendeeClassifications: [],
    messageTemplates: [], messageTemplatesWithoutPublishedVersion: 0, tags: [], promoCodes: [], locations: [],
    honorSessions: [], honorRooms: [], honorOfferings: [],
    unsupported: { merchandiseProducts: 0, paymentInstructionVersions: 0, messageDeliverySettings: 0, uploadedFiles: 0 },
    registrationLook,
  } as SourceConfiguration;
}

describe("carriedLookFrom", () => {
  it("keeps colors, fonts, layout and the banner crop point, and drops the image descriptions", () => {
    const carried = look()!;
    expect(carried.tokens.primary).toBe("#0a3d62");
    expect(carried.tokens.headingFont).toBe("classic-serif");
    expect(carried.tokens.heroFocus).toBe("bottom");
    expect(carried.tokens).not.toHaveProperty("logoAlt");
    expect(carried.tokens).not.toHaveProperty("heroAlt");
    expect(carried.clubEmailsUseRegistrationLook).toBe(true);
    expect(carried).toMatchObject({ hadLogo: true, hadBanner: true });
    expect(carriedLookSchema.safeParse({ tokens: carried.tokens, clubEmailsUseRegistrationLook: true }).success).toBe(true);
  });

  it("is null for stored tokens that no longer pass the token rules", () => {
    expect(look({ tokens: { primary: "red" } })).toBeNull();
  });
});

describe("annual clone", () => {
  it("lists the look as its own domain, counts it, and says the images are not copied", () => {
    expect(cloneDomainKeys).toContain("registrationLook");
    const domain = buildClonePlan(config(look()), "fp").domains.find((entry) => entry.key === "registrationLook")!;
    expect(domain.count).toBe(1);
    expect(domain.notes.join(" ")).toContain(CARRIED_LOOK_IMAGE_NOTE);
    expect(domain.notes.join(" ")).toMatch(/never published/);
    expect(domain.notes.join(" ")).toContain("Club emails will use this look once it is published.");
    const off = buildClonePlan(config(look({ clubEmailsUseRegistrationLook: false, logoAssetId: null, heroAssetId: null })), "fp").domains.find((entry) => entry.key === "registrationLook")!;
    expect(off.notes.join(" ")).not.toContain("Club emails");
    expect(off.notes.join(" ")).not.toContain(CARRIED_LOOK_IMAGE_NOTE);
  });

  it("copies nothing when the event has no published look", () => {
    const domain = buildClonePlan(config(null), "fp").domains.find((entry) => entry.key === "registrationLook")!;
    expect(domain.count).toBe(0);
    expect(domain.notes).toEqual([]);
  });

  it("leaves the look out of a confirm body that does not mention it", () => {
    const parsed = confirmEventCloneInputSchema.shape.include.parse(Object.fromEntries(cloneDomainKeys.filter((key) => key !== "registrationLook" && key !== "locations" && key !== "meals").map((key) => [key, true])));
    expect(parsed.registrationLook).toBe(false);
  });
});

describe("save as template", () => {
  it("stores the look in the payload without images, alt text or any event id, and lists it", () => {
    const result = buildTemplateFromEvent({ config: config(look()), generalRegistrationLink: false }, []);
    expect(eventTemplatePayloadSchema.safeParse(result.payload).success).toBe(true);
    expect(result.payload.look?.tokens.primary).toBe("#0a3d62");
    const text = JSON.stringify(result.payload.look);
    for (const forbidden of ["asset-logo", "asset-hero", "Synthetic Camp logo", "event-src"]) expect(text).not.toContain(forbidden);
    expect(result.preview.domains.find((entry) => entry.key === "registrationLook")?.count).toBe(1);
    expect(result.preview.exclusions.find((entry) => entry.key === "registrationThemeImages")?.count).toBe(2);
    expect(result.preview.exclusions.some((entry) => entry.key === "registrationThemes")).toBe(false);
  });

  it("stores no look and lists nothing when the event has none", () => {
    const result = buildTemplateFromEvent({ config: config(null), generalRegistrationLink: false }, []);
    expect(result.payload.look).toBeUndefined();
    expect(result.preview.domains.some((entry) => entry.key === "registrationLook")).toBe(false);
    expect(result.preview.exclusions.some((entry) => entry.key === "registrationThemeImages")).toBe(false);
  });
});

function fakeTx(initialVersions: Array<{ id: string }> = []) {
  const versions = [...initialVersions];
  const created: Array<Record<string, unknown>> = [];
  const eventUpdates: Array<Record<string, unknown>> = [];
  const tx = {
    registrationThemeVersion: {
      findFirst: vi.fn(async () => versions[0] ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { created.push(data); versions.push({ id: `v${versions.length + 1}` }); return data; }),
    },
    event: { update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { eventUpdates.push(data); return data; }) },
  };
  return { tx: tx as never, created, eventUpdates };
}

describe("createDraftLookFromCarry", () => {
  const carried = { tokens: look()!.tokens, clubEmailsUseRegistrationLook: true };

  it("makes version 1 as a draft with no images and carries the email switch", async () => {
    const { tx, created, eventUpdates } = fakeTx();
    expect(await createDraftLookFromCarry(tx, "event-new", carried, "user-1")).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ eventId: "event-new", versionNumber: 1, status: "DRAFT", createdByUserId: "user-1" });
    expect(created[0]).not.toHaveProperty("logoAssetId");
    expect(created[0]).not.toHaveProperty("heroAssetId");
    expect(created[0]).not.toHaveProperty("publishedAt");
    expect(eventUpdates).toEqual([{ clubEmailsUseRegistrationLook: true }]);
  });

  it("does not touch the email switch when it was off", async () => {
    const { tx, eventUpdates } = fakeTx();
    await createDraftLookFromCarry(tx, "event-new", { ...carried, clubEmailsUseRegistrationLook: false }, null);
    expect(eventUpdates).toEqual([]);
  });

  it("is idempotent: a second run on the same event makes nothing", async () => {
    const { tx, created } = fakeTx();
    expect(await createDraftLookFromCarry(tx, "event-new", carried, null)).toBe(true);
    expect(await createDraftLookFromCarry(tx, "event-new", carried, null)).toBe(false);
    expect(created).toHaveLength(1);
  });
});

describe("loadPublishedLookForCarry", () => {
  function db(row: unknown, clubEmails = false) {
    return {
      registrationThemeVersion: { findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => (args.where.status === "PUBLISHED" ? row : null)) },
      event: { findUnique: vi.fn(async () => ({ clubEmailsUseRegistrationLook: clubEmails })) },
    } as never;
  }

  it("reads only the published version, never a draft or archived one, and never changes the source", async () => {
    const client = db({ tokens: publishedTokens, logoAssetId: "a", heroAssetId: null }, true);
    const loaded = await loadPublishedLookForCarry(client, "event-src");
    expect(loaded).toMatchObject({ hadLogo: true, hadBanner: false, clubEmailsUseRegistrationLook: true });
    const call = (client as unknown as { registrationThemeVersion: { findFirst: ReturnType<typeof vi.fn> } }).registrationThemeVersion.findFirst.mock.calls[0]![0];
    expect(call.where).toEqual({ eventId: "event-src", status: "PUBLISHED" });
  });

  it("is null when the event has only a draft (nothing published)", async () => {
    expect(await loadPublishedLookForCarry(db(null), "event-src")).toBeNull();
  });
});
