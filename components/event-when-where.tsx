import { CalendarDays, MapPin } from "lucide-react";
import { UiWord } from "@/components/i18n/shared-words";
import { EventDirectionsLinks } from "@/components/event-directions-links";
import { EventShareButton } from "@/components/event-share-button";
import type { UiWords } from "@/lib/ui-words";
import type { DirectionsTarget } from "@/modules/events/directions";

/** Text that stays English on a translated page; in English it adds no element. */
function English({ words, children }: { words: UiWords | null; children: string }) {
  return words ? <span lang="en">{children}</span> : children;
}

/**
 * The plain When / Where summary under an event's title (#1205), the same in every header variant. `timeLabel` may be
 * empty; the location falls back to a plain "coming soon" so the row never disappears.
 */
export function EventWhenWhere({ dateLabel, timeLabel, location, directions, shareUrl, shareTitle, words = null }: {
  /** Set on a translated page (#2057): the dates and place the server wrote stay English and say so. */
  words?: UiWords | null;
  dateLabel: string;
  timeLabel?: string | null;
  location?: string | null;
  /** "Get directions" links (#1213), already built on the server; none renders nothing. */
  directions?: readonly DirectionsTarget[];
  /** The canonical public address to share (#1214); absent for an unpublished or archived event. */
  shareUrl?: string | null;
  shareTitle?: string;
}) {
  return (
    <>
    <ul aria-label={words?.["When and where"] ?? "When and where"} className="public-event-summary">
      <li>
        <CalendarDays size={18} aria-hidden="true" />
        <span><strong><UiWord text="When:" /></strong> {<English words={words}>{[dateLabel, timeLabel].filter(Boolean).join(" · ")}</English>}</span>
      </li>
      <li>
        <MapPin size={18} aria-hidden="true" />
        <span><strong><UiWord text="Where:" /></strong> {location?.trim() ? <English words={words}>{location.trim()}</English> : <UiWord text="Location details coming soon" />}</span>
      </li>
    </ul>
    {(directions?.length || shareUrl) ? (
      <div className="public-event-actions">
        {directions && <EventDirectionsLinks targets={directions} />}
        {shareUrl && <EventShareButton title={shareTitle ?? ""} url={shareUrl} />}
      </div>
    ) : null}
    </>
  );
}
