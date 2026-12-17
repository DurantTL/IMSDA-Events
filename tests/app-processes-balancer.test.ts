import { spawnSync } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBalancer, MAX_PROCESSES, processCountFromSetting } from "../deploy/app-processes.mjs";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  })));
});

function listen(server: Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
function call(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path ?? "/", headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

describe("processCountFromSetting", () => {
  it("is 1 unless the setting is a whole number from 2 to the maximum", () => {
    expect(processCountFromSetting(undefined)).toBe(1);
    expect(processCountFromSetting("")).toBe(1);
    expect(processCountFromSetting("1")).toBe(1);
    expect(processCountFromSetting("2")).toBe(2);
    expect(processCountFromSetting(String(MAX_PROCESSES))).toBe(MAX_PROCESSES);
    expect(processCountFromSetting(String(MAX_PROCESSES + 1))).toBe(1);
    expect(processCountFromSetting("0")).toBe(1);
    expect(processCountFromSetting("2.5")).toBe(1);
    expect(processCountFromSetting("many")).toBe(1);
  });
});

describe("the app balancer", () => {
  it("passes the request through unchanged and returns the answer with its repeated headers", async () => {
    const seen: { method?: string; url?: string; headers?: Record<string, string | string[] | undefined>; body?: string } = {};
    const backend = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        Object.assign(seen, { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.statusCode = 201;
        res.setHeader("Set-Cookie", ["a=1; Path=/", "b=2; Path=/"]);
        res.setHeader("X-Custom", "kept");
        res.end("answer");
      });
    });
    const backendPort = await listen(backend);
    const balancer = createBalancer({ ports: [backendPort] });
    const port = await listen(balancer);

    const answer = await call(port, { method: "PUT", path: "/api/x?y=1", headers: { "x-forwarded-for": "203.0.113.7", cookie: "s=1" }, body: "payload" });

    expect(answer.status).toBe(201);
    expect(answer.body).toBe("answer");
    expect(answer.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(answer.headers["x-custom"]).toBe("kept");
    expect(seen.method).toBe("PUT");
    expect(seen.url).toBe("/api/x?y=1");
    expect(seen.body).toBe("payload");
    // The client address headers reach the app exactly as sent: the balancer adds none of its own.
    expect(seen.headers?.["x-forwarded-for"]).toBe("203.0.113.7");
    expect(seen.headers?.cookie).toBe("s=1");
  });

  it("spreads requests over every process and prefers the one with fewer requests in flight", async () => {
    const hits = [0, 0];
    const releases: Array<() => void> = [];
    const makeBackend = (index: number, hold: boolean) => createServer((_req, res) => {
      hits[index] += 1;
      if (hold) releases.push(() => res.end(`slow${index}`));
      else res.end(`fast${index}`);
    });
    const slowPort = await listen(makeBackend(0, true));
    const fastPort = await listen(makeBackend(1, false));
    const port = await listen(createBalancer({ ports: [slowPort, fastPort] }));

    // The first request may land on the slow process and stays open; the rest should go to the free one.
    const pending = call(port).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const answers: Answer[] = [];
    for (let i = 0; i < 6; i += 1) answers.push(await call(port));
    releases.forEach((release) => release());
    await pending;

    expect(answers.every((answer) => answer.status === 200)).toBe(true);
    expect(hits[1]).toBe(6);
    // An idle site spreads work over both.
    const idleHits = [0, 0];
    const a = await listen(createServer((_req, res) => { idleHits[0] += 1; res.end("a"); }));
    const b = await listen(createServer((_req, res) => { idleHits[1] += 1; res.end("b"); }));
    const idlePort = await listen(createBalancer({ ports: [a, b] }));
    for (let i = 0; i < 6; i += 1) await call(idlePort);
    expect(idleHits[0]).toBeGreaterThan(0);
    expect(idleHits[1]).toBeGreaterThan(0);
  });

  it("answers a short 503 (JSON for /api/) while no process is up, and skips a process that is down", async () => {
    const up = new Set<number>();
    const alive = await listen(createServer((_req, res) => res.end("alive")));
    const dead = 1; // nothing listens here
    const port = await listen(createBalancer({ ports: [dead, alive], isUp: (candidate: number) => up.has(candidate) }));

    const page = await call(port, { headers: { accept: "text/html" } });
    expect(page.status).toBe(503);
    expect(page.headers["retry-after"]).toBe("5");
    const api = await call(port, { path: "/api/health" });
    expect(api.status).toBe(503);
    expect(JSON.parse(api.body).code).toBe("UPDATING");

    up.add(alive);
    for (let i = 0; i < 4; i += 1) expect((await call(port)).body).toBe("alive");
  });

  it("never says UPDATING (safe to resend) once a process has received the request", async () => {
    let received = 0;
    const backend = createServer((req, res) => {
      req.resume();
      req.on("end", () => { received += 1; res.socket?.destroy(); });
    });
    const backendPort = await listen(backend);
    const port = await listen(createBalancer({ ports: [backendPort] }));
    const answer = await call(port, { method: "POST", path: "/api/save", body: "x" });
    expect(received).toBe(1);
    expect(answer.status).toBe(502);
    expect(answer.body).not.toContain("UPDATING");
  });

  it("does not forward the client's connection-handling headers to the process", async () => {
    let seen: Record<string, string | string[] | undefined> = {};
    const backend = createServer((req, res) => { seen = req.headers; res.end("ok"); });
    const backendPort = await listen(backend);
    const port = await listen(createBalancer({ ports: [backendPort] }));
    const answer = await call(port, { headers: { "keep-alive": "timeout=99", "x-kept": "yes" } });
    expect(answer.body).toBe("ok");
    expect(seen["keep-alive"]).toBeUndefined();
    expect(seen["x-kept"]).toBe("yes");
  });

  it("answers 503 when the chosen process refuses the connection", async () => {
    const port = await listen(createBalancer({ ports: [1], isUp: () => true }));
    expect((await call(port)).status).toBe(503);
  });
});

describe("docker-entrypoint.sh APP_PROCESSES", () => {
  const entrypoint = path.join(process.cwd(), "docker-entrypoint.sh");
  function run(env: Record<string, string>) {
    return spawnSync("sh", [entrypoint, "echo", "app-started"], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", IMSDA_SKIP_DB_PREP: "1", ...env },
    });
  }

  it("starts the command as before when APP_PROCESSES is unset or 1", () => {
    for (const env of [{}, { APP_PROCESSES: "1" }, { APP_PROCESSES: "" }] as Record<string, string>[]) {
      const result = run(env);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("app-started");
      expect(result.stdout).not.toContain("balancer");
    }
  });

  it("runs a one-off command as given even when APP_PROCESSES is set", () => {
    const result = run({ APP_PROCESSES: "2" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("app-started");
    expect(result.stdout).not.toContain("balancer");
  });

  it("falls back to one process, and says so, for a value it does not accept", () => {
    const result = run({ APP_PROCESSES: "9" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("app-started");
    expect(result.stderr).toContain("APP_PROCESSES=9 is not 1, 2, 3 or 4");
  });
});
