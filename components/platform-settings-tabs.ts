/** The four Platform settings tabs (design change 5, rule L17). A plain module, so the server page can read the address with it. */
export type PlatformTab = "organization" | "events" | "emails" | "alerts";
export const platformTabs: readonly { key: PlatformTab; label: string }[] = [
  { key: "organization", label: "Organization" },
  { key: "events", label: "Events" },
  { key: "emails", label: "Emails and invoices" },
  { key: "alerts", label: "Alerts and technical" },
];
export function platformTabFromParam(value: string | undefined): PlatformTab {
  return platformTabs.find((tab) => tab.key === value)?.key ?? "organization";
}
