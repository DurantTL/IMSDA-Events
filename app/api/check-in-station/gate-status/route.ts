import { isGateModeEnabled } from "@/modules/checkin-stations/gate-service";
import { stationPostHandler } from "@/modules/checkin-stations/http";

/** Whether gate mode (#1684) is on for this station's event right now, so an open station shows or hides the Gate tab without a reload. Reads one flag. */
export const POST = stationPostHandler({}, async ({ station }) => ({ enabled: await isGateModeEnabled(station.station.eventId) }));
