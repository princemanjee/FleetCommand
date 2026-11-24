// Rebuilds src/supervisor-contract.generated.ts from docs/supervisor-contract.md, so the
// First Mate's contract is built into every compiled fleetctl and `fleetctl hq` needs no file
// beside the program. A test fails when the two differ.
// Run with: bun run generate:contract
//
// With --check nothing is written and the exit code is non-zero when the committed module is
// stale. A rerun on unchanged input writes nothing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.some((a) => a !== "--check")) {
  console.error("usage: bun scripts/generate-supervisor-contract.ts [--check]");
  process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "src", "supervisor-contract.generated.ts");
const text = readFileSync(join(root, "docs", "supervisor-contract.md"), "utf8");
// Laid out the way the formatter leaves it, so the format check passes without a rerun.
const next = `// Generated from docs/supervisor-contract.md by \`bun run generate:contract\`; do not edit.\nexport const SUPERVISOR_CONTRACT: string =\n  ${JSON.stringify(text)};\n`;
const current = existsSync(target) ? readFileSync(target, "utf8") : "";
if (current === next) {
  console.log("src/supervisor-contract.generated.ts is up to date");
} else if (args.includes("--check")) {
  console.error(
    "src/supervisor-contract.generated.ts is stale; run bun run generate:contract",
  );
  process.exit(1);
} else {
  writeFileSync(target, next);
  console.log("wrote src/supervisor-contract.generated.ts");
}
