// Speeds up Prisma's client after every install (`postinstall`, and so the Docker image).
//
// Prisma 6 rebuilds a name-to-field map of the queried model on every single-record query, whether or not the client
// is extended, copying the whole map once per field. Event has about 290 fields, so under a
// class sign-up rush this was the app's busiest work (docs/CLASS-SIGNUP-LOAD-REHEARSAL.md). The patch builds the same
// map without the copies. Reported upstream as prisma/orm issue 30825.
//
// tests/prisma-runtime-patch.test.ts fails when a Prisma upgrade changes this code: check whether the upgrade fixed
// it (then delete this script) or update the pattern.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Minified names differ between builds, so they are captured rather than spelled out.
const slow = /fields\.reduce\(\(([\w$]+),([\w$]+)\)=>\(\{\.\.\.\1,\[\2\.name\]:\2\}\),\{\}\)/g;
const fast = /fields\.reduce\(\(([\w$]+),([\w$]+)\)=>\(\1\[\2\.name\]=\2,\1\),\{\}\)/g;

/** The patched source, and whether it now holds the fast form. */
export function patchRuntimeSource(source) {
  const patched = source.replace(slow, (_match, map, field) => `fields.reduce((${map},${field})=>(${map}[${field}.name]=${field},${map}),{})`);
  return { source: patched, changed: patched !== source, ok: patched.search(fast) !== -1 };
}

/** The runtime file the generated client loads. */
export function runtimeFile() {
  return join(dirname(createRequire(import.meta.url).resolve("@prisma/client/package.json")), "runtime", "library.js");
}

function main() {
  const file = runtimeFile();
  if (!existsSync(file)) return console.warn(`[patch-prisma-runtime] ${file} is missing; nothing patched.`);
  const result = patchRuntimeSource(readFileSync(file, "utf8"));
  if (result.changed) writeFileSync(file, result.source);
  if (!result.ok) console.warn("[patch-prisma-runtime] Prisma's code has changed, so nothing was patched. The app works, but slower under load.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
