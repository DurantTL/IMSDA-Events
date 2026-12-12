import { describe, expect, it } from "vitest";
import { readBodyWithLimit, readFormDataWithLimit, readJsonWithLimit } from "@/modules/access/request-body-limits";

function streamed(chunks: string[], headers: Record<string, string> = {}) {
  const encoder = new TextEncoder();
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= chunks.length) return controller.close();
      controller.enqueue(encoder.encode(chunks[pulled]));
      pulled += 1;
    },
  });
  const request = new Request("https://events.example.test/api/x", {
    method: "POST",
    headers,
    body,
    // @ts-expect-error Node's fetch needs this for a streamed body
    duplex: "half",
  });
  return { request, pulledCount: () => pulled };
}

describe("request body limits", () => {
  it("reads a body under the cap", async () => {
    const { request } = streamed(["abc", "def"]);
    await expect(readBodyWithLimit(request, 10)).resolves.toBe("abcdef");
  });

  it("stops reading once a streamed body passes the cap", async () => {
    const { request, pulledCount } = streamed(["aaaa", "aaaa", "aaaa", "aaaa", "aaaa", "aaaa"]);
    await expect(readBodyWithLimit(request, 6)).resolves.toBeNull();
    expect(pulledCount()).toBeLessThan(6);
  });

  it("refuses on the declared length without reading", async () => {
    const { request, pulledCount } = streamed(["abc"], { "content-length": "999" });
    await expect(readBodyWithLimit(request, 10)).resolves.toBeNull();
    expect(pulledCount()).toBeLessThanOrEqual(1);
  });

  it("returns undefined for oversize JSON and parses small JSON", async () => {
    await expect(readJsonWithLimit(streamed([JSON.stringify({ a: "x".repeat(50) })]).request, 10)).resolves.toBeUndefined();
    await expect(readJsonWithLimit(streamed(['{"a":1}']).request, 100)).resolves.toEqual({ a: 1 });
  });

  it("reads a form under the cap and refuses one over it", async () => {
    const form = new URLSearchParams({ role: "x" }).toString();
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    const ok = await readFormDataWithLimit(streamed([form], headers).request, 100);
    expect(ok?.get("role")).toBe("x");
    await expect(readFormDataWithLimit(streamed([form], headers).request, 3)).resolves.toBeNull();
  });
});
