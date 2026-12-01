import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in to edit your profile",
  robots: { index: false, follow: false },
};

/**
 * Where a signed-out visitor to `/profile` used to land (#543). Since #554 slice (e) there is one sign-in, so this
 * is a permanent redirect to it, coming back to `/profile` afterwards.
 */
export default async function ProfileSignInPage(): Promise<never> {
  permanentRedirect("/sign-in?next=%2Fprofile");
}
