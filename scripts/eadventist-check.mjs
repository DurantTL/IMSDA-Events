#!/usr/bin/env node
/**
 * eAdventist connection check (#246). Signs in once, asks for the organization
 * list and the Connect Officers list, and prints only the FIELD NAMES, their
 * types and how many records fill them. It never prints a value, never writes a
 * file and never touches the app's database, so its output is safe to share.
 *
 *   npm run eadventist:check -- <mask>
 *
 * See docs/EADVENTIST-WEB-SERVICES.md. Each service allows 4 requests an hour.
 */
import { createInterface } from "node:readline";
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
      for (const key of keys) {
        const name = keys.length <= MAX_FIELDS && FIELD_NAME.test(key) ? key : "(hidden key)";
        walk(value[key], path ? `${path}.${name}` : name, depth + 1);
      }
    }
  };
  walk(body, "", 0);
  return [...fields].map(([path, { types, seen, filled }]) => ({ path, types: [...types].sort().join("/"), seen, filled }));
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
    lines.push(response.status === 401 || response.status === 403
      ? "eAdventist refused the sign-in, or the account lacks the role for this list."
      : "No list was returned.");
    return { ok: false, lines };
  }
  let body;
  try {
    body = JSON.parse(await response.text());
  } catch {
    lines.push("The answer was not JSON.");
    return { ok: false, lines };
  }
  for (const field of describeShape(body)) {
    lines.push(`${field.path}  (${field.types}, filled ${field.filled} of ${field.seen})`);
  }
  return { ok: true, lines };
}

/** Asks for what the environment didn't give. The password is not echoed. */
async function askSignIn() {
  let { EADVENTIST_EMAIL: email, EADVENTIST_PASSWORD: password } = process.env;
  if (email && password) return { email, password };
  if (!process.stdin.isTTY) return { email, password };
  const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const echo = reader._writeToOutput.bind(reader);
  let muted = false;
  reader._writeToOutput = (text) => { if (!muted) echo(text); };
  const ask = (question, hidden) => new Promise((resolve) => {
    muted = false;
    reader.question(question, (answer) => {
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    muted = hidden;
  });
  email ||= (await ask("eAdventist email: ", false)).trim();
  password ||= await ask("eAdventist password (not shown): ", true);
  reader.close();
  return { email, password };
}

async function main() {
  const mask = (process.argv[2] ?? "").trim();
  if (!mask) {
    console.log("No mask given: asking for everything this account can see.");
  }
  const { email, password } = await askSignIn();
  if (!email || !password) {
    console.error("An email and a password are needed.");
    process.exitCode = 1;
    return;
  }
  for (const service of SERVICES) {
    const result = await checkService(service, { email, password, mask });
    console.log(`\n${result.lines.join("\n")}`);
    if (!result.ok) process.exitCode = 1;
  }
  console.log("\nOnly field names and counts are shown above. No names, emails or phone numbers.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
