import type { EmailLayoutSettings } from "@/modules/communications/email-layout-domain";

/** Synthetic Platform settings for the email layout tests: the values the seeded site holds (prisma/seed.ts, Caleb's names of November 2026), set explicitly (#2026). */
export const SEEDED_EMAIL_LAYOUT_SETTINGS: EmailLayoutSettings = {
  headerName: "IMSDA Events",
  clubHeaderName: "IMSDA Events",
  helpEmail: "support@imsda.org",
  helpPhone: "(515) 223-1197",
  organizationName: "Iowa-Missouri Conference of Seventh-day Adventists",
  regionLine: "Iowa and Missouri",
  logoUrl: null,
  productName: "IMAdventist",
};
