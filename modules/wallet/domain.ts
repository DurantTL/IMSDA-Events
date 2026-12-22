export const WALLET_MODULE_KEY = "wallet-passes";

export const walletProviderSlugs = ["apple", "google"] as const;
export type WalletProviderSlug = (typeof walletProviderSlugs)[number];

export const walletProviderLabels: Record<WalletProviderSlug, string> = {
  apple: "Add to Apple Wallet",
  google: "Add to Google Wallet",
};

export function isWalletProviderSlug(value: string): value is WalletProviderSlug {
  return (walletProviderSlugs as readonly string[]).includes(value);
}
