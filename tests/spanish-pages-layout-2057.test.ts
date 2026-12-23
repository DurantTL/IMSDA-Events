import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_COMING_SOON_TEXT, AccountComingSoonNotice } from "@/components/account-coming-soon-notice";
import { PageLanguage } from "@/components/i18n/page-language";
import { en } from "@/modules/i18n/messages/en";
import { es } from "@/modules/i18n/messages/es";
import { TRANSLATED_PAGE_HEADER } from "@/modules/i18n/paths";

const mocks = vi.hoisted(() => ({ header: vi.fn(), pageLanguage: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: mocks.header }) }));
vi.mock("@/modules/i18n/server", () => ({ getPageLanguage: mocks.pageLanguage }));
vi.mock("@/modules/security/request-nonce", () => ({ getRequestNonce: async () => "nonce" }));
vi.mock("@/modules/events/event-site-request", () => ({ isEventSiteRequest: async () => false }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({}) }));

import RootLayout from "@/app/layout";

const htmlLang = async () => ((await RootLayout({ children: null })) as { props: { lang: string } }).props.lang;

beforeEach(() => {
  mocks.header.mockReset().mockReturnValue(null);
  mocks.pageLanguage.mockReset().mockResolvedValue({ language: "es", offered: true });
});

describe("<html lang> in the root layout (#2057)", () => {
  it("is English without the translated-page mark, even with Spanish chosen", async () => {
    expect(await htmlLang()).toBe("en");
    expect(mocks.pageLanguage).not.toHaveBeenCalled();
  });

  it("is the page's language on a marked request", async () => {
    mocks.header.mockImplementation((name: string) => (name === TRANSLATED_PAGE_HEADER ? "1" : null));
    expect(await htmlLang()).toBe("es");
    mocks.pageLanguage.mockResolvedValue({ language: "en", offered: true });
    expect(await htmlLang()).toBe("en");
  });
});

describe("shared parts that public registration also draws (#2057)", () => {
  const notice = (language?: "en" | "es") => renderToStaticMarkup(language
    ? createElement(PageLanguage, { language } as Parameters<typeof PageLanguage>[0], createElement(AccountComingSoonNotice))
    : createElement(AccountComingSoonNotice));

  it("show English outside a Spanish page and Spanish inside one", () => {
    expect(en["common.comingSoon"]).toBe(ACCOUNT_COMING_SOON_TEXT);
    expect(notice()).toBe(notice("en"));
    expect(notice("es")).toContain(es["common.comingSoon"]);
  });

  it.each(["account-coming-soon-notice.tsx", "back-to-events-link.tsx", "i18n/shared-words.ts"])("%s pulls in no message files", (file) => {
    expect(readFileSync(`components/${file}`, "utf8")).not.toMatch(/modules\/i18n|page-language/);
  });
});
