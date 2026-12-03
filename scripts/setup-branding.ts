/**
 * New-conference setup (#2026, part 4d): run once on a fresh database, before the first start (see
 * docs/SETUP-FOR-ANOTHER-ORGANIZATION.md, "New conference setup").
 *
 *   npm run branding:setup -- --organization-name "Example Conference of Churches" --short-name "Example Conference" ...
 *
 * Older migrations write the Iowa-Missouri Conference's values into Platform settings. This sets every branding field from the
 * flags (or asks for it) and clears the ones not given, then prints what it changed. It refuses to run when the database
 * already has a registration or an account, unless given --force. The built-in form templates take their names from these
 * settings when they are first created, so run this before the first start of the app (which creates them).
 *
 *   --dry-run     Show what would change and write nothing.
 *   --force       Run on a database that already has registrations or accounts. Every field not given is cleared.
 *   --no-prompt   Never ask; a value not given is left blank.
 */
import { createInterface } from "node:readline/promises";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const { BRANDING_SETUP_FIELDS, applyBrandingSetup, brandingSetupUsage, planBrandingSetup } = await import("../modules/system-admin/branding-setup");
  const { getPrisma } = await import("../lib/prisma");

  const usage = (message?: string): never => {
    console.error(`${message ? `${message}\n\n` : ""}Usage:
  npm run branding:setup -- --organization-name "<name>" [more flags] [--dry-run] [--force] [--no-prompt]

${brandingSetupUsage()}

Any value not given is asked for when this runs in a terminal, and left blank otherwise.`);
    process.exit(message ? 1 : 0);
  };

  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const byFlag = new Map(BRANDING_SETUP_FIELDS.map((field) => [field.flag, field.key]));
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--help" || arg === "-h") usage();
    if (!arg.startsWith("--")) usage(`Unexpected argument: ${arg}`);
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    const inline = equals === -1 ? undefined : arg.slice(equals + 1);
    if (name === "force" || name === "dry-run" || name === "no-prompt") {
      flags.add(name);
      continue;
    }
    const key = byFlag.get(name);
    if (!key) usage(`Unknown flag: --${name}`);
    const value = inline ?? args[++index];
    if (value === undefined) usage(`--${name} needs a value.`);
    values[key!] = value;
  }

  const interactive = process.stdin.isTTY && process.stdout.isTTY && !flags.has("no-prompt");
  if (interactive) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      for (const field of BRANDING_SETUP_FIELDS) {
        if (values[field.key] !== undefined) continue;
        const answer = await rl.question(`${field.label} (${field.hint})${field.required ? "" : ", Enter to leave blank"}: `);
        values[field.key] = answer;
      }
    } finally {
      rl.close();
    }
  }

  const plan = planBrandingSetup(values);
  if (!plan.ok) return usage(plan.errors.map((error) => `- ${error}`).join("\n"));

  const prisma = getPrisma();
  try {
    const result = await applyBrandingSetup(prisma, plan, { force: flags.has("force"), dryRun: flags.has("dry-run") });
    if (result.status === "refused") {
      console.error(`Refused: this database already has ${result.registrations} registration(s), ${result.users} staff account(s) and ${result.accounts} registrant account(s). This step is for a new database. Nothing was changed. To run it anyway (every field not given is cleared), add --force.`);
      process.exitCode = 1;
      return;
    }
    console.log(result.status === "dry-run" ? "Dry run: nothing was written. Platform settings would change like this:" : "Platform settings changed:");
    for (const change of result.changes) console.log(`  ${change.field}: ${show(change.before)} -> ${show(change.after)}`);
    if (result.changes.length === 0) console.log("  (nothing to change)");
    if (result.unchanged.length > 0) console.log(`Already as given: ${result.unchanged.join(", ")}.`);
    if (result.existingTemplates > 0) {
      console.log(`Note: ${result.existingTemplates} built-in form template(s) are already stored. Stored built-in templates keep the names they were created with; the team form and other text read at request time follow these settings right away. To rename a stored template, edit it in the app, or run this on a fresh database before the first start.`);
    }
    if (result.forced) console.log(`Note: --force was used. Fields not given were cleared.${result.changes.length > 0 && result.status === "applied" ? " An audit entry (actor \"branding setup script\") records the change." : ""}`);
    console.log("Next: open Platform settings to check the values, then start the app (it creates the built-in forms with these names).");
  } finally {
    await prisma.$disconnect();
  }
}

function show(value: string | null) {
  return value === null ? "(blank)" : JSON.stringify(value);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
