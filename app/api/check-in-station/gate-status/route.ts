import { isGateModeEnabled } from "@/modules/checkin-stations/gate-service";
import { stationPostHandler } from "@/modules/checkin-stations/http";

/** Whether gate mode (#1684) is on for this station's event right now, so an open station shows or hides the Gate tab without a reload. Reads one flag, and is a background poll, so it does not bump the station's last-seen time. */
export const POST = stationPostHandler({ touch: false, allowedWhenArchived: true }, async ({ station }) => ({ enabled: await isGateModeEnabled(station.station.eventId) }));
