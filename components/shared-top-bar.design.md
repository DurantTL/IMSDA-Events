The one top bar. It is the same on the public site, sign-in and registration pages, and the account shell (family account, club portal, Area Coordinator) reuses it. Staff keep their own shell. Three headers instead of seven (approved by Caleb, Dec 7, 2026).

- **Left to right:** the logo (`BrandLink`, with the "IMAdventist / Events" wordmark), an optional small pill beside it, the tabs, a **Help** button, then the account button (**Sign in**, **My account**, or in the account shell **Sign out** / **Your account**).
- **Tabs:** 44px tall navy text; the current one has a 3px `--imsda-gold` underline and `aria-current` ("page", or "location" for a page inside that section). The tabs are one `<nav>` landmark named by `navLabel` ("Explore" on the public site).
- **Main button:** the account button that signs someone in is `--imsda-navy` with white text, `--radius-element`, 44px tall. The other session links are quiet navy text.
- **Help:** the shared Forms help popup under the name "Help" (`FormsHelp` with `label="Help"`). It is always in the bar, never in the menu.
- **Phone (760px and narrower):** the logo, Help as an icon with the name "Help", and a **Menu** button (`aria-expanded`, closes on Escape and on choosing a link). The tabs and the account button are in the panel the Menu button opens. Under 420px the wordmark shrinks; under 380px the pill drops under the logo.
- **Target size:** every control is at least 44px.
- **Under the bar:** the page's own band (navy hero, stepper, announcements strip) belongs to the page, not the bar. The bar is not sticky.
- **Registration pages:** the pill keeps its words ("Secure event registration", "Event waitlist", "Registration received"). The event's "Registration look" colours do not change the bar.

Using it: `components/shared-top-bar.tsx` draws nothing of its own. Pass `brand` (the logo link), `brandAddon` (the pill), `navLabel`, `links` (`{ label, href, current?, plain? }`; `plain` renders a plain `<a>` for a page with its own Content-Security-Policy), `help`, `account` and `menuLabel`. `components/public-site-bar.tsx` is the public version: `<PublicSiteBar current="events" />` on a page, or `publicTopBarSlots()` for a client component that draws its own bar (the registration form). The account shell passes its own links and account button to the same component.
