// Runs examples/workflows/sample.js against the fake agent (task P21.SS4.SH1.T1).
//
//   bun scripts/workflow-sample.ts          run it; a second run replays every call
//   bun scripts/workflow-sample.ts --fresh  forget the earlier run first
//
// The call records are kept in the system temp folder between runs, so the
// second run reads the first run's records and replays them.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFakeAgent } from "../src/workflow-fake-agent";
import { type CallRecord, runWorkflow } from "../src/workflow-sandbox";

const scriptPath = join(
  import.meta.dir,
  "..",
  "examples",
  "workflows",
  "sample.js",
);
const recordsPath = join(tmpdir(), "fleet-workflow-sample-records.json");

if (process.argv.includes("--fresh")) rmSync(recordsPath, { force: true });
const previous: CallRecord[] = existsSync(recordsPath)
  ? JSON.parse(readFileSync(recordsPath, "utf8"))
  : [];

const agent = makeFakeAgent();
const r = await runWorkflow(readFileSync(scriptPath, "utf8"), {
  agent,
  previous,
});
writeFileSync(recordsPath, JSON.stringify(r.calls, null, 2));

console.log(`workflow ${r.meta?.name}: ${r.status}`);
for (const c of r.calls) {
  console.log(
    `  #${c.index} ${c.label} [${c.phase}] ${c.replayed ? "replayed" : "ran"} -> ${JSON.stringify(c.result)}`,
  );
}
for (const line of r.logs) console.log(`  log: ${line}`);
console.log(
  `calls: ${r.calls.length}, ran by the agent: ${r.ran}, replayed: ${r.replayed}`,
);
console.log(`records: ${recordsPath}`);
if (r.status !== "done") {
  console.error(r.error);
  process.exit(1);
}
