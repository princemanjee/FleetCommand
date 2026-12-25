// usage: <bun|node> process-tree.mjs <depth> <pidfile>
// A small tree of programs for test/agent-tree.test.ts: each level starts the next, and the top
// one also starts one apart from itself (its own process group), the way an agent program
// starts a command. Each writes its process number to <pidfile> and then idles.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// usage: <bun|node> process-tree.mjs every <pidfile>
// A program that starts a new idle one every 100 ms (at most 100 of them), each writing its
// number to <pidfile> before it is started on.
const every = process.argv[2] === "every";
const depth = every ? 0 : Number(process.argv[2] ?? 2);
const file = process.argv[3];
const self = fileURLToPath(import.meta.url);
appendFileSync(file, `${process.pid}\n`);
if (every) {
  let n = 0;
  const timer = setInterval(() => {
    if (++n > 100) return clearInterval(timer);
    const c = spawn(process.execPath, [self, "0", `${file}.none`], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (c.pid !== undefined) appendFileSync(file, `${c.pid}\n`);
  }, 100);
}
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
