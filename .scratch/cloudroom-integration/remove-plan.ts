// Removes the plan entries listed in an ids file (as make-tickets.ts writes it), newest first, so every work item
// goes before its Task, every Task before the Tasks it must come after, and every parent last. An entry already
// gone is skipped, so a rerun is safe. Used on 18 Dec to retire the single-epic tree P15 when the owner asked for
// epics of at most 5 features; its ids are kept in plan-ids-p15-removed.json as the record.
//
// Usage: bun .scratch/cloudroom-integration/remove-plan.ts --root <repo> --ids <file> [--dry-run]

import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = flag("root");
const idsFile = flag("ids");
const dryRun = args.includes("--dry-run");
if (!root || !idsFile) {
  console.error("usage: remove-plan.ts --root <repo> --ids <file> [--dry-run]");
  process.exit(2);
}
const ids = Object.values(JSON.parse(readFileSync(idsFile, "utf8")) as Record<string, string>).reverse();
const run = (argv: string[]) => {
  const r = Bun.spawnSync(["fleetctl", ...argv, "--root", root], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() };
};
let removed = 0;
for (const id of ids) {
  if (run(["plan", "show", id]).code !== 0) continue;
  if (dryRun) {
    console.log(`would remove ${id}`);
    continue;
  }
  const r = run(["plan", "rm", id]);
  if (r.code !== 0) {
    console.error(`stopped at ${id}: ${r.out}`);
    process.exit(1);
  }
  removed++;
}
console.log(`${dryRun ? "dry run" : `removed ${removed}`} of ${ids.length} listed entries`);
