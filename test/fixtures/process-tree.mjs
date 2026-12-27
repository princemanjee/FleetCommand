// usage: <bun|node> process-tree.mjs <depth> <pidfile>
// A small tree of programs for test/agent-tree.test.ts: each level starts the next, and the top
// one also starts one apart from itself (its own process group), the way an agent program
// starts a command. Each writes its process number to <pidfile> and then idles.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// usage: <bun|node> process-tree.mjs every <pidfile>
// A program that starts a new one every 100 ms (at most 40 of them). Each of those starts one
// more, apart from itself, 100 ms later (mode `kid`). Every number is written to <pidfile>.
const every = process.argv[2] === "every";
const kid = process.argv[2] === "kid";
const depth = every || kid ? 0 : Number(process.argv[2] ?? 2);
const file = process.argv[3];
const self = fileURLToPath(import.meta.url);
// Before the number, with the start time, to <pidfile>.noted: a freed number is given to another program (test/same-process.ts).
if (process.versions.bun) {
  const { processStarted } = await import("../../src/check-procs.ts");
  const noted = { pid: process.pid, started: processStarted(process.pid) };
  appendFileSync(`${file}.noted`, `${JSON.stringify(noted)}\n`);
}
appendFileSync(file, `${process.pid}\n`);
if (every) {
  let n = 0;
  const timer = setInterval(() => {
    if (++n > 40) return clearInterval(timer);
    spawn(process.execPath, [self, "kid", file], {
      stdio: "ignore",
      windowsHide: true,
    });
  }, 100);
}
if (kid)
  setTimeout(() => {
    const apart = spawn(process.execPath, [self, "0", file], {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
    if (apart.pid) appendFileSync(`${file}.apart`, `${apart.pid}\n`);
  }, 100);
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
