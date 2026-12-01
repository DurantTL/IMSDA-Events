"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import {
  attendeeAuthReturnPathFromHash,
  removeAttendeeAuthFragment,
  takeAttendeeAuthReturnPath,
} from "@/modules/attendee-accounts/sign-up-prefill";

export function AttendeeAuthReturn() {
  const router = useRouter();

  useEffect(() => {
    if (window.location.hash) {
      attendeeAuthReturnPathFromHash(window.location.hash);
      removeAttendeeAuthFragment();
    }
    const returnTo = takeAttendeeAuthReturnPath();
    if (returnTo) router.replace(returnTo);
  }, [router]);

  return null;
}
