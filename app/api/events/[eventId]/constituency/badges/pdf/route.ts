import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { auditBadgeExport, buildBadgeSheet } from "@/modules/constituency-session/badge-repository";
import { badgeFileKind, parseBadgeFilters } from "@/modules/constituency-session/badges-domain";
import { exportFileName } from "@/modules/reporting/export-response";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/**
 * The delegate badge sheet as a PDF (#2047, slice 3), optionally for one delegate type or church. System administrator only,
 * module on, checked on every request. Each download is audited (count and filters, no names) before the file is sent. The file
 * name holds no person's name, and the answer is private and never cached.
 */
async function getHandler(request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const filters = parseBadgeFilters(Object.fromEntries(new URL(request.url).searchParams));
    const sheet = await buildBadgeSheet(eventId, filters);
    await auditBadgeExport(eventId, actor.id, sheet.badgeCount, filters);
    const fileName = exportFileName({ scope: eventId, kind: `constituency-${badgeFileKind(filters)}`, extension: "pdf" });
    return new Response(Buffer.from(sheet.pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, "-")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return constituencyApiError(error, "Making the badge sheet");
  }
}

export const GET = withRequestContext(getHandler);
