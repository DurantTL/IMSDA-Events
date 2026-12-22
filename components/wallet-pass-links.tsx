import { walletProviderLabels, type WalletProviderSlug } from "@/modules/wallet/domain";
import styles from "./wallet-pass-links.module.css";

/** The optional wallet buttons under a ticket's QR code (#267). Renders nothing until the event offers a provider. */
export function WalletPassLinks({ providers, basePath, attendeeName }: { providers: WalletProviderSlug[]; basePath: string; attendeeName: string }) {
  if (providers.length === 0) return null;
  return (
    <p className={styles.links}>
      {providers.map((provider) => (
        // A plain link: the response is a pass file or a redirect to Google, not a page.
        <a className="secondary-button" href={`${basePath}/${provider}`} key={provider} rel="nofollow">
          {walletProviderLabels[provider]}
          <span className="sr-only"> for {attendeeName}</span>
        </a>
      ))}
      {providers.includes("google") && <small className={styles.note}>Adding to Google Wallet sends the name on this ticket to Google.</small>}
    </p>
  );
}
