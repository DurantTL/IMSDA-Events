import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { pageUseRoute } from "@/modules/page-use/domain";
import { recordPageUse } from "@/modules/page-use/repository";
import { roleGroupFor } from "@/modules/page-use/role-group";
import { beaconMaxBytes, optedOutByHeaders } from "@/modules/public-metrics/domain";

/**
 * The beacon for signed-in page use. Kept apart from `/api/public-metrics`, which reads no session: this one reads the
 * session only to pick a broad role group (`roleGroupFor`) and keeps nothing else. The path is turned into a route
 * pattern at once and dropped; no address or user agent is read into anything stored, and nothing is logged about the
 * request. Global Privacy Control and Do Not Track are honoured. It answers 204 whether or not the hit was counted.
 */
const noContent = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

const bodySchema = z.object({
  path: z.string().max(300),
  error: z.boolean().optional(),
  ttfbMs: z.number().min(0).max(120_000).optional(),
}).strict();

/** Reads the body but stops as soon as it passes `max` bytes (null then). */
async function readBounded(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  if (optedOutByHeaders(request.headers)) return noContent();
  try {
    if (Number(request.headers.get("content-length") ?? 0) > beaconMaxBytes) return noContent();
    const text = await readBounded(request, beaconMaxBytes);
    if (text === null) return noContent();
    const parsed = bodySchema.safeParse(JSON.parse(text));
    if (!parsed.success) return noContent();
    // Excluded and public paths are dropped before the session is read.
    const page = pageUseRoute(parsed.data.path);
    if (!page) return noContent();
    const roleGroup = await roleGroupFor(page.area);
    if (roleGroup) recordPageUse({ ...page, roleGroup, error: parsed.data.error, ttfbMs: parsed.data.ttfbMs });
  } catch {
    // A bad body or a failed lookup is dropped: a count never matters to the caller.
  }
  return noContent();
}

export const POST = withRequestContext(postHandler);
