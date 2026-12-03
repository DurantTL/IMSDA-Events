import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noAccessCopy as noAccessCopyFor, attendeeStaffPageCopy } from "@/modules/access/no-access-copy";
import { resolveBranding } from "@/modules/system-admin/branding-domain";
import { seededBranding } from "./support/seeded-branding";

// The seeded site's names (tests/support/seeded-branding.ts): "Iowa-Missouri Conference" is the short name.
const noAccessCopy = (input: Omit<Parameters<typeof noAccessCopyFor>[0], "branding">) => noAccessCopyFor({ ...input, branding: seededBranding });

describe("noAccessCopy (#1411 E6)", () => {
  const email = "staff@example.test";
  it("keeps the original copy when nothing is assigned", () => {
    expect(noAccessCopy({ from: "event-setup", hasEvents: false, email }).body).toContain("does not have an active event assignment");
  });
  it("names who to ask in each case, without repeating it in the body", () => {
    expect(noAccessCopy({ from: null, hasEvents: false, email }).whoToAsk).toBe("an Iowa-Missouri Conference event administrator");
    expect(noAccessCopy({ from: "event-setup", hasEvents: true, email }).whoToAsk).toBe("a system administrator");
    expect(noAccessCopy({ from: null, hasEvents: true, email }).body).not.toMatch(/\bask\b/i);
  });
  it("says event creation needs a system administrator only from event setup", () => {
    expect(noAccessCopy({ from: "event-setup", hasEvents: true, email }).heading).toContain("Creating events needs a system administrator");
    expect(noAccessCopy({ from: "event-setup", hasEvents: true, email }).body).toContain("New events are set up by Iowa-Missouri Conference system administrators");
    expect(noAccessCopy({ from: null, hasEvents: true, email }).heading).toContain("This page needs a system administrator");
    for (const from of ["event-setup", null]) {
      const copy = noAccessCopy({ from, hasEvents: true, email });
      expect(copy.body.toLowerCase()).not.toContain(copy.heading.toLowerCase());
    }
    expect(noAccessCopy({ from: "other", hasEvents: true, email }).showEvents).toBe(true);
  });

  it("tells a Clubs Administrator that System management needs a system administrator, with a way back to Club administration (from=system only)", () => {
    for (const hasEvents of [false, true]) {
      const copy = noAccessCopy({ from: "system", hasEvents, email, clubsAdmin: true });
      expect(copy.heading).toBe("System management needs a system administrator");
      expect(copy.whoToAsk).toBe("an Iowa-Missouri Conference system administrator");
      expect(copy.showClubs).toBe(true);
      expect(`${copy.heading} ${copy.body}`).not.toContain("event assignment");
      expect(copy.body).not.toMatch(/\bask\b/i);
    }
    const setup = noAccessCopy({ from: "event-setup", hasEvents: false, email, clubsAdmin: true });
    expect(setup.heading).toContain("Creating events needs a system administrator");
    expect(setup.showClubs).toBe(true);
  });

  it("does not give the System management copy to a Clubs Administrator for any other reason", () => {
    expect(noAccessCopy({ from: null, hasEvents: true, email, clubsAdmin: true }).heading).toBe("This page needs a system administrator");
    expect(noAccessCopy({ from: null, hasEvents: true, email, clubsAdmin: true }).showClubs).toBeUndefined();
  });

  it("leaves event staff copy unchanged", () => {
    expect(noAccessCopy({ from: null, hasEvents: false, email, clubsAdmin: false }).heading).toBe("No events are assigned");
    expect(noAccessCopy({ from: null, hasEvents: true, email }).showClubs).toBeUndefined();
  });

  it("offers Home to staff with no event, so the card is not a dead end (#1596)", () => {
    expect(noAccessCopy({ from: null, hasEvents: false, email }).showHome).toBe(true);
    expect(noAccessCopy({ from: null, hasEvents: true, email }).showHome).toBeUndefined();
    expect(noAccessCopy({ from: "event-setup", hasEvents: true, email }).showHome).toBeUndefined();
    const page = readFileSync(join(process.cwd(), "app/no-access/page.tsx"), "utf8");
    expect(page).toContain('{copy.showHome && <Link className="primary-button full-button" href="/home">Go to Home</Link>}');
  });
});

describe("noAccessCopy names the organization from the settings (#2026)", () => {
  const email = "staff@example.test";
  const cases = [
    ["an example name", resolveBranding({ shortName: "Riverside Union" }), "Riverside Union system administrators", "a Riverside Union system administrator"],
    ["a name starting with a vowel", resolveBranding({ shortName: "Eastern Mission" }), "Eastern Mission system administrators", "an Eastern Mission system administrator"],
    ["blank settings", resolveBranding(null), "conference system administrators", "a conference system administrator"],
  ] as const;

  for (const [label, branding, plural, singular] of cases) {
    it(`reads naturally with ${label}`, () => {
      const copies = [
        noAccessCopyFor({ from: "event-setup", hasEvents: true, email, branding }),
        noAccessCopyFor({ from: "system", hasEvents: true, email, clubsAdmin: true, branding }),
        noAccessCopyFor({ from: null, hasEvents: true, email, branding }),
        noAccessCopyFor({ from: null, hasEvents: false, email, branding }),
        attendeeStaffPageCopy(email, branding),
      ];
      const text = copies.map((copy) => `${copy.body} ${copy.whoToAsk}`).join("\n");
      expect(text).toContain(plural);
      expect(copies[1]!.whoToAsk).toBe(singular);
      expect(text).not.toMatch(/undefined|\bthe the\b|IMSDA|IMAdventist/i);
    });
  }
});

