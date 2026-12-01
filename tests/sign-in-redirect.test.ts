import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #554 slice (e): /login and /account/sign-in are permanent redirects to /sign-in, carrying `next`, `error` and
 * the staff-intent flag, so old bookmarks and return URLs keep working.
 */

const mocks = vi.hoisted(() => ({ permanentRedirect: vi.fn(), redirect: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ permanentRedirect: mocks.permanentRedirect, redirect: mocks.redirect }));

import { unifiedSignInPathFor } from "@/modules/account-merge/sign-in-redirect";
import LoginPage from "@/app/login/page";
import AttendeeSignInPage from "@/app/(public)/account/sign-in/page";

beforeEach(() => vi.clearAllMocks());

describe("unifiedSignInPathFor", () => {
  it("carries next and error, and drops anything else or repeated", () => {
    expect(unifiedSignInPathFor({})).toBe("/sign-in");
    expect(unifiedSignInPathFor({ next: "/overview" })).toBe("/sign-in?next=%2Foverview");
    expect(unifiedSignInPathFor({ error: "google-expired", next: "/account/profile" })).toBe("/sign-in?next=%2Faccount%2Fprofile&error=google-expired");
    expect(unifiedSignInPathFor({ next: ["/a", "/b"], other: "x" })).toBe("/sign-in");
  });

  it("carries the staff intent flag only as staff=1 (#1637)", () => {
    expect(unifiedSignInPathFor({ staff: "1" })).toBe("/sign-in?staff=1");
    expect(unifiedSignInPathFor({ staff: "0" })).toBe("/sign-in");
    expect(unifiedSignInPathFor({ staff: ["1", "1"] })).toBe("/sign-in");
    expect(unifiedSignInPathFor({ next: "/overview", staff: "1" })).toBe("/sign-in?next=%2Foverview&staff=1");
  });
});

describe.each([
  ["/login", LoginPage],
  ["/account/sign-in", AttendeeSignInPage],
])("%s", (_path, Page) => {
  const visit = (params: Record<string, string | string[] | undefined>) =>
    (Page as (props: { searchParams: Promise<typeof params> }) => Promise<unknown>)({ searchParams: Promise.resolve(params) });

  it("is a permanent redirect to /sign-in with no params", async () => {
    await visit({});
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/sign-in");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("carries next and error", async () => {
    await visit({ next: "/overview", error: "google-expired" });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/sign-in?next=%2Foverview&error=google-expired");
  });

  it("carries the staff intent flag, and a repeated parameter is dropped (#1637)", async () => {
    await visit({ next: "/overview", staff: "1" });
    expect(mocks.permanentRedirect).toHaveBeenCalledWith("/sign-in?next=%2Foverview&staff=1");
    await visit({ next: ["/a", "/b"], staff: "yes" });
    expect(mocks.permanentRedirect).toHaveBeenLastCalledWith("/sign-in");
  });
});
