import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// CI runs the database-backed `npm run test:*` scripts in parallel shards
// (#1233). These checks keep every script in exactly one shard, so a script
// added to package.json cannot be silently left out of CI.

const read = (file: string) =>
  readFileSync(path.join(process.cwd(), file), "utf8");

const workflow = read(".github/workflows/ci.yml");
const packageScripts = Object.keys(
  (JSON.parse(read("package.json")) as { scripts: Record<string, string> })
    .scripts,
).filter((name) => name.startsWith("test:"));

// package.json scripts that ci.yml does not run, each with where it runs instead.
const NOT_IN_CI = new Set([
  "test:watch", // vitest in watch mode, for local use
  "test:badge-print", // badge-print.yml
  "test:mobile-layout", // mobile-layout.yml
  "test:translation-sim", // browser-translation.yml (#1445)
  "test:live-roster", // browser-translation.yml (#1445)
  "test:keep-place", // browser-translation.yml (#1557)
  "test:privacy-browsers", // browser-privacy.yml (#1445)
  "test:walkthroughs", // help-walkthroughs.yml (#1482)
  "test:visual", // visual-check.yml (#1774)
  "test:club-form-roster-add", // not in ci.yml before the shards (#1233)
  "test:custom-message", // not in ci.yml before the shards (#1233)
]);

const SHARD_JOB = /^(db-scripts-\d+|http-scripts|club-journeys|event-journeys)$/;

type Job = { id: string; lines: string[] };

function jobs(): Job[] {
  const result: Job[] = [];
  let inJobs = false;
  for (const line of workflow.split("\n")) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    const header = /^ {2}([\w-]+):\s*$/.exec(line);
    if (header) result.push({ id: header[1], lines: [] });
    else result.at(-1)?.lines.push(line);
  }
  return result;
}

const scriptsIn = (lines: string[]) =>
  lines
    .filter((line) => !line.trimStart().startsWith("#"))
    .flatMap((line) =>
      [...line.matchAll(/npm run (test:[\w:-]+)/g)].map((match) => match[1]),
    );

describe("CI database-script shards (#1233)", () => {
  const all = jobs();

  it("runs every package.json test:* script in exactly one shard", () => {
    const placements = new Map<string, string[]>();
    for (const job of all) {
      for (const script of scriptsIn(job.lines)) {
        placements.set(script, [...(placements.get(script) ?? []), job.id]);
      }
    }
    for (const [script, ids] of placements) {
      // A script runs once, in one shard job. Only the club journeys job may repeat it (once per width, JOURNEY_SHARD).
      if (ids.length > 1) expect(ids, script).toEqual(ids.map(() => "club-journeys"));
      else expect(ids, script).toHaveLength(1);
      for (const id of ids) expect(id, script).toMatch(SHARD_JOB);
    }
    const expected = packageScripts
      .filter((name) => !NOT_IN_CI.has(name))
      .sort();
    // Same set both ways: every script outside NOT_IN_CI runs in a shard, and
    // every shard entry names a real package.json script.
    expect([...placements.keys()].sort()).toEqual(expected);
    // Sanity floor so a parser break cannot pass with an empty list. It is a
    // floor, not the exact count, so adding a script never needs an edit here.
    expect(expected.length).toBeGreaterThanOrEqual(100);
  });

  it("lists only real package.json scripts as not run in CI", () => {
    const scripts = new Set(packageScripts);
    for (const name of NOT_IN_CI) expect(scripts.has(name), name).toBe(true);
  });

  it("keeps the scripts that need the app in the shard that starts it", () => {
    const http = all.find((job) => job.id === "http-scripts");
    expect(http).toBeDefined();
    const start = http!.lines.findIndex((line) =>
      line.includes("name: Start the built app"),
    );
    expect(start).toBeGreaterThan(-1);
    expect(http!.lines.slice(0, start).join("\n")).toContain(
      "- run: npm run build",
    );
    const afterStart = new Set(scriptsIn(http!.lines.slice(start)));
    for (const script of scriptsIn(all.flatMap((job) => job.lines))) {
      if (script.endsWith("-http") || script.startsWith("test:public-")) {
        expect(afterStart.has(script), script).toBe(true);
      }
    }
  });

  it("keeps every part of npm run verify behind the required check of that name", () => {
    const job = (id: string) => jobs().find((each) => each.id === id)?.lines.join("\n") ?? "";
    for (const command of ["design-system:check", "npm run lint", "npm run typecheck"]) {
      expect(job("app-checks"), command).toContain(command);
    }
    expect(job("unit-tests")).toContain("npm run test -- --shard=${{ matrix.shard }}/2");
    expect(job("unit-tests")).toContain("shard: [1, 2]");
    expect(job("app-build")).toContain("prisma migrate diff");
    expect(job("app-build")).toContain("- run: npm run build");
    const gate = job("verify-app");
    expect(gate).toContain("name: npm run verify");
    expect(gate).toContain("always()");
    expect(gate).toContain("needs: [scope, app-checks, unit-tests, app-build]");
    expect(gate).toContain('[ "$RESULTS" = "success success success success" ]');
    // The builds skip Next's type check only because app-checks runs it.
    expect(workflow).toContain('NEXT_SKIP_BUILD_TYPECHECK: "1"');
  });

  it("gates the required verify check on npm run verify and every shard", () => {
    const verify = all.find((job) => job.id === "verify");
    expect(verify).toBeDefined();
    expect(verify!.lines.some((line) => /^ {4}name:/.test(line))).toBe(false);
    const needs = /^ {4}needs: \[(.*)\]\s*$/.exec(
      verify!.lines.find((line) => /^ {4}needs:/.test(line)) ?? "",
    );
    expect(needs).not.toBeNull();
    const needed = new Set(needs![1].split(",").map((id) => id.trim()));
    for (const job of all) {
      // Every pull request job feeds the aggregate; the others run only on main.
      if (!["verify", "main-smoke", "report-main-failure"].includes(job.id)) {
        expect(needed.has(job.id), job.id).toBe(true);
      }
    }
    // Only the database, HTTP and journey shards may be skipped by the scope job.
    expect(verify!.lines.join("\n")).toContain(
      '["scope", "verify-app", "app-checks", "unit-tests", "app-build"].includes(job)',
    );
    expect(
      all.filter((job) => SHARD_JOB.test(job.id)).length,
    ).toBeGreaterThanOrEqual(2);
    // No job but the aggregate may show up as "verify" in the checks list.
    expect(
      all.filter((job) =>
        job.lines.some((line) => /^ {4}name: verify\s*$/.test(line)),
      ),
    ).toEqual([]);
  });
});
