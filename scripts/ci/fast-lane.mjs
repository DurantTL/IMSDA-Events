// The fast lane (docs/FAST-LANE.md): decides whether an "[urgent]" pull request may skip the real-database, HTTP and
// browser-journey jobs. Used by the "scope" job in .github/workflows/ci.yml. Anything it refuses gets the normal checks.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const MAX_FILES = 10;
export const MAX_LINES = 400;

/**
 * The only places a fast-lane change may touch: screens, pictures, help text and plain display helpers. Everything else
 * (every other module, every API route) gets the normal checks, so a new module is refused until someone adds it here.
 */
export const MAY_BE_FAST = [
  /^components\//,
  /^app\/(?!api\/).*\.(tsx|css)$/,
  /^public\//,
  /^modules\/(help|setup-help)\//,
  /^modules\/event-info-cards\/domain\.ts$/,
  /^lib\/(list-sort|format-date-time|pluralize)\.ts$/,
];

/** Refused even inside those places, by name. The first matching reason is reported. */
export const NEVER_FAST = [
  ["payments or money", /payment|square|paypal|stripe|billing|invoice|ledger|finance|refund|cancellation|pricing|price|promo|scholarship|checkout|money|charge|deposit|registration|(^|[-/])fees?([-/.]|$)/i],
  ["health, youth or consent information", /health|medical|insurance|emergency|consent|guardian|waiver|signature|background-check|birth|roster|youth|photo/i],
  ["sign-in, access or privacy", /auth|sign-?in|log-?in|google-button|mfa|password|passkey|session|security|secret|token|access|permission|visibility|viewer|invit|account|users?[-/.]|people|act-as|privacy|retention|legal/i],
];

/** Tests and docs are not counted, but shared test setup and the guard baselines are. */
const NOT_COUNTED = /^tests\/(?!setup\/|fixtures\/)|^docs\/|\.md$/;

/** The same "screens and docs only" rule the CI scope job has used since before the fast lane. */
export function visualOnly(paths) {
  return paths.length > 0 && paths.every((path) =>
    /^(components\/|public\/|docs\/|tests\/)|^app\/.*\.(tsx|css)$|\.md$/.test(path) && !/^app\/api\/|\/route\.tsx?$/.test(path));
}

/** `files` is [{ path, lines }]; `lines` is added plus removed. */
export function fastLane(title, files) {
  if (!/^\s*\[urgent\]/i.test(title)) return { asked: false, fast: false, reasons: [] };
  const reasons = [];
  if (files.length === 0) reasons.push("no changed files were found");
  const counted = files.filter(({ path }) => !NOT_COUNTED.test(path));
  for (const { path } of counted) {
    const hit = NEVER_FAST.find(([, pattern]) => pattern.test(path));
    if (hit) reasons.push(`${path}: ${hit[0]}`);
    else if (/\/route\.tsx?$/.test(path) || !MAY_BE_FAST.some((pattern) => pattern.test(path))) reasons.push(`${path}: not on the fast-lane list`);
  }
  const lines = counted.reduce((sum, file) => sum + file.lines, 0);
  if (counted.length > MAX_FILES) reasons.push(`${counted.length} files changed (the limit is ${MAX_FILES})`);
  if (lines > MAX_LINES) reasons.push(`${lines} lines changed (the limit is ${MAX_LINES})`);
  return { asked: true, fast: reasons.length === 0, reasons };
}

/** The pull request's files, from the merge commit and its first parent. A rename lists both names. */
function changedFiles() {
  return execFileSync("git", ["diff", "--numstat", "--no-renames", "-z", "HEAD^1", "HEAD"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const [added, removed, path] = row.split("\t");
      // A binary file shows "-"; it counts as a file, not as lines.
      return { path, lines: (Number(added) || 0) + (Number(removed) || 0) };
    });
}

/** A file name goes into a workflow command, so it must not be able to start another line. */
const escape = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--visual-only")) {
    console.log(visualOnly(changedFiles().map(({ path }) => path)) ? "true" : "false");
  } else {
    const { asked, fast, reasons } = fastLane(process.env.PR_TITLE ?? "", changedFiles());
    if (fast) console.error("::notice title=Fast lane::Database, HTTP and journey jobs are skipped. The full set runs on main after the merge.");
    else if (asked) console.error(`::warning title=Fast lane refused::Normal checks run. ${escape(reasons.join("; "))}`);
    console.log(fast ? "true" : "false");
  }
}
