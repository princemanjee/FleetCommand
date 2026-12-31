// Task P31.SS1.SH1.T37: the owner's window ran into its 256 MiB script limit with FleetCommand's plan open under Artifacts,
// its breakdown of 3151 rows on screen. This runs that case in a hidden throwaway window (dev/real.ts: its own store, fleet
// home and window home, all made up) and prints what the window held, for main's page and for this copy's:
//
//   bun dev/p31-t37-breakdown-memory.ts [<out folder>] [--only main|here] [--no-reader-off] [--plan <plan file>]
//
// The plan is made up and as large as FleetCommand's was (about 3,150 rows, 3.3 MB of long texts), with six Tasks that are
// authorized and not started, as the owner's had. --plan takes the items of a real plan file instead: such a file is
// private, keep it and the out folder out of the repo.
// The steps: the window opens (30 s), Artifacts with that plan (30 s), its Breakdown with every level open (60 s), scrolled
// to its end (30 s), then the page is left for four minutes.
// A reader that holds the window still can itself stall a plan's read: the memory is read every 3 s, and this copy is run
// once more with the reader off (one look after each step).
// On Windows the number is the window's script memory (dev/script-heap.ts), the one the 256 MiB limit counts. A Mac lets
// no program read that: there it is every byte the window's program has allocated (dev/mac-heap.ts), never less.
// The goal: never past 160 MiB, and four minutes after the page was left within 15 MiB of the start.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const only = flag("only");
const planFile = flag("plan");
const STEPS = ["artifacts:30", "breakdown:60", "bottom:30", "idle:240"];
const PEAK_MIB = 160;
const BACK_MIB = 15;

export type Step = { name: string; least: number; most: number; end: number };

/** The steps a run of dev/real.ts wrote: the opening first. Null numbers where the memory could not be read. */
export function stepsIn(text: string): Step[] {
  const num = (s: string | undefined) => (s ? Number(s) : Number.NaN);
  return text
    .split("\n")
    .map((l) =>
      /^(\S+)\s+least (?:([\d.]+) MiB|unknown), most (?:([\d.]+) MiB|unknown), at the end (?:([\d.]+) MiB|unknown)/.exec(
        l,
      ),
    )
    .filter((m) => m !== null)
    .map((m) => ({
      name: m[1] as string,
      least: num(m[2]),
      most: num(m[3]),
      end: num(m[4]),
    }));
}

/** What a run says of the goal: the start, the most it held from then on, and where it stood four minutes after. */
export function judged(steps: Step[]) {
  const [opening, ...rest] = steps;
  const start = opening?.end ?? Number.NaN;
  const peak = Math.max(...rest.map((s) => s.most));
  const after = rest.at(-1)?.end ?? Number.NaN;
  const known = [start, peak, after].every(Number.isFinite);
  return {
    start,
    peak,
    after,
    ok: known && peak <= PEAK_MIB && after - start <= BACK_MIB,
    known,
  };
}

function run(out: string, name: string, more: string[]): Step[] {
  const dir = join(out, name);
  rmSync(dir, { recursive: true, force: true });
  const r = spawnSync(
    process.execPath,
    [
      join(root, "dev", "real.ts"),
      dir,
      ...(planFile
        ? ["--plan", resolve(planFile)]
        : ["--tasks", "1900", "--text", "1700", "--waiting", "6"]),
      ...["--expand", "--rounds", "1", "--settle", "30"],
      ...["--trials", STEPS.join(",")],
      ...more,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 20 * 60_000 },
  );
  if (r.status !== 0)
    throw new Error(
      `the run "${name}" ended with ${r.status}: ${`${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-12).join("\n")}`,
    );
  const text = readFileSync(join(dir, "heap.txt"), "utf8");
  if (text.includes("THE WINDOW ENDED"))
    console.log(`${name}: THE WINDOW ENDED during the run`);
  return stepsIn(text);
}

/** main's page as it is committed, in a folder of its own. */
function mainsMod(): string {
  const dir = mkdtempSync(join(tmpdir(), "p31-t37-main-"));
  const ref =
    ["origin/main", "main"].find(
      (r) =>
        spawnSync("git", ["rev-parse", "--verify", "-q", r], { cwd: root })
          .status === 0,
    ) ?? "main";
  const tar = spawnSync("git", ["archive", ref, "mods/fleet-view"], {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (tar.status !== 0) throw new Error(`git archive ${ref}: ${tar.stderr}`);
  const x = spawnSync("tar", ["-x", "-C", dir], { input: tar.stdout });
  if (x.status !== 0) throw new Error(`tar: ${x.stderr}`);
  return join(dir, "mods", "fleet-view");
}

if (import.meta.main) {
  const out =
    !args[0] || args[0].startsWith("--")
      ? mkdtempSync(join(tmpdir(), "p31-t37-"))
      : resolve(args[0]);
  mkdirSync(out, { recursive: true });
  const what =
    process.platform === "win32"
      ? "script memory"
      : "all the window's program has allocated (script memory cannot be read on this system)";
  console.log(
    `MiB, ${what}; the goal: never past ${PEAK_MIB}, and four minutes after within ${BACK_MIB} of the start`,
  );
  console.log(`results in ${out}`);
  const runs: [string, string[]][] = [];
  let mainMod: string | null = null;
  if (only !== "here") {
    mainMod = mainsMod();
    runs.push(["main", ["--mod", mainMod]]);
  }
  if (only !== "main") {
    runs.push(["this copy", []]);
    if (!args.includes("--no-reader-off"))
      runs.push(["this copy, reader off", ["--heap-off"]]);
  }
  const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : "unknown");
  let bad = false;
  for (const [name, more] of runs) {
    const steps = run(out, name.replace(/\W+/g, "-"), more);
    const j = judged(steps);
    console.log(`\n${name}`);
    for (const s of steps)
      console.log(
        `  ${s.name.padEnd(12)} least ${f(s.least).padStart(6)}  most ${f(s.most).padStart(6)}  at the end ${f(s.end).padStart(6)}`,
      );
    console.log(
      `  before ${f(j.start)}, peak ${f(j.peak)}, four minutes after ${f(j.after)} (${f(j.after - j.start)} over the start): ${j.known ? (j.ok ? "within the goal" : "NOT within the goal") : "not established"}`,
    );
    if (name !== "main" && !j.ok) bad = true;
  }
  if (mainMod)
    rmSync(resolve(mainMod, "..", ".."), { recursive: true, force: true });
  if (bad) process.exit(1);
}
