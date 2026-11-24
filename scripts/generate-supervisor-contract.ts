// Rebuilds src/supervisor-contract.generated.ts from docs/supervisor-contract.md, so the
// First Mate's contract is built into every compiled fleetctl and `fleetctl hq` needs no file
// beside the program. A test fails when the two differ.
// Run with: bun run generate:contract
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const text = readFileSync(join(root, "docs", "supervisor-contract.md"), "utf8");
writeFileSync(
  join(root, "src", "supervisor-contract.generated.ts"),
  // Laid out the way the formatter leaves it, so the format check passes without a rerun.
  `// Generated from docs/supervisor-contract.md by \`bun run generate:contract\`; do not edit.\nexport const SUPERVISOR_CONTRACT: string =\n  ${JSON.stringify(text)};\n`,
);
console.log("wrote src/supervisor-contract.generated.ts");
