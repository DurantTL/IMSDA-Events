import type { ReactNode } from "react";
import { BrandLink } from "@/components/brand-link";
import { PublicBarHelp } from "@/components/public-bar-help";
import { publicExploreLinks, type PublicExploreCurrent } from "@/components/public-explore-nav";
import { PublicHeaderSessionLinks } from "@/components/public-header-session-links";
import { SharedTopBar } from "@/components/shared-top-bar";

/** The Help button and the Sign in / My account links as props, for a client component that draws its own `SharedTopBar` (the registration form). */
export function publicTopBarSlots(): { help: ReactNode; account: ReactNode } {
  return { help: <PublicBarHelp />, account: <PublicHeaderSessionLinks navLinks={[]} /> };
}

/**
 * The top bar of the public site, sign-in and registration pages: `SharedTopBar` with the public tabs, Help, and Sign in
 * or My account. `current` is the section being viewed; pages that pass it are the discovery pages, whose logo goes Home
 * (A7). Everything else (sign-in, registration) leaves it out and the logo goes to the calendar. `brandAddon` is the
 * small pill beside the logo on registration pages. `hideAccount` drops the account button on the sign-in family. The page's own band (hero) goes below the bar.
 */
export function PublicSiteBar({
  current,
  currentKind,
  brandAddon,
  hideAccount = false,
}: {
  current?: PublicExploreCurrent;
  currentKind?: "page" | "location";
  brandAddon?: ReactNode;
  /** Leave out the Sign in / My account button (the sign-in style pages: a Sign in button on the sign-in page is redundant). Help stays. */
  hideAccount?: boolean;
}) {
  return (
    <SharedTopBar
      account={hideAccount ? undefined : <PublicHeaderSessionLinks navLinks={[]} />}
      brand={current
        ? <BrandLink aria-current={current === "home" ? currentKind ?? "page" : undefined} className="public-registration-brand public-event-brand-link" destination="home" wordmark />
        : <BrandLink className="public-registration-brand public-event-brand-link" wordmark />}
      brandAddon={brandAddon}
      help={<PublicBarHelp />}
      links={publicExploreLinks(current, currentKind)}
    />
  );
}
