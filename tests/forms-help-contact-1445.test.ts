import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), logError: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ platformSettings: { findUnique: mocks.findUnique } }) }));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError, logInfo: vi.fn(), logWarn: vi.fn() }));

import { getFormsHelpContact } from "@/modules/system-admin/platform-settings";
import { resolveFormsHelpContact, telHref } from "@/modules/system-admin/forms-help-contact";

/** The Forms help contact (#1445): the email footer help contact (#1443) first, per-field fallback, never throws. Synthetic data only. */
describe("Forms help contact", () => {
  it("reads the email footer help contact, not the homepage one", async () => {
    mocks.findUnique.mockResolvedValue({ emailHelpEmail: "footer@example.test", emailHelpPhone: "(515) 555-0122" });
    expect(await getFormsHelpContact()).toEqual({ email: "footer@example.test", phone: "(515) 555-0122" });
    expect(mocks.findUnique.mock.calls.at(-1)?.[0].select).toMatchObject({ emailHelpEmail: true, emailHelpPhone: true });
  });
  it("uses the settings when present", async () => {
    mocks.findUnique.mockResolvedValue({ emailHelpEmail: " a@example.test ", emailHelpPhone: "(515) 555-0111" });
    expect(await getFormsHelpContact()).toEqual({ email: "a@example.test", phone: "(515) 555-0111" });
  });
  it("falls back per field when absent", async () => {
    mocks.findUnique.mockResolvedValue({ emailHelpEmail: null, emailHelpPhone: "(515) 555-0111" });
    expect(await getFormsHelpContact()).toEqual({ email: null, phone: "(515) 555-0111" });
    mocks.findUnique.mockResolvedValue(null);
    expect(await getFormsHelpContact()).toEqual({ email: null, phone: null });
  });
  it("falls back to the homepage help contact, then to nothing: no organization's office is ever invented (#2026)", async () => {
    mocks.findUnique.mockResolvedValue({ emailHelpEmail: null, emailHelpPhone: null, publicHelpEmail: "front@example.test", publicHelpPhone: "(515) 555-0133" });
    expect(await getFormsHelpContact()).toEqual({ email: "front@example.test", phone: "(515) 555-0133" });
    expect(resolveFormsHelpContact({}, { email: " a@example.test ", phone: null })).toEqual({ email: "a@example.test", phone: null });
  });
  it("shows nothing and does not throw when the read fails", async () => {
    mocks.findUnique.mockRejectedValue(new Error("db down"));
    expect(await getFormsHelpContact()).toEqual({ email: null, phone: null });
  });
  it("shows nothing when the database client cannot be made", async () => {
    mocks.findUnique.mockImplementation(() => { throw new Error("no client"); });
    expect(await getFormsHelpContact()).toEqual({ email: null, phone: null });
  });
  it("builds the tel link from the digits", () => {
    expect(telHref("(515) 223-1197")).toBe("tel:+15152231197");
    expect(telHref("1-515-223-1197")).toBe("tel:+15152231197");
    expect(resolveFormsHelpContact({ email: " ", phone: "" }).email).toBeNull();
  });
});

