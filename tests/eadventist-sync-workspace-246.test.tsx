import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { EadventistSyncWorkspace } from "@/components/eadventist-sync-workspace";

describe("eAdventist officer review (#246)", () => {
  it("shows each change, unread rows, and keeps Fetch off with its reason", () => {
    const markup = renderToStaticMarkup(createElement(EadventistSyncWorkspace, {
      lists: [{ list: "OFFICERS", unavailable: "Waiting on the field names.", requestsLeft: 4, waiting: null }],
      initialReview: {
        id: "f1",
        review: {
          list: "OFFICERS", version: "v", dropped: 2,
          plan: {
            stored: 1, counts: { new: 0, updated: 0, removed: 1, unchanged: 0, unmatched: 0 },
            changes: [{ action: "REMOVED", officerId: "a", organizationId: "o", organizationName: "Sample Church", position: "Clerk", name: "Sample Clerk", email: null, mobile: null }],
          },
        },
      },
    }));
    expect(markup).toContain("Removed");
    expect(markup).toContain("2 rows from eAdventist");
    expect(markup).toContain("Nothing is saved yet");
    expect(markup).toContain("Waiting on the field names.");
    expect(markup).toMatch(/disabled=""[^>]*>Fetch church and school officers/);
  });
});
