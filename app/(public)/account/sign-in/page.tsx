import type { Metadata } from "next";
import { permanentRedirectToSignIn } from "@/modules/account-merge/sign-in-redirect";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

/** The old registrant sign-in address. Everyone signs in at /sign-in now (#554, ADR 0013, slice (e)). */
export default async function AttendeeSignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  permanentRedirectToSignIn(await searchParams);
}
