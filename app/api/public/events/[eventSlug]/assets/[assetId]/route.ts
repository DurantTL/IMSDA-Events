import { findPublishedEventAsset } from "@/modules/events/asset-repository";
import { eventAssetVariantResponse } from "@/modules/events/asset-image-variants";
import { eventSiteLabelFromHost } from "@/modules/events/event-site-host";
import { isEventSiteAddressOf } from "@/modules/events/event-site-repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventSlug: string; assetId: string }> };

/**
 * Public download for a file a published event page links to.
 *
 * No session, because the page it appears on has no session either. The
 * protection is the lookup: an asset is reachable only while a published
 * section of a published event links to it, so unpublishing a section takes its
 * files down with it and an unreferenced upload is not one guessed identifier
 * from being public.
 */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { eventSlug, assetId } = await context.params;
    // An event website's own address (#2330) serves its own event's files only.
    const site = eventSiteLabelFromHost(request.headers.get("host"));
    const asset = site && !(await isEventSiteAddressOf(site, eventSlug)) ? null : await findPublishedEventAsset(eventSlug, assetId);
    if (!asset) {
      // The same answer whether the id is wrong, the section is a draft, or the
      // event is unpublished. Distinguishing them would confirm what exists.
      return new Response("Not found", { status: 404 });
    }
    // An optional `?w=` serves a resized copy of a raster image; anything else is the original file (#1207).
    return eventAssetVariantResponse(asset, new URL(request.url).searchParams.get("w"));
  } catch (error) {
    logError("Serving a public event file failed", error);
    return new Response("Unavailable", { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);
