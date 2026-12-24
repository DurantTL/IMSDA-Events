import "server-only";

import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { clubRegistrationApiError } from "@/modules/club-registrations/api-errors";
import { RosterOperationError } from "@/modules/club-rosters/repository";
import { ClassSelectionError } from "@/modules/honors/enrollment-repository";
import { ParentSignupError } from "@/modules/parent-signups/errors";

const noStore = { "Cache-Control": "no-store" };

/** One error shape for every parent sign-up route. Registration, roster and class rules keep their own wording. */
export function parentSignupApiError(error: unknown, action: string) {
  if (error instanceof ParentSignupError) {
    return Response.json({ error: error.code, message: error.message, issues: error.issues, classes: error.classes }, { status: error.status, headers: noStore });
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  if (error instanceof RosterOperationError) {
    return Response.json({ error: error.code, message: error.message }, { status: 409, headers: noStore });
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      { error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "The request is invalid.", issues: error.issues.map((issue) => ({ key: String(issue.path.at(-1) ?? ""), message: issue.message })) },
      { status: 400, headers: noStore },
    );
  }
  // The class save's own words are for the class picker; an approval has its own.
  if (error instanceof ClassSelectionError && error.code === "SELECTIONS_CHANGED") {
    return Response.json({ error: error.code, message: "This child's classes changed while you were approving, so the sign-up wasn't approved. Check their classes, then approve it again." }, { status: 409, headers: noStore });
  }
  return clubRegistrationApiError(error, action);
}
