// usage: <bun|node> process-tree.mjs <depth> <pidfile>
// A small tree of programs for test/agent-tree.test.ts: each level starts the next, and the top
// one also starts one apart from itself (its own process group), the way an agent program
// starts a command. Each writes its process number to <pidfile> and then idles.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const depth = Number(process.argv[2] ?? 2);
const file = process.argv[3];
const self = fileURLToPath(import.meta.url);
appendFileSync(file, `${process.pid}\n`);
if (depth > 0) {
  spawn(process.execPath, [self, String(depth - 1), file], {
    stdio: "ignore",
    windowsHide: true,
  });
  if (depth === 2)
    spawn(process.execPath, [self, "0", file], {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
}
setInterval(() => {}, 1000);
