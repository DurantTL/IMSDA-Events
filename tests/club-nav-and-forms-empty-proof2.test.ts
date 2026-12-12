import { describe, expect, it } from "vitest";
import { isAccountNavItemActive } from "@/components/account-nav-model";
import { clubFormsNothingYet } from "@/modules/club-forms/forms-page-empty";
import { clubPortalNavItems } from "@/modules/club-rosters/portal-nav";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Which tab lights on a club tool page, and when the Forms tab shows "Getting started". Synthetic ids only. */

const base = "/account/clubs/club-1";
const items = clubPortalNavItems({ base, role: "DIRECTOR", capabilities: clubCapabilities("DIRECTOR"), clubTools: true });
const lit = (pathname: string) => items.filter((item) => isAccountNavItemActive(pathname, item)).map((item) => item.label);

describe("club tab highlight on tool pages", () => {
  it("lights Club tools, and only Club tools, on a tool page", () => {
    expect(lit(`${base}/certificates`)).toEqual(["Club tools"]);
    expect(lit(`${base}/certificates/print`)).toEqual(["Club tools"]);
    expect(lit(`${base}/roster-health`)).toEqual(["Club tools"]);
    expect(lit(`${base}/tools`)).toEqual(["Club tools"]);
  });
  it("keeps Roster lit on its own pages", () => {
    expect(lit(`${base}/roster`)).toEqual(["Roster"]);
    expect(lit(`${base}/roster/abc`)).toEqual(["Roster"]);
  });
});

describe("the Forms tab's empty state", () => {
  const empty = { templateCount: 0, slipEnabled: false, outingCount: 0, madeFormCount: 0, madeFormsRefused: false, submissionCount: 0, linkCount: 0 };
  it("is empty for a club with nothing", () => {
    expect(clubFormsNothingYet(empty)).toBe(true);
  });
  it("is not empty when made forms were refused (staff acting as the director)", () => {
    expect(clubFormsNothingYet({ ...empty, madeFormsRefused: true })).toBe(false);
  });
  it.each([
    ["a template", { templateCount: 1 }],
    ["the permission slip turned on", { slipEnabled: true }],
    ["an outing", { outingCount: 1 }],
    ["a made form", { madeFormCount: 1 }],
    ["a submission", { submissionCount: 1 }],
    ["a link", { linkCount: 1 }],
  ])("is not empty with %s", (_name, patch) => {
    expect(clubFormsNothingYet({ ...empty, ...patch })).toBe(false);
  });
});
