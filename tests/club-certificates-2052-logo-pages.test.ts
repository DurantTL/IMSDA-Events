import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Logo choice on the club certificate print page (#2052): its links, defaults and the printed image. Synthetic data only. */

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  loadCertificatePreview: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/modules/system-admin/branding", () => import("./support/seeded-branding").then((m) => m.seededBrandingModule()));
vi.mock("@/components/club-access-closed", () => ({ clubAccessClosed: () => null }));
vi.mock("@/modules/club-rosters/access", () => ({ getRosterAccessStateForPage: mocks.access }));
vi.mock("@/modules/club-certificates/actor", () => ({ certificateActor: () => ({ userId: "u-1" }) }));
vi.mock("@/modules/club-certificates/qr", () => ({
  certificateQr: () => ({ size: 1, path: "M0 0h1v1h-1z" }),
  certificateVerifyHost: () => "events.imsda.test",
  certificateVerifyUrl: (code: string) => `https://events.imsda.test/verify/${code}`,
}));
vi.mock("@/modules/club-certificates/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-certificates/repository")>("@/modules/club-certificates/repository");
  return { ...actual, loadCertificatePreview: mocks.loadCertificatePreview };
});

import ClubCertificatePrintPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/certificates/print/page";

const sheet = { key: "k-1", code: "ABCD2345", personId: "p-1", firstName: "Ann", lastName: "Example", title: "Archery", kind: "HONOR", completedOn: "2026-10-04" };
const render = async (clubKind: string | null, searchParams: Record<string, string | string[]>) => {
  mocks.loadCertificatePreview.mockResolvedValue({ clubName: "Test Club", clubKind, sheets: [sheet] });
  return renderToStaticMarkup((await ClubCertificatePrintPage({ params: Promise.resolve({ organizationId: "club-1" }), searchParams: Promise.resolve(searchParams) })) as ReactElement);
};
const decoded = (html: string) => decodeURIComponent(html.replace(/&amp;/g, "&"));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ state: "OPEN", capabilities: { editProfile: true }, actor: { kind: "attendee", userId: "u-1" } });
});

describe("the club certificate print page's Logo choice", () => {
  it("offers every logo, marks the club's own as chosen, and prints it", async () => {
    const html = await render("PATHFINDER", { items: "k-1" });
    expect(html).toContain('aria-label="Logo"');
    for (const label of ["IMAdventist", "Pathfinder", "Adventurer", "Teen Leadership Training"]) expect(html).toContain(label);
    expect(html).toMatch(/aria-current="true"[^>]*href="[^"]*logo=pathfinder/);
    expect(decoded(html)).toContain("/club-logos/pathfinder.png");
    expect(decoded(html)).not.toContain("imadventist-symbol");
  });

  it("defaults an adventurer club to its logo and an unknown kind to the IMAdventist symbol", async () => {
    expect(decoded(await render("ADVENTURER", { items: "k-1" }))).toContain("/club-logos/adventurer.png");
    expect(decoded(await render(null, { items: "k-1" }))).toContain("/brand/imadventist-symbol.png");
  });

  it("prints the chosen logo and keeps the layout and the picked items in the logo links", async () => {
    const html = await render("PATHFINDER", { items: ["k-1", "k-2"], layout: "4", logo: "tlt" });
    expect(decoded(html)).toContain("/club-logos/tlt.png");
    expect(decoded(html)).not.toContain("/club-logos/pathfinder.png");
    expect(html).toMatch(/aria-current="true"[^>]*href="[^"]*logo=tlt/);
    expect(html).toMatch(/href="\/account\/clubs\/club-1\/certificates\/print\?items=k-1&amp;items=k-2&amp;layout=4&amp;logo=adventurer"/);
  });

  it("keeps an explicit logo in the layout links, and adds none when the club's own is used", async () => {
    const withLogo = await render("PATHFINDER", { items: "k-1", logo: "adventurer", layout: "2" });
    expect(withLogo).toMatch(/href="\/account\/clubs\/club-1\/certificates\/print\?items=k-1&amp;layout=4&amp;logo=adventurer"/);
    expect(withLogo).toMatch(/href="\/account\/clubs\/club-1\/certificates\/print\?items=k-1&amp;logo=adventurer"/);
    const own = await render("PATHFINDER", { items: "k-1", layout: "2" });
    expect(own).toMatch(/href="\/account\/clubs\/club-1\/certificates\/print\?items=k-1&amp;layout=4"/);
  });

  it("ignores an unknown logo and uses the club's own", async () => {
    expect(decoded(await render("ADVENTURER", { items: "k-1", logo: "evil" }))).toContain("/club-logos/adventurer.png");
  });
});
