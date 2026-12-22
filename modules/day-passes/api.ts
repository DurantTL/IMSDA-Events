import "server-only";

import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { EventClosedError } from "@/modules/events/money-lock";
import { DayPassError } from "@/modules/day-passes/repository";
import { logError } from "@/lib/logger";

/**
 * Who may define day passes, record their payments or see their orders: finance access (`MANAGE_FINANCE`) on the event.
 * System administrators have it through `effectivePermissions`. Registration staff, check-in staff, read-only staff and
 * people on another event do not. The module being on is checked again by the repository.
 */
export async function requireDayPassStaff(request: Request, eventId: string) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return { originError } as const;
  const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_FINANCE", findActiveMembership);
  return { access } as const;
}

export function dayPassApiError(error: unknown, label: string, fallbackCode: string) {
  if (error instanceof z.ZodError) return Response.json({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Check the form and try again.", issues: error.issues }, { status: 400 });
  if (error instanceof SyntaxError) return Response.json({ error: "INVALID_REQUEST", message: "Check the form and try again." }, { status: 400 });
  if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
  if (error instanceof EventClosedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
  if (error instanceof DayPassError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
  logError(label, error);
  return Response.json({ error: fallbackCode, message: "That could not be saved. Try again." }, { status: 500 });
}
