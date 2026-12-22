#!/usr/bin/env node
/**
 * eAdventist connection check (#246). Asks for the organization list and the
 * Connect Officers list, and prints only FIELD NAMES, their types and how many
 * records fill them. It never prints a value, never writes a file and never
 * touches the app's database. A key in the answer could still be data, so read
 * the names over before sharing them.
 *
 *   npm run eadventist:check -- <mask>
 *
 * See docs/EADVENTIST-WEB-SERVICES.md. Each service allows 4 requests an hour.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";

const HOST = "https://www.eadventist.net";

export const SERVICES = [
  { label: "Organizations", path: "/web_services/organizations.json" },
  { label: "Connect Officers (v2)", path: "/web_services/v2/connect_officers" },
];

export function serviceUrl(path, mask) {
  const url = new URL(path, HOST);
  if (mask) url.searchParams.set("mask", mask);
  return url.toString();
}

/** A key that looks like a field name. Anything else could be data, so it is hidden. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** An object with more keys than this is treated as data keyed by id or name. */
const MAX_FIELDS = 80;

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Two or more keys holding records (or lists of records) that mostly share their
 * field names: keyed by name or id, not fields. Optional fields may differ.
 */
function isKeyedRecords(values) {
  if (values.length < 2) return false;
  const keySets = values.map((value) => {
    const records = Array.isArray(value) ? value : [value];
    return records.length > 0 && records.every(isRecord) ? new Set(records.flatMap((record) => Object.keys(record))) : null;
  });
  if (keySets.some((keys) => keys === null)) return false;
  const [first, ...rest] = keySets;
  return rest.every((keys) => {
    const shared = [...keys].filter((key) => first.has(key)).length;
    return shared * 2 >= Math.max(keys.size, first.size) && shared > 0;
  });
}

/**
 * Field paths of a parsed JSON answer, with types and filled counts. Only key
 * names that look like field names are kept; no value is ever included.
 */
export function describeShape(body) {
  const fields = new Map();
  const note = (path, type, filled) => {
    const entry = fields.get(path) ?? { types: new Set(), seen: 0, filled: 0 };
    entry.types.add(type);
    entry.seen += 1;
    if (filled) entry.filled += 1;
    fields.set(path, entry);
  };
  const walk = (value, path, depth) => {
    const type = value === null ? "null" : Array.isArray(value) ? "list" : typeof value;
    if (path) note(path, type, value !== null && value !== "" && !(Array.isArray(value) && value.length === 0));
    if (depth > 6) return;
    if (type === "list") {
      for (const item of value) walk(item, `${path}[]`, depth + 1);
    } else if (type === "object") {
      const keys = Object.keys(value);
      const hideAll = keys.length > MAX_FIELDS || isKeyedRecords(Object.values(value));
      for (const key of keys) {
        const name = !hideAll && FIELD_NAME.test(key) ? key : "(hidden key)";
        walk(value[key], path ? `${path}.${name}` : name, depth + 1);
      }
    }
  };
  walk(body, "", 0);
  return [...fields].map(([path, { types, seen, filled }]) => ({ path, types: [...types].sort().join("/"), seen, filled }));
}

function refusalReason(status) {
  if (status === 401 || status === 403) return "eAdventist refused the sign-in, or the account lacks the role for this list.";
  if (status === 429) return "Too many requests: each list allows 4 an hour. Try again later.";
  if (status >= 300 && status < 400) return "eAdventist pointed to another address, which this check does not follow.";
  return "No list was returned.";
}

/** One request. Returns lines to print; the answer's body is never among them. */
export async function checkService(service, { email, password, mask }, fetchImpl = fetch) {
  const lines = [`== ${service.label}`];
  let response;
  try {
    response = await fetchImpl(serviceUrl(service.path, mask), {
      headers: { Authorization: `Bearer ${email}:${password}`, Accept: "application/json" },
      // Never carry the password to another address.
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    // The message can quote the request, so only the error's kind is shown.
    lines.push(`Could not reach eAdventist (${error?.name ?? "error"}).`);
    return { ok: false, lines };
  }
  lines.push(`HTTP ${response.status}`);
  if (response.status !== 200) {
    lines.push(refusalReason(response.status));
    // The same sign-in would be refused again, so don't send it twice.
    return { ok: false, stop: response.status === 401, lines };
  }
  let text;
  try {
    text = await response.text();
  } catch (error) {
    lines.push(`The answer was cut off (${error?.name ?? "error"}).`);
    return { ok: false, lines };
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    lines.push("The answer was not JSON.");
    return { ok: false, lines };
  }
  for (const field of describeShape(body)) {
    lines.push(`${field.path}  (${field.types}, filled ${field.filled} of ${field.seen})`);
  }
  return { ok: true, lines };
}

/**
 * Asks for the email and password. Nothing is echoed once the email line ends,
 * even when both lines are pasted at once.
 *
 * @param {NodeJS.ReadableStream} [input]
 * @param {NodeJS.WritableStream} [output]
 */
export function askSignIn(input = process.stdin, output = process.stdout) {
  let muted = false;
  const echo = new Writable({
    write(chunk, encoding, done) {
      if (!muted) output.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input, output: echo, terminal: true, prompt: "eAdventist email: " });
  return new Promise((resolve) => {
    const answers = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      reader.close();
      output.write("\n");
      resolve({ email: (answers[0] ?? "").trim(), password: answers[1] ?? "" });
    };
    reader.on("line", (line) => {
      if (settled) return;
      muted = true;
      answers.push(line);
      if (answers.length === 1) output.write("\neAdventist password (not shown): ");
      else finish();
    });
    // Ctrl+C or Ctrl+D: give back what there is, which is not enough to sign in.
    reader.on("close", finish);
    reader.prompt();
  });
}

async function main() {
  const mask = (process.argv[2] ?? "").trim();
  if (!mask) {
    console.log("No mask given: asking for everything this account can see.");
  }
  if (!process.stdin.isTTY) {
    console.error("Run this in a terminal, so the password can be typed without showing it.");
    process.exitCode = 1;
    return;
  }
  const { email, password } = await askSignIn();
  if (!email || !password) {
    console.error("An email and a password are needed.");
    process.exitCode = 1;
    return;
  }
  // A request header cannot carry these; say so instead of failing to connect.
  if ([...`${email}${password}`].some((character) => character.codePointAt(0) > 255)) {
    console.error("The email or password has a character this check cannot send, such as a curly quote. Type it rather than pasting.");
    process.exitCode = 1;
    return;
  }
  for (const service of SERVICES) {
    const result = await checkService(service, { email, password, mask });
    console.log(`\n${result.lines.join("\n")}`);
    if (!result.ok) process.exitCode = 1;
    if (result.stop) break;
  }
  console.log("\nOnly field names and counts are printed. Read them over before sharing.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
