import { PageUseBeacon } from "@/components/page-use-beacon";

/** The signed-in event pages sit outside the account portal layout, so they count their own page use. */
export default function AccountEventsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <PageUseBeacon />
    </>
  );
}
