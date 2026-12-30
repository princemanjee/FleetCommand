// Trial for task P30.SS2.SH5.T17. Windows only. The same command in PowerShell and Git Bash:
//   bun dev/p30-t17-rule-and-core.ts
// 1. The rule: made-up numbers through the real `isDescendant` and `processTreeEnd`, for each place
//    where a start that cannot be read lets an older program through, and the proposed rule beside it.
// 2. The ending: a herdr-core of this trial's own (own session, own pipe) is ended with the real
//    `processTreeEnd`, as `endStrays` does for a listed program. Its `end` refuses every process this
//    trial did not start.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processEndExact, processStarted } from "../src/check-procs.ts";
import { processTreeEnd } from "../src/proc.ts";
import {
  descendantsOf,
  isDescendant,
  type StartedOf,
  sampleParents,
  startedOnSystem,
} from "../src/process-tree.ts";

if (process.platform !== "win32") throw new Error("Windows only");

// ---- 1. The rule. ROOT is a step (start 50), WINDOW started long before (10).
const ROOT = 4_000_000_001;
const SHORT = ROOT + 1; // a short program of the step that got the window's old parent number
const WINDOW = ROOT + 2;
const CORE = ROOT + 3; // started by the window
const starts = new Map<number, bigint>([
  [ROOT, 50n],
  [SHORT, 60n],
  [WINDOW, 10n],
  [CORE, 11n],
]);
const parents = new Map([
  [ROOT, 1],
  [SHORT, ROOT],
  [WINDOW, SHORT],
  [CORE, WINDOW],
]);
const alive: StartedOf = (p) => starts.get(p);
const shortEnded: StartedOf = (p) => (p === SHORT ? undefined : starts.get(p));

/** The proposed rule: each start is held against the nearest start above it that can be read. */
function proposed(pid: number, root: number, of: StartedOf): boolean {
  const path: number[] = [];
  for (let at: number | undefined = pid; at !== undefined; ) {
    if (path.includes(at)) return false;
    path.push(at);
    if (at === root) break;
    at = parents.get(at);
  }
  if (path.at(-1) !== root) return false;
  let since: bigint | undefined;
  for (const p of path.reverse()) {
    const s = of(p);
    if (s !== undefined && since !== undefined && s < since) return false;
    since = s ?? since;
  }
  return true;
}

console.log("is the older window taken for a part of the step?");
for (const [what, of, root] of [
  ["the short program still runs", alive, ROOT],
  ["it ended after the snapshot", shortEnded, ROOT],
  ["it is the listed one, and ended", shortEnded, SHORT],
] as const)
  console.log(
    `  ${what}: now ${isDescendant(parents, WINDOW, root, of)}, proposed ${proposed(WINDOW, root, of)}`,
  );
console.log("  (the last needs the start the watch has noted, not a new read)");

const ended: number[] = [];
processTreeEnd(ROOT, {
  system: {
    parents: () =>
      new Map([...parents].filter(([p]) => p !== SHORT || ended.length === 0)),
    startedOf: shortEnded,
    end: (p) => ended.push(p),
  },
});
console.log(
  `processTreeEnd(step) alone ends the window: ${ended.includes(WINDOW)}, its core: ${ended.includes(CORE)}`,
);

// ---- 2. A core of this trial's own.
const hc = Bun.which("hc");
if (hc === null) throw new Error("no hc program");
const folder = mkdtempSync(join(tmpdir(), "fc-t17-"));
const env: Record<string, string | undefined> = {
  ...process.env,
  HC_SESSION: `fc-t17-${process.pid}`,
  LOCALAPPDATA: folder,
};
delete env.HC_SOCKET;
delete env.HC_TERMINAL_SOCKET;
delete env.HC_TERMINAL_ID;
const core = Bun.spawn([hc, "serve"], {
  env,
  stdout: "ignore",
  stderr: "ignore",
  windowsHide: true,
});
const coreStart = processStarted(core.pid);
await Bun.sleep(3000);
spawnSync(hc, ["ls"], { env, windowsHide: true, timeout: 10_000 });
const mine = new Map<number, string>();
for (const p of descendantsOf(sampleParents() ?? new Map(), core.pid)) {
  const s = processStarted(p);
  // Only what is not older than this trial's core, read again here.
  if (s && coreStart && BigInt(s) >= BigInt(coreStart)) mine.set(p, s);
}
console.log(`trial core ${core.pid} and what it started: ${[...mine.keys()]}`);
const refused: number[] = [];
processTreeEnd(core.pid, {
  system: {
    parents: sampleParents,
    startedOf: startedOnSystem,
    end: (p) => {
      const s = mine.get(p);
      if (s === undefined) refused.push(p);
      else processEndExact(p, s);
    },
  },
});
await Bun.sleep(300);
const left = [...mine].filter(([p, s]) => processStarted(p) === s);
console.log(
  `after the ending: ${left.length} of ${mine.size} still run; refused: ${refused.length}`,
);
for (const [p, s] of left) processEndExact(p, s);
rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
