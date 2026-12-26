import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExactNames } from "@/components/exact-value";
import { HonorsPrintReport } from "@/components/honors-print-report";

/** Honor names stay as in English: a browser translator must not change them (#2055). */
describe("honor names are not translated (#2055)", () => {
  it("marks each honor name in the printed honors report, for the club and one member", () => {
    const club = renderToStaticMarkup(createElement(HonorsPrintReport, {
      scope: "CLUB", clubName: "Synthetic Club", clubYear: "2026-27", honors: [{ honorName: "Knot Tying", count: 2 }],
    }));
    expect(club).toContain('<td translate="no">Knot Tying</td><td>2</td>');
    const member = renderToStaticMarkup(createElement(HonorsPrintReport, {
      scope: "MEMBER", clubName: "Synthetic Club", clubYear: "2026-27", memberLabel: "Alex Sample", honors: [{ honorName: "Knot Tying", completionDate: "2026-09-01" }],
    }));
    expect(member).toContain('<td translate="no">Knot Tying</td>');
  });

  it("marks only the names inside a sentence, leaving the words and the text as they were", () => {
    const html = renderToStaticMarkup(createElement(ExactNames, {
      names: ["Knots", "Knots (Advanced)", "", null],
      text: "Knots (Advanced) is full. Choose Knots instead.",
    }));
    expect(html).toBe('<span translate="no">Knots (Advanced)</span> is full. Choose <span translate="no">Knots</span> instead.');
    expect(renderToStaticMarkup(createElement(ExactNames, { names: [], text: "Saved." }))).toBe("Saved.");
  });

  it("does not mark a name found inside a longer word", () => {
    expect(renderToStaticMarkup(createElement(ExactNames, { names: ["Art"], text: "Start Art, then Arts." })))
      .toBe('Start <span translate="no">Art</span>, then Arts.');
  });

  const places: Array<[string, string]> = [
    ["components/auto-event-info-cards.tsx", '<strong translate="no">{entry.honorName}</strong>'],
    ["components/honor-pill-list.tsx", '<span className="honor-pill-text" translate="no">{honor.honorName}</span>'],
    ["components/class-pick-fields.tsx", 'key={offering.id} translate="no" value={offering.id}>'],
    ["components/parent-signup-form.tsx", 'translate="no" value={option.id}>{option.label}'],
    ["components/honor-combobox.tsx", '<span translate={choice.id ? "no" : undefined}>{choice.name}</span>'],
    ["components/honors-schedule-board.tsx", '<span translate="no">{card.title}</span>'],
    ["app/(public)/account/(portal)/clubs/[organizationId]/certificates/print/page.tsx", '<p className={styles.what} translate="no">{sheet.title}</p>'],
    ["app/(public)/account/(portal)/clubs/[organizationId]/events/[eventId]/schedule/page.tsx", '<span translate="no">{offering.honorName}</span>'],
    ["app/(public)/account/(portal)/clubs/[organizationId]/honors/[honorId]/page.tsx", '<h2 translate="no">{honor.name}</h2>'],
    ["app/(workspace)/more/honors/rosters/page.tsx", '<span translate="no">{roster.offering.honorName}</span>'],
    ["app/(workspace)/admin/honors/[honorId]/page.tsx", "exactName: true"],
  ];
  it.each(places)("%s keeps the honor name marked", (file, marked) => {
    expect(readFileSync(path.join(process.cwd(), file), "utf8")).toContain(marked);
  });
});
