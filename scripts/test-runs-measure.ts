// Measure what a machine can carry: one, two, three ... full test runs at once (task
// P30.SS1.SH1.T71). The default for the most runs at once (src/test-queue.ts) is set from what
// this printed on the Mac.
//
//   bun scripts/test-runs-measure.ts <copy 1> <copy 2> <copy 3>
//
// Each copy is its own checkout of this repository with its packages installed. Round n starts
// `bun scripts/test-all.ts` in the first n copies at the same moment and waits for all of them.
// The measurement waits in the machine's test queue until no suite runs, takes a run place and
// tells its own runs the place is held. For each run it prints the time, the totals and the
// failing tests; for each round the highest load and the lowest free memory seen. Other work on
// the machine (agents, a run another copy starts beside it) is in the numbers: read the load
// "before" each round. Same command on macOS and Windows.
import { cpus, loadavg } from "node:os";
import {
  TEST_LOCK_HELD_ENV,
  takeTestLock,
  testLockPath,
} from "../src/test-lock.ts";
import { freeGbNow as freeGb } from "../src/test-queue.ts";

interface RunSeen {
  copy: string;
  seconds: number;
  exitCode: number | null;
  total: string;
  failed: string[];
}

async function oneRun(
  copy: string,
  env: Record<string, string>,
): Promise<RunSeen> {
  const started = Date.now();
  const proc = Bun.spawn([process.execPath, "scripts/test-all.ts"], {
    cwd: copy,
    env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [out, err, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const text = `${out}\n${err}`;
  const failed = new Set<string>();
  for (const m of text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm))
    failed.add(m[1] as string);
  for (const m of text.matchAll(/^FAILED: (.*)$/gm))
    failed.add(`FAILED: ${(m[1] as string).slice(0, 200)}`);
  return {
    copy,
    seconds: Math.round((Date.now() - started) / 1000),
    exitCode,
    total: /^TOTAL: .*$/m.exec(text)?.[0] ?? "no total",
    failed: [...failed].sort(),
  };
}

if (import.meta.main) {
  const copies = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (copies.length === 0) {
    console.error(
      "name one checkout for each run: bun scripts/test-runs-measure.ts <copy> ...",
    );
    process.exit(1);
  }
  console.log(
    `${cpus().length} cores, ${freeGb().toFixed(1)} GB free, load ${loadavg()[0]?.toFixed(1)} before the lock`,
  );
  const release = await takeTestLock({ log: (l) => console.log(l), most: 1 });
  process.on("exit", () => release());
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined) env[k] = v;
  const held = testLockPath();
  if (held !== null) env[TEST_LOCK_HELD_ENV] = held;
  for (let n = 1; n <= copies.length; n++) {
    // Let the last round's load fall before the next is measured.
    await new Promise((r) => setTimeout(r, n === 1 ? 0 : 60_000));
    const before = { load: loadavg()[0] ?? 0, freeGb: freeGb() };
    let maxLoad = 0;
    let minFree = Number.POSITIVE_INFINITY;
    const sample = setInterval(() => {
      maxLoad = Math.max(maxLoad, loadavg()[0] ?? 0);
      minFree = Math.min(minFree, freeGb());
    }, 5_000);
    const started = Date.now();
    const runs = await Promise.all(
      copies.slice(0, n).map((c) => oneRun(c, env)),
    );
    clearInterval(sample);
    console.log(
      `\n=== ${n} at once: ${Math.round((Date.now() - started) / 1000)} s; load ${before.load.toFixed(1)} before, ${maxLoad.toFixed(1)} highest; free memory ${before.freeGb.toFixed(1)} GB before, ${minFree.toFixed(1)} GB lowest ===`,
    );
    for (const r of runs) {
      console.log(`${r.copy}: ${r.seconds} s, exit ${r.exitCode}, ${r.total}`);
      for (const f of r.failed) console.log(`    ${f}`);
    }
  }
  release();
  process.exit(0);
}
