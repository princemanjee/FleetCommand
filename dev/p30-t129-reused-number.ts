// Try for task P30.SS1.SH1.T129, on the real process table: `bun dev/p30-t129-reused-number.ts`.
// 1. Reads only: counts the processes that name as parent a number some younger program has now,
//    which is what the old parent-number-only walk took for a child.
// 2. Starts a small tree of its own (a parent and its child), ends it with `processTreeEnd` and
//    shows both are gone. It ends nothing it did not start.
import { spawn } from "node:child_process";
import { processStarted } from "../src/check-procs.ts";
import { processTreeEnd } from "../src/proc.ts";
import {
  descendantsOf,
  sampleParents,
  startedOnSystem,
} from "../src/process-tree.ts";

const names = new Map<number, string>();
const parents = sampleParents(names);
if (parents === undefined) throw new Error("no process table on this system");

let gone = 0;
const reused: string[] = [];
for (const [pid, parent] of parents) {
  if (!parents.has(parent)) {
    gone++;
    continue;
  }
  const child = startedOnSystem(pid);
  const since = startedOnSystem(parent);
  if (child !== undefined && since !== undefined && child < since)
    reused.push(
      `  ${names.get(pid)} (${pid}) is older than ${names.get(parent)} (${parent})`,
    );
}
console.log(`${parents.size} processes on ${process.platform}`);
console.log(`${gone} name a parent number nothing has now`);
console.log(
  `${reused.length} name a parent number a younger program has now (not their parent)`,
);
for (const line of reused) console.log(line);

const sleep = "setInterval(() => {}, 1000)";
const root = spawn(
  process.execPath,
  [
    "-e",
    `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(sleep)}], { stdio: "ignore" }); ${sleep}`,
  ],
  { stdio: "ignore", windowsHide: true },
);
const rootPid = root.pid as number;
let tree: { pid: number; started: string }[] = [];
for (let i = 0; i < 100 && tree.length < 2; i++) {
  await Bun.sleep(100);
  tree = descendantsOf(sampleParents() ?? new Map(), rootPid).flatMap((pid) => {
    const started = processStarted(pid);
    return started === undefined ? [] : [{ pid, started }];
  });
}
processTreeEnd(rootPid);
await Bun.sleep(1000);
const left = tree.filter((p) => processStarted(p.pid) === p.started);
console.log(
  `own tree of ${tree.length} processes ended; still running: ${left.length}`,
);
if (tree.length < 2 || left.length > 0) process.exit(1);
