// Runs the app as several Next.js processes behind one small balancer in the same container, when the site's
// environment sets APP_PROCESSES to 2, 3 or 4. Off by default: with APP_PROCESSES unset or 1 the entrypoint starts
// `npm run start` exactly as before and this file is never used.
//
// Why: one Next.js process uses one CPU core. When many directors open the same page at once (an Honors Weekend
// class sign-up) their page loads queue for that one core (docs/CLASS-SIGNUP-LOAD-REHEARSAL.md). Two or more processes
// let a multi-core server work on several loads at once. Memory use grows with each process.
//
// The balancer passes every request through unchanged (same headers, same body, same cookies), so the client address
// the app reads from the proxy headers is exactly what it was without it. It sends each request to the process with
// the fewest requests in flight. Nothing the app keeps in one process's memory has to match between processes: sessions,
// rate limits and seats are in the database, and the page-count tally adds to database rows. If one process exits, they
// all stop and the container restarts, so a half-working container never keeps taking traffic.
//
// Plain Node, no dependencies.
import { createServer, request as httpRequest, Agent } from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { pathToFileURL } from "node:url";

export const MAX_PROCESSES = 4;

/** How many processes the setting asks for: 1 (no balancer) unless it is a whole number from 2 to 4. */
export function processCountFromSetting(raw) {
  if (raw === undefined || raw === "") return 1;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= MAX_PROCESSES ? value : 1;
}

const updatingMessage = "The site is starting. Your answers are still here — try again in a moment.";

// Connection-handling headers belong to one hop, not to the whole path: each side sets its own framing.
const hopByHop = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer"]);

function withoutHopByHop(rawHeaders) {
  const kept = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (!hopByHop.has(rawHeaders[index].toLowerCase())) kept.push(rawHeaders[index], rawHeaders[index + 1]);
  }
  return kept;
}

function answerUnavailable(request, response) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const wantsJson = (request.url || "").startsWith("/api/") || (request.headers.accept || "").includes("application/json");
  response.statusCode = 503;
  response.setHeader("Retry-After", "5");
  response.setHeader("Cache-Control", "no-store");
  if (wantsJson) {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify({ code: "UPDATING", message: updatingMessage }));
  } else {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>Starting</title></head><body><p>${updatingMessage}</p></body></html>`);
  }
}

/**
 * A server that hands each request to the backend port with the fewest requests in flight. `isUp(port)` says whether a
 * backend is accepting connections; a request goes to an up backend, or gets a short 503 when none is.
 */
/** @param {{ ports: number[], host?: string, isUp?: (port: number) => boolean }} options */
export function createBalancer({ ports, host = "127.0.0.1", isUp }) {
  const inFlight = new Map(ports.map((port) => [port, 0]));
  // A new connection for every request: a reused idle connection that the app has just closed (Node closes idle ones after a few
  // seconds) fails a request that was never sent, and a request that changes data must not be retried. Connecting on this machine is cheap.
  const agent = new Agent({ keepAlive: false });
  let turn = 0;

  function choose() {
    const open = isUp ? ports.filter((port) => isUp(port)) : ports;
    if (open.length === 0) return null;
    // Fewest in flight; ties rotate so an idle site still spreads its requests.
    let best = null;
    for (let step = 0; step < open.length; step += 1) {
      const port = open[(turn + step) % open.length];
      if (best === null || inFlight.get(port) < inFlight.get(best)) best = port;
    }
    turn += 1;
    return best;
  }

  const server = createServer((request, response) => {
    const port = choose();
    if (port === null) return answerUnavailable(request, response);
    inFlight.set(port, inFlight.get(port) + 1);
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      inFlight.set(port, inFlight.get(port) - 1);
    };
    const upstream = httpRequest({ host, port, method: request.method, path: request.url, headers: withoutHopByHop(request.rawHeaders), agent }, (answer) => {
      // Raw headers keep repeated headers (several Set-Cookie lines) exactly as the app wrote them.
      response.writeHead(answer.statusCode ?? 502, answer.statusMessage, withoutHopByHop(answer.rawHeaders));
      answer.pipe(response);
      answer.on("end", done);
      answer.on("error", () => { done(); response.destroy(); });
    });
    upstream.on("error", (error) => {
      done();
      // "Updating, try again" tells the browser the request was never handled, so it may resend a save by itself. Say
      // that only when the connection was refused. After that the process may have handled the request: answer with
      // a plain gateway error, which the forms treat as "it may have saved, check first".
      if (error.code === "ECONNREFUSED") return answerUnavailable(request, response);
      if (response.headersSent) return response.destroy();
      response.statusCode = 502;
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end("Bad gateway");
    });
    response.on("close", () => { if (!response.writableFinished) upstream.destroy(); done(); });
    request.pipe(upstream);
  });
  server.on("close", () => agent.destroy());
  return server;
}

function portAccepts(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host });
    socket.setTimeout(500);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
    socket.once("error", () => resolve(false));
  });
}

function main() {
  const count = processCountFromSetting(process.env.APP_PROCESSES);
  const publicPort = Number(process.env.PORT || 3000);
  const firstBackendPort = Number(process.env.APP_PROCESSES_FIRST_PORT || publicPort + 100);
  const ports = Array.from({ length: count }, (_, index) => firstBackendPort + index);
  const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");

  let stopping = false;
  const up = new Map(ports.map((port) => [port, false]));
  const children = ports.map((port, index) => {
    const child = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], {
      stdio: "inherit",
      env: { ...process.env, PORT: String(port), APP_PROCESS_INDEX: String(index) },
    });
    child.on("exit", (code, signal) => {
      if (!stopping) console.error(`[app-processes] Process ${index + 1} of ${count} stopped (${signal ?? code}); stopping the others so the container restarts.`);
      shutdown(code === 0 ? 1 : code ?? 1);
    });
    return child;
  });

  const balancer = createBalancer({ ports, isUp: (port) => up.get(port) === true });
  balancer.listen(publicPort, () => {
    console.log(`[app-processes] ${count} app processes on ports ${ports.join(", ")} behind port ${publicPort}.`);
  });

  // Mark a process up once it accepts connections, and down if it stops accepting.
  const probe = setInterval(async () => {
    for (const port of ports) up.set(port, await portAccepts(port));
  }, 500);

  function shutdown(exitCode) {
    if (stopping) return;
    stopping = true;
    clearInterval(probe);
    for (const child of children) child.kill("SIGTERM");
    balancer.closeAllConnections();
    balancer.close();
    setTimeout(() => process.exit(exitCode), 3000).unref();
    Promise.all(children.map((child) => new Promise((resolve) => (child.exitCode !== null || child.signalCode ? resolve() : child.once("exit", resolve)))))
      .then(() => process.exit(exitCode));
  }
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => shutdown(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
