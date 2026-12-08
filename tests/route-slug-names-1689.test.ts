import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { getSortedRoutes } from "next/dist/shared/lib/router/utils/sorted-routes";

/**
 * Next refuses two different slug names at the same dynamic path ("You cannot use different slug names for the same
 * dynamic path"), and only finds out when the app starts. This runs Next's own route sorter over every page and route
 * handler so a clash fails here first. Source scan only.
 */

const appDir = join(process.cwd(), "app");
const ENTRY = /^(page|route)\.(tsx?|jsx?)$/;

function entries(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return entries(full);
    return ENTRY.test(name) ? [full] : [];
  });
}

/** `app/(group)/a/[id]/route.ts` becomes `/a/[id]`: route groups, parallel slots and the file name don't count. */
function routePath(file: string): string {
  const segments = relative(appDir, file).split(sep).slice(0, -1)
    .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")) && !segment.startsWith("@"));
  return `/${segments.join("/")}`;
}

describe("dynamic route folders", () => {
  const paths = [...new Set(entries(appDir).map(routePath))];

  it("finds the app's routes", () => {
    expect(paths.length).toBeGreaterThan(100);
  });

  it("never use two slug names at the same position", () => {
    expect(() => getSortedRoutes(paths)).not.toThrow();
  });

  it("the sorter does reject a clash (so this guard can fail)", () => {
    expect(() => getSortedRoutes(["/a/[x]/b", "/a/[y]/c"])).toThrow(/different slug names/);
  });
});
