import { describe, expect, it } from "vitest";
import { OFFLINE_REQUEST_MESSAGE, friendlyRequestError } from "@/lib/friendly-request-error";

describe("friendlyRequestError", () => {
  it.each(["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."])("replaces the browser's %s with plain words", (text) => {
    expect(friendlyRequestError(new TypeError(text), "x")).toBe(OFFLINE_REQUEST_MESSAGE);
  });

  it("keeps a server's own message, and falls back when there is none", () => {
    expect(friendlyRequestError(new Error("That file is too large."), "x")).toBe("That file is too large.");
    expect(friendlyRequestError(new Error("  "), "fallback")).toBe("fallback");
    expect(friendlyRequestError("odd", "fallback")).toBe("fallback");
  });
});
