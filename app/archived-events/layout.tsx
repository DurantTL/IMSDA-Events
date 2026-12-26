import { PageUseBeacon } from "@/components/page-use-beacon";

/** A signed-in staff page outside the workspace layout, so it counts its own page use. */
export default function SignedInPageLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <PageUseBeacon />
    </>
  );
}
