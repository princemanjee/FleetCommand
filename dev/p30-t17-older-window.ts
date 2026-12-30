// Trial for task P30.SS2.SH5.T17. Windows only. The same command in PowerShell and Git Bash:
//   bun dev/p30-t17-older-window.ts [seconds] [victims]
// Can the merge check's watch (src/check-procs.ts) list a program that is OLDER than the check's step?
// "Victims" are small programs this trial starts, each through a starter that ends at once, so each
// names a parent number that is free. Then a step starts short programs, as a test run does, so
// Windows gives those numbers out again, while the REAL watch looks.
// The trial only READS the watch's list. It never calls endStrays or close, which end programs:
// with this fault they could end a program of the owner's. At the end it ends the step and the
// victims, each by its number and start time.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  processEndExact,
  processName,
  processStarted,
  watchCheck,
} from "../src/check-procs.ts";

if (process.platform !== "win32") throw new Error("Windows only");
const PING = "C:\\Windows\\System32\\PING.EXE";
const SHORT = "C:\\Windows\\System32\\where.exe";
const mode = process.argv[2];

function starter(): void {
  const p = spawn(PING, ["-n", "900", "127.0.0.1"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  console.log(p.pid);
  p.unref();
  process.exit(0);
}

/** Short programs, 12 at a time, until this one is ended. */
function step(): void {
  const one = () => {
    spawn(SHORT, ["/Q", "cmd"], { stdio: "ignore", windowsHide: true }).once(
      "close",
      one,
    );
  };
  for (let i = 0; i < 12; i++) one();
}

async function trial(seconds: number, wanted: number): Promise<void> {
  const victims = new Map<number, { started: string; parent: number }>();
  for (let i = 0; i < wanted; i++) {
    const s = Bun.spawn([process.execPath, import.meta.path, "starter"], {
      stdout: "pipe",
      windowsHide: true,
    });
    const pid = Number((await new Response(s.stdout).text()).trim());
    await s.exited;
    const started = processStarted(pid);
    if (started !== undefined) victims.set(pid, { started, parent: s.pid });
  }
  const dir = mkdtempSync(join(tmpdir(), "fc-t17-"));
  const watch = watchCheck(join(dir, "check"), "T17-trial");
  const child = spawn(process.execPath, [import.meta.path, "step"], {
    stdio: "ignore",
    windowsHide: true,
  });
  const root = child.pid as number;
  const rootStart = processStarted(root) as string;
  watch.step(root);
  console.log(`${victims.size} victims; the step ${root} started after them`);
  await Bun.sleep(seconds * 1000);
  processEndExact(root, rootStart);
  const { procs } = JSON.parse(
    readFileSync(join(dir, "check.procs.json"), "utf8"),
  ) as { procs: { pid: number; started: string }[] };
  const older = procs.filter((p) => BigInt(p.started) < BigInt(rootStart));
  console.log(`listed by the watch in ${seconds} s: ${procs.length}`);
  console.log(`older than the step, so not its own: ${older.length}`);
  for (const p of older) {
    const v = victims.get(p.pid);
    const whose =
      v?.started === p.started
        ? `victim, names parent ${v.parent}`
        : "NOT started by this trial";
    console.log(`  ${p.pid} ${processName(p.pid)}: ${whose}`);
  }
  for (const [pid, v] of victims) processEndExact(pid, v.started);
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}

if (mode === "starter") starter();
else if (mode === "step") step();
else await trial(Number(mode ?? 60), Number(process.argv[3] ?? 40));
