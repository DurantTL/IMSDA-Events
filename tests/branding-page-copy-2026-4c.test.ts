import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { conferenceAdjective } from "@/modules/communications/branding-copy";
import { squarePaymentDescription } from "@/modules/payments/square-domain";
import { publicEventWebsiteLinks } from "@/modules/events/public-domain";
import { DEFAULT_EMBED_ALLOWED_ORIGINS } from "@/modules/security/content-security-policy";
import { resolveBranding } from "@/modules/system-admin/branding-domain";
import { seededBranding } from "./support/seeded-branding";

/** Page copy and technical names read Platform settings (#2026, part 4c). Synthetic names only. */
const example = resolveBranding({ organizationName: "Riverside Union Conference", shortName: "Riverside Union", productName: "Riverside Events" });
const blank = resolveBranding(null);

describe("Square payment descriptions", () => {
  it("name the short name from the settings, and are neutral when none is stored", () => {
    expect(squarePaymentDescription(seededBranding, "WR26-0001")).toBe("Iowa-Missouri Conference registration WR26-0001");
    expect(squarePaymentDescription(example, "WR26-0001")).toBe("Riverside Union registration WR26-0001");
    expect(squarePaymentDescription(blank, "WR26-0001")).toBe("Events registration WR26-0001");
  });
});

describe("the central sender name in the branding", () => {
  it("is the stored name, or null when blank (the account email then falls back to the product name)", () => {
    expect(seededBranding.defaultSenderName).toBe("IMSDA Events");
    expect(resolveBranding({ defaultSenderName: "  Riverside Sender " }).defaultSenderName).toBe("Riverside Sender");
    expect(resolveBranding({ defaultSenderName: "  " }).defaultSenderName).toBeNull();
    expect(blank.defaultSenderName).toBeNull();
  });
});

describe("the role wording in front of a name", () => {
  it("is the short name, or 'conference' when none is stored", () => {
    expect(conferenceAdjective(seededBranding)).toBe("Iowa-Missouri Conference");
    expect(conferenceAdjective(example)).toBe("Riverside Union");
    expect(conferenceAdjective(blank)).toBe("conference");
  });
});

describe("the legacy event page link", () => {
  it("is built on the organization's own website from the settings, never a fixed host", () => {
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, seededBranding.publicWebsiteUrl).detailsUrl).toBe("https://imsda.org/event/womens-retreat-3/");
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, "https://www.riverside.example/").detailsUrl).toBe("https://www.riverside.example/event/womens-retreat-3/");
    expect(publicEventWebsiteLinks("womens-retreat-2026", null, blank.publicWebsiteUrl).detailsUrl).toBeNull();
  });
});

describe("the page policy default", () => {
  it("lets only this site frame an embed until an operator lists others", () => {
    expect(DEFAULT_EMBED_ALLOWED_ORIGINS).toBe("'self'");
  });
});

describe("source files changed in part 4c name no conference or product in their text", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
  const files = [
    "modules/access/passkeys.ts",
    "modules/attendee-accounts/passkeys.ts",
    "modules/access/mfa-service.ts",
    "modules/attendee-accounts/mfa-service.ts",
    "modules/access/no-access-copy.ts",
    "modules/access/request-security.ts",
    "modules/payments/square-hosted-repository.ts",
    "modules/payments/square-match-repository.ts",
    "modules/payments/square-reconciliation.ts",
    "modules/system-admin/system-report/square-tester.ts",
    "modules/event-info-cards/domain.ts",
    "modules/events/readiness.ts",
    "modules/events/settings-layout.ts",
    "modules/events/operational-readiness.ts",
    "components/communications-workspace.tsx",
    "components/people-workspace.tsx",
    "components/public-square-payment.tsx",
    "components/square-payment-matching.tsx",
    "components/install-card.tsx",
    "components/saved-app-guide.tsx",
    "components/login-form.tsx",
    "components/workspace-shell.tsx",
    "components/import-workspace.tsx",
    "components/announcement-broadcast-review.tsx",
    "components/club-assignments-workspace.tsx",
    "app/(workspace)/communications/page.tsx",
    "app/(workspace)/more/page.tsx",
    "app/(workspace)/overview/page.tsx",
    "app/(public)/clubs/page.tsx",
    "app/(public)/events/page.tsx",
    "components/public-home-page.tsx",
    "components/public-club-forms-view.tsx",
    "lib/brand.ts",
  ];
  for (const file of files) {
    it(file, () => {
      const text = read(file).replace(/\/brand\/imadventist-[\w-]+\.png/g, "");
      expect(text).not.toMatch(/IMAdventist|\bIMSDA\b|Iowa.Missouri|imsda\.org/i);
    });
  }
});
