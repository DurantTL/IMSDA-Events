import { describe, expect, it } from "vitest";
import { clubJumpLinks, clubPortalNavItems, clubReporterNavItems, flattenNavItems } from "@/modules/club-rosters/portal-nav";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** The club portal menu (#644): renamed, combined and grouped, with the same destinations per role as before. Synthetic ids only. */

const base = "/account/clubs/club-1";
type Role = Parameters<typeof clubCapabilities>[0];
const nav = (role: Role) => clubPortalNavItems({ base, role, capabilities: clubCapabilities(role) });
const hrefs = (role: Role) => flattenNavItems(nav(role)).map((item) => item.href.replace(base, "") || "/");

describe("club portal menu (#644)", () => {
  it("gives a director seven tabs: Home, Roster, Events, Records, Orders and Club settings (Club tools when on)", () => {
    const items = nav("DIRECTOR");
    expect(items.map((item) => item.label)).toEqual(["Home", "Roster", "Events", "Records", "Orders", "Club settings"]);
    expect(clubPortalNavItems({ base, role: "DIRECTOR", capabilities: clubCapabilities("DIRECTOR"), clubTools: true }).map((item) => item.label)).toEqual(["Home", "Roster", "Events", "Records", "Orders", "Club tools", "Club settings"]);
    expect(flattenNavItems(items).find((item) => item.label === "Class tracking")?.href).toBe(`${base}/class-tracking`);
    expect(items.find((item) => item.label === "Club settings")?.href).toBe(`${base}/club-info`);
  });

  it("holds Roster, Honors and Class tracking under the Roster tab, and Monthly Records, Forms and Health under Records", () => {
    const items = nav("DIRECTOR");
    const rosterTab = items.find((item) => item.label === "Roster")!;
    expect(rosterTab.pills?.map((pill) => pill.label)).toEqual(["Roster", "Honors", "Class tracking"]);
    expect(rosterTab.href).toBe(`${base}/roster`);
    const recordsTab = items.find((item) => item.label === "Records")!;
    expect(recordsTab.pills?.map((pill) => pill.label)).toEqual(["Monthly Records", "Forms", "Health"]);
    expect(recordsTab.href).toBe(`${base}/records`);
  });

  it("calls the events tab Events and uses no old labels", () => {
    const labels = flattenNavItems(nav("DIRECTOR")).map((item) => item.label);
    expect(labels).toContain("Events");
    for (const old of ["Club events", "Events & classes", "Earned awards", "Club admins", "Club profile", "Club info", "Club home"]) expect(labels).not.toContain(old);
  });

  it("links the Records tab to its first visible pill, and draws no pill row for a single pill or no tab for none", () => {
    const only = (capabilities: Partial<ReturnType<typeof clubCapabilities>>, role: Role = "DIRECTOR") => clubPortalNavItems({ base, role, capabilities: { ...clubCapabilities(role), ...capabilities } }).find((item) => item.label === "Records");
    expect(only({ submitReports: false })?.href).toBe(`${base}/forms`);
    expect(only({ submitReports: false })?.pills?.map((pill) => pill.label)).toEqual(["Forms", "Health"]);
    const solo = only({}, "REGISTRAR");
    expect(solo).toBeUndefined();
    const monthlyOnly = only({ submitReports: true }, "REGISTRAR");
    expect(monthlyOnly?.href).toBe(`${base}/records`);
    expect(monthlyOnly?.pills).toBeUndefined();
    expect(only({ submitReports: false }, "REGISTRAR")).toBeUndefined();
  });

  it("jumps from Home to Roster, Honors, Class tracking, Monthly Records, Forms and Health, each only for the roles that have it", () => {
    const jump = (role: Role) => clubJumpLinks(nav(role)).map((link) => link.label);
    expect(jump("DIRECTOR")).toEqual(["Roster", "Honors", "Class tracking", "Monthly Records", "Forms", "Health"]);
    expect(jump("REGISTRAR")).toEqual(["Roster", "Honors", "Class tracking"]);
    expect(clubJumpLinks(clubReporterNavItems({ base, capabilities: clubCapabilities("REPORTER") })).map((link) => link.label)).toEqual(["Monthly Records"]);
  });

  it("gives each role exactly the destinations it had before, with Club settings standing for team and profile", () => {
    const everything = ["/", "/roster", "/honors", "/class-tracking", "/events", "/records", "/forms", "/health", "/orders", "/club-info"];
    expect(hrefs("DIRECTOR")).toEqual(everything);
    expect(hrefs("DEPUTY")).toEqual(everything);
    // A registrar: no forms or health, no notes or reports, no club info.
    expect(hrefs("REGISTRAR")).toEqual(["/", "/roster", "/honors", "/class-tracking", "/events", "/orders"]);
  });

  it("has one Monthly Records item and no separate notes or reports items (#653)", () => {
    const labels = flattenNavItems(nav("DIRECTOR")).map((item) => item.label);
    expect(labels).toContain("Monthly Records");
    expect(labels).not.toContain("Meeting notes");
    expect(labels).not.toContain("Monthly reports");
  });

  it("has no People heading and no Honors & class reports item (#701)", () => {
    for (const role of ["DIRECTOR", "DEPUTY", "REGISTRAR"] as const) {
      const items = nav(role);
      expect(items.find((item) => item.label === "Honors & class reports")).toBeUndefined();
      expect(items.some((item) => item.href === `${base}/exports`)).toBe(false);
      for (const item of items.filter((entry) => entry.group)) expect(item.hideGroupLabel).toBe(true);
    }
  });

  it("hides groups with no visible items for a registrar", () => {
    const groups = new Set(nav("REGISTRAR").map((item) => item.group));
    expect(groups.has("Club")).toBe(false);
    expect(groups.has("Orders")).toBe(true);
  });

  it("gives a reporter without roster access Home plus Monthly Records", () => {
    const items = clubReporterNavItems({ base, capabilities: clubCapabilities("REPORTER") });
    expect(items.map((item) => item.href.replace(base, "") || "/")).toEqual(["/", "/records"]);
    expect(items.map((item) => item.label)).toEqual(["Home", "Monthly Records"]);
  });
});
