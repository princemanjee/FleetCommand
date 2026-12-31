// Task P31.SS1.SH1.T40: what the window holds after each of ten rounds of opening a large plan on the project's Plan page and
// leaving it, for main's page and for this copy's, one hidden throwaway window at a time (dev/real.ts: its own store, fleet
// home and window home, all made up):
//
//   bun dev/p31-t40-plan-rounds.ts [<out folder>] [--only main|here] [--open 10] [--leave 20] [-- <more words for dev/real.ts>]
//
// The plan has 3,162 rows and 3.3 MB of long texts. A round: the plan's page for --open seconds after its plan is in, then the
// dashboard for --leave seconds. A plan that was left is kept for two minutes (livestart.js KEEP_PLAN_MS), so with --leave
// under 125 it is on hand at every round, and with more it goes and is read again.
// "held" is the least the window had while the dashboard stood: what is left once the collector ran. On Windows it is script
// memory; on a Mac every byte the window's program has allocated (dev/mac-heap.ts).
// The goal: after round ten within 5 MiB of round two.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
export const ROUNDS = 10;
const OVER_MIB = 5;

export type Round = { round: number; peak: number; held: number; end: number };

/** The rounds a run of dev/real.ts wrote; NaN where the memory could not be read. */
export function roundsIn(text: string): Round[] {
  const num = (s: string | undefined) => (s ? Number(s) : Number.NaN);
  const out: Round[] = [];
  let now: Round | undefined;
  for (const l of text.split("\n")) {
    const r = /^round (\d+)$/.exec(l);
    if (r) {
      now = {
        round: Number(r[1]),
        peak: Number.NaN,
        held: Number.NaN,
        end: Number.NaN,
      };
      out.push(now);
    }
    const m =
      /^(plan|idle)\s+least (?:([\d.]+) MiB|unknown), most (?:([\d.]+) MiB|unknown), at the end (?:([\d.]+) MiB|unknown)/.exec(
        l,
      );
    if (!m || !now) continue;
    if (m[1] === "plan") now.peak = num(m[3]);
    else {
      now.held = num(m[2]);
      now.end = num(m[4]);
    }
  }
  return out;
}

/** How much more the last round left than the second one, against the goal. */
export function judged(rounds: Round[]) {
  const at = (n: number) =>
    rounds.find((r) => r.round === n)?.held ?? Number.NaN;
  const over = at(ROUNDS) - at(2);
  const known =
    rounds.length === ROUNDS && rounds.every((r) => Number.isFinite(r.held));
  return {
    over,
    perRound: over / (ROUNDS - 2),
    known,
    ok: known && over <= OVER_MIB,
  };
}

function run(out: string, name: string, more: string[], stands: string) {
  const dir = join(out, name.replace(/\W+/g, "-"));
  rmSync(dir, { recursive: true, force: true });
  const r = spawnSync(
    process.execPath,
    [
      join(root, "dev", "real.ts"),
      dir,
      ...["--tasks", "1900", "--text", "1700", "--settle", "30"],
      ...["--rounds", String(ROUNDS), "--trials", stands, "--shots"],
      ...more,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 60 * 60_000 },
  );
  if (r.status !== 0)
    throw new Error(
      `the run "${name}" ended with ${r.status}: ${`${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-12).join("\n")}`,
    );
  return roundsIn(readFileSync(join(dir, "heap.txt"), "utf8"));
}

/** main's page as it is committed, in a folder of its own. */
function mainsMod(): string {
  const dir = mkdtempSync(join(tmpdir(), "p31-t40-main-"));
  const tar = spawnSync("git", ["archive", "origin/main", "mods/fleet-view"], {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (tar.status !== 0) throw new Error(`git archive: ${tar.stderr}`);
  const x = spawnSync("tar", ["-x", "-C", dir], { input: tar.stdout });
  if (x.status !== 0) throw new Error(`tar: ${x.stderr}`);
  return join(dir, "mods", "fleet-view");
}

if (import.meta.main) {
  const cut = process.argv.indexOf("--");
  const args = process.argv.slice(2, cut < 0 ? undefined : cut);
  const more = cut < 0 ? [] : process.argv.slice(cut + 1);
  const flag = (n: string) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const only = flag("only");
  const out =
    !args[0] || args[0].startsWith("--")
      ? mkdtempSync(join(tmpdir(), "p31-t40-"))
      : resolve(args[0]);
  mkdirSync(out, { recursive: true });
  const stands = `plan:${flag("open") ?? 10},idle:${flag("leave") ?? 20}`;
  console.log(
    `MiB held after each round (${stands}); the goal: round ${ROUNDS} within ${OVER_MIB} of round 2`,
  );
  console.log(`results in ${out}`);
  const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : "unknown");
  let bad = false;
  for (const name of ["main", "this copy"]) {
    if (only && (only === "main") !== (name === "main")) continue;
    const mod = name === "main" ? mainsMod() : null;
    try {
      const rounds = run(
        out,
        name,
        [...(mod ? ["--mod", mod] : []), ...more],
        stands,
      );
      const j = judged(rounds);
      console.log(`\n${name}`);
      console.log(`  held  ${rounds.map((r) => f(r.held)).join("  ")}`);
      console.log(`  peak  ${rounds.map((r) => f(r.peak)).join("  ")}`);
      console.log(
        `  round ${ROUNDS} over round 2: ${f(j.over)} (${f(j.perRound)} a round): ${j.known ? (j.ok ? "within the goal" : "NOT within the goal") : "not established"}`,
      );
      if (name !== "main" && !j.ok) bad = true;
    } finally {
      if (mod)
        rmSync(resolve(mod, "..", ".."), { recursive: true, force: true });
    }
  }
  if (bad) process.exit(1);
}
