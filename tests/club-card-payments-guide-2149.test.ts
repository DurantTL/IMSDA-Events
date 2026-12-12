import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { cardPaymentsGuideSteps, ClubCardPaymentsGuide, conferenceContactPlaceholder } from "@/components/club-card-payments-guide";

/** The club card payments setup guide (#2149): words only, marked placeholders, plain language. */
describe("club card payments guide", () => {
  const render = (pictures: boolean, helpLink: boolean) =>
    renderToStaticMarkup(createElement(ClubCardPaymentsGuide, { organizationId: "club-a", pictures, helpLink }));

  it("shows every step, the contact placeholder and a link to the help page", () => {
    const html = render(false, true);
    for (const step of cardPaymentsGuideSteps) expect(html).toContain(step.title.replace(/'/g, "&#x27;"));
    expect(html).toContain("Need help?");
    expect(html).toContain(conferenceContactPlaceholder.replace(/'/g, "&#x27;"));
    expect(html).toContain('href="/account/clubs/club-a/card-payments/help"');
    expect(html).not.toContain("[Screenshot");
  });

  it("marks a picture placeholder for each step on the help page", () => {
    const html = render(true, false);
    expect(html.match(/\[Screenshot:/g)).toHaveLength(cardPaymentsGuideSteps.length);
    expect(html).not.toContain("/card-payments/help");
  });

  it("keeps technical words off the club page", () => {
    const html = render(true, true).toLowerCase();
    for (const word of ["webhook", "oauth", "api key", "token"]) expect(html).not.toContain(word);
  });
});
