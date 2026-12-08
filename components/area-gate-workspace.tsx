"use client";

import { useRouter } from "next/navigation";
import { CheckInStationGate, type SendResult } from "@/components/check-in-station-gate";

async function post<T>(path: string, body: unknown): Promise<SendResult<T>> {
  try {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    const data = await response.json().catch(() => ({})) as T & { message?: string };
    if (!response.ok) return { ok: false, status: response.status, message: data.message ?? "That did not work. Try again." };
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0, message: "No connection. Check the network and try again." };
  }
}

/** The gate lookup for an Area Coordinator (#1684): the station's gate screen, talking to the coordinator's own endpoints. Saving an arrival refreshes the list under it. */
export function AreaGateWorkspace({ endpoint }: { endpoint: string }) {
  const router = useRouter();
  return (
    <CheckInStationGate
      arrivalPath={`${endpoint}/arrival`}
      lookupPath={`${endpoint}/lookup`}
      offline={false}
      onArrival={() => router.refresh()}
      onStopped={() => router.refresh()}
      send={post}
    />
  );
}
