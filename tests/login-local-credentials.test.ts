import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

/**
 * The seeded local sign-in (#688, audit F19): the strings must not live in the client module. Since #554 slice (e)
 * the one sign-in form no longer shows a "Local test account" box, and /login only redirects. Everything is synthetic.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  permanentRedirect: vi.fn(),
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import * as loginFormModule from "@/components/login-form";
import { LOCAL_DEMO_EMAIL, LOCAL_DEMO_PASSWORD } from "@/modules/access/local-demo-credentials";

describe("local test credentials", () => {
  it("keeps the credentials out of the client module", () => {
    expect(loginFormModule).not.toHaveProperty("LOCAL_DEMO_EMAIL");
    expect(loginFormModule).not.toHaveProperty("LOCAL_DEMO_PASSWORD");
    const source = readFileSync("components/login-form.tsx", "utf8");
    expect(source).not.toContain(LOCAL_DEMO_EMAIL);
    expect(source).not.toContain(LOCAL_DEMO_PASSWORD);
  });

  it("the sign-in pages never show them", () => {
    for (const file of ["app/sign-in/page.tsx", "app/login/page.tsx", "app/(public)/account/sign-in/page.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("local-demo-credentials");
      expect(source, file).not.toContain("Local test account");
    }
  });
});
