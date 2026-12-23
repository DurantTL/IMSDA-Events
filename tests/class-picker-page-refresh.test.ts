// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClubClassPicker } from "@/components/club-class-picker";
import type { ClassSelectionWorkspace } from "@/modules/honors/enrollment-repository";
import { mount, type Mounted } from "./helpers/dom-render";

/** Saving class choices also re-reads the page around the picker, which counts who still needs a class. Synthetic data only. */
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/class-waitlist-panel", () => ({ ClassWaitlistPanel: () => null }));

const workspace = { open: true, registrationClosesOn: null, locationRequired: false, location: null, sessions: [{ id: "s1", name: "Sabbath Morning", sortOrder: 1 }], attendees: [], selections: {},
  offerings: [{ id: "o1", honorName: "Basketry", honorCode: "o1", span: "SINGLE_SESSION", sessionId: "s1", sessionOrder: 0, capacity: 5, minimumAge: null, perClubLimit: null, teacherName: "", location: "", isActive: true, seatsTaken: 0, clubSeatsTaken: 0 }] } as unknown as ClassSelectionWorkspace;

let mounted: Mounted;
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); refresh.mockClear(); });

async function save(ok: boolean) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(ok ? { workspace } : { message: "Full." }), { status: ok ? 200 : 409 })));
  mounted = await mount(createElement(ClubClassPicker, { endpoint: "/classes", initialWorkspace: workspace }));
  const button = [...mounted.container.querySelectorAll("button")].find((item) => item.textContent?.includes("Save classes"))!;
  await act(async () => { button.click(); });
}

describe("class picker save", () => {
  it("refreshes the page after a save", async () => {
    await save(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when the save is refused", async () => {
    await save(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});
