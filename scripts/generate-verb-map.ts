// Rebuilds docs/verb-map.md (the verb map from hp to fleetctl) from the screens' source
// (mods/fleet-view/) and the hand-maintained data (docs/verb-map.json). A command the
// screens call with no entry in the data, or an entry no screen calls, is an error.
// Run with: bun run generate:verbs
//
// With --check nothing is written and the exit code is non-zero when the committed table
// is stale: the "regenerating produces no diff" check. A rerun on unchanged input writes
// nothing.

import { readFileSync, writeFileSync } from "node:fs";
import {
  buildRows,
  renderTable,
  repoRoot,
  VerbMapError,
  verbMapPaths,
} from "../src/verb-map.ts";

function fail(message: string): never {
  console.error(`generate-verb-map: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const extra = args.find((a) => a !== "--check");
if (extra !== undefined)
  fail(`unknown argument "${extra}" (the only flag is --check)`);

const paths = verbMapPaths(repoRoot());
let rows: ReturnType<typeof buildRows>;
try {
  rows = buildRows(repoRoot());
} catch (e) {
  if (e instanceof VerbMapError) fail(e.message);
  throw e;
}
const table = renderTable(rows);

let existing: string | null = null;
try {
  existing = readFileSync(paths.table, "utf8");
} catch {
  existing = null;
}
if (existing === table) {
  console.log(`generate-verb-map: ${rows.length} commands, table unchanged`);
} else if (check) {
  fail("docs/verb-map.md is stale: run 'bun run generate:verbs' and commit it");
} else {
  writeFileSync(paths.table, table);
  console.log(
    `generate-verb-map: wrote docs/verb-map.md (${rows.length} commands)`,
  );
}
