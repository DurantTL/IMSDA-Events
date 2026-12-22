import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// GitHub runs a limited number of jobs at once for the whole account, and has no priorities. Each long pull request job
// therefore sits in a "lane" (a concurrency group that queues), so pull requests can't take every runner and leave the
// image build on main waiting.

const MOST_LANES = 17; // of 20 runners: the rest are for the image build, main's smoke check and the seconds-long jobs.
const SHORT_JOBS = new Set(["ci.yml:scope", "ci.yml:verify-app", "ci.yml:verify", "ci.yml:report-main-failure"]);
const NOT_FOR_PULL_REQUESTS = new Set(["ci.yml:main-smoke"]);

const directory = path.join(process.cwd(), ".github/workflows");
const workflows = readdirSync(directory)
  .map((name) => ({ name, text: readFileSync(path.join(directory, name), "utf8") }))
  .filter(({ text }) => /^ {2}(pull_request|workflow_call):/m.test(text) && !/^name: .*label/im.test(text));

const jobs = workflows.flatMap(({ name, text }) => {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  return body.split(/^(?= {2}[\w-]+:\s*$)/m).flatMap((block) => {
    const id = /^ {2}([\w-]+):/.exec(block)?.[1];
    return id ? [{ key: `${name}:${id}`, block }] : [];
  });
});

const long = jobs.filter(({ key }) => !SHORT_JOBS.has(key) && !NOT_FOR_PULL_REQUESTS.has(key));
const laneLines = (block: string) => /^ {4}concurrency:\n {6}group: (.+)\n {6}queue: max\n/m.exec(block)?.[1];

describe("CI runner lanes", () => {
  it("puts every long pull request job in a queuing lane", () => {
    expect(long.length).toBeGreaterThanOrEqual(14);
    for (const { key, block } of long) expect(laneLines(block), key).toMatch(/pr-(lane|urgent)-/);
  });

  it("never has more lanes than leave runners free", () => {
    const lanes = new Set<string>();
    for (const { block } of long) {
      const group = laneLines(block) ?? "";
      const names = group.match(/pr-(?:lane|urgent)-[a-z0-9-]*(?:\{0\}|\$\{\{ matrix\.shard \}\})?/g) ?? [];
      const shards = /shard: \[(.*)\]/.exec(block)?.[1].split(",").map((each) => each.trim()) ?? [];
      for (const lane of names) {
        if (/\{0\}|matrix\.shard/.test(lane)) {
          for (const shard of shards) lanes.add(lane.replace(/\{0\}|\$\{\{ matrix\.shard \}\}/, shard));
        } else lanes.add(lane);
      }
    }
    expect(lanes.size).toBeGreaterThanOrEqual(14);
    expect([...lanes].sort().length).toBeLessThanOrEqual(MOST_LANES);
  });

  it("starts a new merge's image build at once", () => {
    const image = readFileSync(path.join(directory, "docker-image.yml"), "utf8");
    expect(image).toContain("group: docker-image-${{ github.sha }}");
    expect(image).toContain("cancel-in-progress: false");
  });
});
