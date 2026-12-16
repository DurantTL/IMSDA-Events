import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { beaconMaxBytes, optedOutByHeaders } from "@/modules/public-metrics/domain";
import { recordPageHit } from "@/modules/public-metrics/pages-repository";

/**
 * The first-party page-count beacon (#1560). It reads no session or cookie and keeps no address, device or identifier.
 * The page path it is sent is turned into a route pattern at once and the raw path is dropped; the user agent is read
 * once to flag obvious bots and is never kept. A visitor who signals Global Privacy Control or Do Not Track is not
 * counted. It answers 204 for every request, counted or not, and never waits on the database.
 */
const noContent = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

const bodySchema = z.object({
  path: z.string().max(300),
  landing: z.boolean().optional(),
  notFound: z.boolean().optional(),
  automated: z.boolean().optional(),
  ttfbMs: z.number().min(0).max(120_000).optional(),
}).strict();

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
    if (parsed.success) recordPageHit({ ...parsed.data, userAgent: request.headers.get("user-agent") });
  } catch {
    // A malformed body is dropped like any other bad hit.
  }
  return noContent();
}

export const POST = withRequestContext(postHandler);
