import { describe, expect, it, vi } from "vitest";

// Stands in for one page render: `cache` keeps one value per render, here per `renderScope.id`.
const renderScope = vi.hoisted(() => ({ id: 0, stores: new Map<number, unknown>() }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: <T,>(make: () => T) => () => {
      if (!renderScope.stores.has(renderScope.id)) renderScope.stores.set(renderScope.id, make());
      return renderScope.stores.get(renderScope.id) as T;
    },
  };
});
vi.mock("server-only", () => ({}));

const { shareWithinRender } = await import("@/lib/share-within-render");

describe("shareWithinRender (page speed: one answer per page load)", () => {
  const now = new Date("2027-01-10T12:00:00Z");

  it("asks once for the same question in one render", async () => {
    renderScope.id += 1;
    const work = vi.fn(async () => "answer");
    const results = await Promise.all([1, 2, 3].map(() => shareWithinRender("q", now, work)));
    expect(results).toEqual(["answer", "answer", "answer"]);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("keeps different questions apart", async () => {
    renderScope.id += 1;
    const work = vi.fn(async () => "x");
    await shareWithinRender("a", now, work);
    await shareWithinRender("b", now, work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("never shares between two renders", async () => {
    const work = vi.fn(async () => "x");
    renderScope.id += 1;
    await shareWithinRender("q", now, work);
    renderScope.id += 1;
    await shareWithinRender("q", now, work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("works afresh for a `now` far from the kept answer", async () => {
    renderScope.id += 1;
    const work = vi.fn(async () => "x");
    await shareWithinRender("q", now, work);
    await shareWithinRender("q", new Date(now.getTime() + 60_000), work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed read", async () => {
    renderScope.id += 1;
    const work = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce("ok");
    await expect(shareWithinRender("q", now, work)).rejects.toThrow("down");
    await expect(shareWithinRender("q", now, work)).resolves.toBe("ok");
    expect(work).toHaveBeenCalledTimes(2);
  });
});

describe("forgetWithinRender", () => {
  it("makes the next question work afresh after a write in the same render", async () => {
    const { forgetWithinRender } = await import("@/lib/share-within-render");
    renderScope.id += 1;
    const now = new Date("2027-01-10T12:00:00Z");
    const work = vi.fn(async () => "x");
    await shareWithinRender("gate-facts:a", now, work);
    await shareWithinRender("other", now, work);
    forgetWithinRender("gate-facts:");
    await shareWithinRender("gate-facts:a", now, work);
    await shareWithinRender("other", now, work);
    expect(work).toHaveBeenCalledTimes(3);
  });
});
