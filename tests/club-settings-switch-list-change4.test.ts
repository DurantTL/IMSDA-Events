import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClubTools } from "@/components/club-tools";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubOptionalFeatureDefinitions, clubSwitchLines } from "@/modules/club-features/domain";

describe("Club settings switch list (design change 4)", () => {
  it("has a short line for every switch, shorter than the full explanation", () => {
    for (const key of CLUB_OPTIONAL_FEATURE_KEYS) {
      expect(clubSwitchLines[key].length).toBeGreaterThan(10);
      expect(clubSwitchLines[key].length).toBeLessThan(clubOptionalFeatureDefinitions[key].description.length);
    }
  });

  it("keeps the full explanation on the Club tools tiles, turned on or off", () => {
    const view = { on: [{ key: "roster-health-flags", status: "" }], available: ["club-ledger"] } as never;
    const html = renderToStaticMarkup(createElement(ClubTools, { base: "/account/clubs/club-1", view }));
    expect(html).toContain(clubOptionalFeatureDefinitions["roster-health-flags"].description.slice(0, 40));
    expect(html).toContain(clubOptionalFeatureDefinitions["club-ledger"].description.slice(0, 40));
  });
});
