"use client";

import { ScopedToolSwitch } from "@/components/scoped-tool-switch";

/** Turns Gate mode on or off for the event (#1684). The server decides who may, and off keeps every logged arrival. */
export function AreaGateSwitch({ endpoint, enabled }: { endpoint: string; enabled: boolean }) {
  return (
    <ScopedToolSwitch
      enabled={enabled}
      endpoint={endpoint}
      offHelp="Turning Gate mode off hides the lookup here and on check-in stations. Every logged arrival is kept."
      toolName="Gate mode"
    />
  );
}
