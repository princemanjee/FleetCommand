// `fleetctl land ...` (task P2.SS1.SH1.T57, decision D29): the landing queue from the command line.
//   land status [--root DIR] [--json]   every Task accepted and not landed, with how long it waited; a
//                                       landing whose runner died, or that nobody runs, is taken up again
//   land run [--root DIR]               run the queue now (catch-up workers that reported done land)
//   land retry <task> [--root DIR]      put a stuck Task back on the queue and run it; refused while it clashes
//                                       with main or a Task ahead of it, unless --despite-clash "<why>" is given
//   land cancel <task> [--root DIR]     drop a Task's entry from the queue (bug B36)
//   land clean-branches [--dry-run] [--root DIR]   delete task branches on origin that are merged into main (T125)
//   land setup [--dry-run] [--machine SECTOR]
//                                       write `land = { auto = true, machine = "..." }` into every
//                                       registered spacedock's charter that has no land setting yet,
//                                       and record the landing machine where none is (bug B36): this
//                                       one when it can push to origin, else the other paired Sector
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mains } from "./accepted-commit.ts";
import { type CallerIo, refuseAgent } from "./agent-guard.ts";
import { defaultBase } from "./berth.ts";
import { shipBranchOf } from "./bridge-log.ts";
import { CharterError, parseCharter } from "./charter.ts";
import { CLASH_OPTION } from "./clashes.ts";
import { SILO_DIR } from "./commission.ts";
import {
  type FleetHomeOptions,
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
  spacedockMirrorDir,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import {
  cancelLanding,
  enqueueLanding,
  type LandOptions,
  landElsewhereAt,
  landStatus,
  localLandSector,
  overdueLandings,
  readLandQueue,
  realRun,
  runLandQueue,
  seeIdleWorkers,
  startLandRun,
  type Waiting,
  waitingLine,
} from "./land.ts";
import { cleanMergedBranches } from "./land-branch-delete.ts";
import {
  findItem,
  findRepoRoot,
  notAccepted,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { isSectorName, pairedSectors } from "./sector-names.ts";
import { TASK_BRANCH_PREFIX } from "./ship-merge.ts";
import { wholeTestGateAnywhere } from "./window-check-fetch.ts";

/** The last lines of a failed step's output that `land status` prints; `--json` has all that is kept. */
const SHOWN_OUTPUT = 60;

export const LAND_USAGE = `Usage: fleetctl land status [--root DIR] [--json]
       fleetctl land run [--root DIR]
       fleetctl land queue <task> [--root DIR]
       fleetctl land show <task> [--root DIR] [--json]
       fleetctl land retry <task> [--despite-clash "<why>"] [--root DIR]
       fleetctl land cancel <task> [--root DIR]
       fleetctl land setup [--dry-run] [--machine SECTOR]
       fleetctl land clean-branches [--dry-run] [--root DIR]`;

export interface LandCommandOptions
  extends Pick<CallerIo, "cwd" | "env" | "callerRole"> {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
  /** The landing steps; tests pass stand-ins. */
  land?: LandOptions;
  /** Starts the run `land status` finds missing; default `startLandRun`. */
  start?: (root: string) => boolean | Promise<boolean>;
  /** Whether this machine can push the repository at `root` to origin; tests pass a stand-in. */
  canPush?: (root: string) => PushProbe;
  /** The paired Sectors; default from the fleet settings. */
  sectors?: string[];
}

interface Parsed {
  positional: string[];
  root?: string;
  json: boolean;
  dryRun: boolean;
  machine?: string;
  clashReason?: string;
}

function parse(args: string[]): Parsed | string {
  const out: Parsed = { positional: [], json: false, dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") out.json = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--machine") {
      const v = args[++i];
      if (v === undefined || !isSectorName(v))
        return "option --machine needs a Sector name";
      out.machine = v;
    } else if (a === CLASH_OPTION) {
      const v = args[++i];
      if (v === undefined) return `option ${a} needs the reason`;
      out.clashReason = v;
    } else if (a === "--root" || a === "--repo") {
      const v = args[++i];
      if (v === undefined) return `option ${a} needs a value`;
      out.root = v;
    } else if (a.startsWith("--root=") || a.startsWith("--repo="))
      out.root = a.slice(a.indexOf("=") + 1);
    else if (a.startsWith("--")) return `unknown option ${a}`;
    else out.positional.push(a);
  }
  return out;
}

/**
 * The `land` setting `land setup` writes for a spacedock, by its name (the owner's four, D29), as a
 * top-level inline table, so a key added at the end of the charter later stays top-level.
 */
export function landTableFor(name: string, machine?: string): string {
  const m = machine === undefined ? "" : `, machine = "${machine}"`;
  // MemPalace's origin is the public upstream: never pushed to.
  if (/^mempalace$/i.test(name))
    return `land = { auto = true, push = false${m} }`;
  // FleetCommand: every paired Sector runs the new build after each landing.
  if (/^fleetcommand$/i.test(name))
    return `land = { auto = true${m}, after = ["sectors: git pull --ff-only && bun run upgrade"] }`;
  return `land = { auto = true${m} }`;
}

/**
 * Add the `land` setting to the charter at `file` unless it has one (`land = ...` or `[land]`). It
 * goes before the first table, where a top-level key belongs. The new text must still be a valid
 * charter, or nothing is written.
 */
export function addLandTable(
  file: string,
  name: string,
  dryRun = false,
  machine?: string,
): "added" | "present" | "no charter" {
  if (!existsSync(file)) return "no charter";
  const text = readFileSync(file, "utf8");
  if (/^\s*(\[land\]|land\s*=)/m.test(text)) return "present";
  const lines = text.split(/(?<=\n)/);
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const at = firstTable < 0 ? lines.length : firstTable;
  const before = lines.slice(0, at).join("");
  const line = `${landTableFor(name, machine)}\n`;
  const next = `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${line}${lines.slice(at).join("")}`;
  parseCharter(next); // throws CharterError when the result would not load
  if (!dryRun) writeFileSync(file, next);
  return "added";
}

/**
 * Record `machine` as the landing machine in the charter at `file` whose land setting has none
 * (`land = { ... }` on one line, or a `[land]` table). Returns the machine already recorded instead
 * when there is one. The new text must still be a valid charter, or nothing is written.
 */
export function addLandMachine(
  file: string,
  machine: string,
  dryRun = false,
):
  | { result: "added" }
  | { result: "present"; machine: string }
  | { result: "no land setting" } {
  if (!existsSync(file)) return { result: "no land setting" };
  const text = readFileSync(file, "utf8");
  const have = parseCharter(text).land.machine;
  if (have !== undefined) return { result: "present", machine: have };
  let next: string | undefined;
  const inline = /^(\s*land\s*=\s*\{)(\s*)(\}?)/m.exec(text);
  if (inline !== null) {
    const empty = inline[3] === "}";
    next = text.replace(
      inline[0],
      `${inline[1]} machine = "${machine}"${empty ? " " : ","}${inline[2] === "" ? " " : inline[2]}${inline[3]}`,
    );
  } else {
    const table = /^\s*\[land\][^\n]*\n?/m.exec(text);
    if (table !== null) {
      const at = table.index + table[0].length;
      const nl = table[0].endsWith("\n") ? "" : "\n";
      next = `${text.slice(0, at)}${nl}machine = "${machine}"\n${text.slice(at)}`;
    }
  }
  if (next === undefined) return { result: "no land setting" };
  if (parseCharter(next).land.machine !== machine)
    throw new CharterError([`land.machine could not be written into ${file}`]);
  if (!dryRun) writeFileSync(file, next);
  return { result: "added" };
}

/** Change the recorded landing machine in the charter at `file` to `machine`. */
export function replaceLandMachine(
  file: string,
  machine: string,
  dryRun = false,
): void {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/(?<=\n)/);
  let inLand = false;
  let done = false;
  const out = lines.map((l) => {
    if (done) return l;
    if (/^\s*\[/.test(l)) inLand = /^\s*\[land\]/.test(l);
    const onLandLine = /^\s*land\s*=/.test(l);
    if ((inLand || onLandLine) && /\bmachine\s*=\s*"[^"]*"/.test(l)) {
      done = true;
      return l.replace(/\bmachine\s*=\s*"[^"]*"/, `machine = "${machine}"`);
    }
    return l;
  });
  const next = out.join("");
  if (parseCharter(next).land.machine !== machine)
    throw new CharterError([`land.machine could not be changed in ${file}`]);
  if (!dryRun) writeFileSync(file, next);
}

/** Whether this machine can push to origin, and if not, why. */
export interface PushProbe {
  ok: boolean;
  reason: string;
}

/**
 * Ask origin whether this machine may push the default branch: `git push --dry-run` authenticates
 * for a push without sending anything. A refusal for being behind still proves the right to push.
 */
export function probePush(root: string): PushProbe {
  const remote = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  if (remote.status !== 0) return { ok: true, reason: "no origin remote" };
  let branch: string;
  try {
    branch = defaultBase(root);
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  const r = spawnSync(
    "git",
    [
      "push",
      "--dry-run",
      "--porcelain",
      "origin",
      `refs/heads/${branch}:refs/heads/${branch}`,
    ],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      windowsHide: true,
    },
  );
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status === 0) return { ok: true, reason: `can push ${branch}` };
  // Behind origin: the server took the credentials and refused only the update.
  if (/\[rejected\]|non-fast-forward|fetch first/.test(output))
    return { ok: true, reason: `can push ${branch} (behind origin now)` };
  const lines = output.split(/\r?\n/).filter((l) => l.trim() !== "");
  const last =
    lines.find((l) => /^(fatal|error|remote):/i.test(l)) ??
    lines[0] ??
    (r.error?.message || `exit ${r.status}`);
  return { ok: false, reason: `git push --dry-run origin ${branch}: ${last}` };
}

/**
 * The Sector that should land for the spacedock at `root`: `--machine` when given; this one when it
 * can push (or the charter never pushes); else the one other paired Sector; else none, with why.
 */
function chooseLandMachine(
  root: string,
  file: string,
  p: Parsed,
  o: LandCommandOptions,
  local: string,
): { machine?: string; note: string } {
  if (p.machine !== undefined) return { machine: p.machine, note: "as named" };
  let push = true;
  try {
    if (existsSync(file))
      push = parseCharter(readFileSync(file, "utf8")).land.push;
  } catch {
    push = true;
  }
  if (!push) return { machine: local, note: "it never pushes" };
  const probe = (o.canPush ?? probePush)(root);
  if (probe.ok) return { machine: local, note: probe.reason };
  const others = sectorsOf(o).filter((s) => s !== local);
  if (others.length === 1)
    return {
      machine: others[0],
      note: `this machine (${local}) cannot push: ${probe.reason}`,
    };
  return {
    note: `this machine (${local}) cannot push (${probe.reason}) and no single other Sector can be named; run fleetctl land setup --machine <sector>`,
  };
}

function sectorsOf(o: LandCommandOptions): string[] {
  if (o.sectors !== undefined) return o.sectors;
  try {
    return pairedSectors(
      readFleetSettings(getFleetHome({ home: o.home, fleetHome: o.fleetHome })),
    );
  } catch {
    return pairedSectors(null);
  }
}

function docks(
  root: string | undefined,
  o: LandCommandOptions,
): { name: string; path: string }[] {
  if (root !== undefined) {
    const top = findRepoRoot(root, { home: o.home });
    return [
      { name: top.split(/[\\/]/).filter(Boolean).pop() ?? top, path: top },
    ];
  }
  const fo: FleetHomeOptions = { home: o.home, fleetHome: o.fleetHome };
  return listSpacedocks(fo)
    .filter((s) => s.exists)
    .map((s) => ({ name: s.name, path: s.path }));
}

/**
 * Whether the Task marked done did land (task P30.SS2.SH5.T14): the queue landed it since its accept, or the commit
 * it was accepted on (else its branch) is in the default branch or its Ship's. Done alone proves nothing.
 */
function hasLanded(root: string, item: PlanItem): boolean {
  if (item.status !== "done") return false;
  const since = item.accepted?.at ?? "";
  if (
    readLandQueue(root).some(
      (e) =>
        e.task === item.id &&
        e.state === "landed" &&
        (e.landed_at ?? e.updated_at) >= since,
    )
  )
    return true;
  const head =
    item.accepted?.commit ?? `refs/heads/${TASK_BRANCH_PREFIX}${item.id}`;
  const into = [
    ...mains(root),
    ...(item.parent === null
      ? []
      : [`refs/heads/${shipBranchOf(item.parent)}`]),
  ];
  return into.some(
    (to) =>
      runGitHidden(root, ["merge-base", "--is-ancestor", head, to]).code === 0,
  );
}

/** Run `fleetctl land ...`; returns the exit code. */
export async function runLandCommand(
  args: string[],
  o: LandCommandOptions,
): Promise<number> {
  const p = parse(args.slice(1));
  const verb = args[0];
  if (typeof p === "string") {
    o.err(p);
    o.err(LAND_USAGE);
    return 1;
  }
  const lo: LandOptions = {
    home: o.home,
    log: (l) => o.out(`landing: ${l}`),
    ...o.land,
  };
  try {
    if (verb === "status" && p.positional.length === 0) {
      const all: {
        spacedock: string;
        path: string;
        waiting: Waiting[];
        /** A run was started for the entries that had none (task P30.SS1.SH1.T28). */
        resumed: boolean;
      }[] = [];
      for (const d of docks(p.root, o)) {
        let waiting: Waiting[];
        try {
          // Look at the catch-up workers now, so an idle one is not called working (task P30.SS1.SH1.T46).
          if (landElsewhereAt(d.path, lo) === undefined)
            await seeIdleWorkers(d.path, lo);
          waiting = landStatus(d.path, lo);
        } catch {
          continue; // a folder that is no longer a repository has nothing waiting
        }
        if (waiting.length === 0) continue;
        const resumed =
          waiting.some((w) => w.idle) &&
          landElsewhereAt(d.path, lo) === undefined &&
          (await (o.start ?? startLandRun)(d.path));
        all.push({ spacedock: d.name, path: d.path, waiting, resumed });
      }
      if (p.json) {
        const overdue = all.reduce(
          (n, d) => n + overdueLandings(d.waiting).length,
          0,
        );
        o.out(JSON.stringify({ spacedocks: all, overdue }, null, 2));
        return 0;
      }
      if (all.length === 0) o.out("nothing waiting to land");
      for (const d of all) {
        const away = landElsewhereAt(d.path, lo);
        o.out(
          away === undefined
            ? `${d.spacedock}:`
            : `${d.spacedock}: (${away}; fleetctl land cancel <task> drops an entry)`,
        );
        for (const w of d.waiting) {
          o.out(
            `  ${waitingLine(w)}${d.resumed && w.idle ? "; taken up again now" : ""}`,
          );
          // What the failed step printed, while main is tried and after (task P31.SS1.SH1.T32).
          if (w.failed !== undefined && w.state !== "queued")
            for (const l of w.failed.output.split(/\r?\n/).slice(-SHOWN_OUTPUT))
              o.out(`    | ${l}`);
        }
      }
      return 0;
    }
    // Where one Task stands (task P30.SS2.SH5.T14): what a Merge press reads until it is over. Writes nothing.
    if (verb === "show" && p.positional.length === 1) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const task = p.positional[0] as string;
      const item = findItem(requirePlan(root, { home: o.home }), task);
      const e =
        readLandQueue(root).find(
          (x) => x.task === task && x.state !== "landed",
        ) === undefined
          ? undefined
          : landStatus(root, lo).find((x) => x.task === task);
      const s =
        e === undefined
          ? { task, state: hasLanded(root, item) ? "landed" : "none" }
          : {
              task,
              state: e.state,
              step: e.step,
              reason: e.reason,
              merged: e.steps.includes("merge"),
              runner_died: e.state === "landing" && e.runner_died === true,
            };
      o.out(p.json ? JSON.stringify(s) : `${task}: ${s.state}`);
      return 0;
    }
    if (
      (verb === "run" && p.positional.length === 0) ||
      ((verb === "retry" || verb === "queue" || verb === "cancel") &&
        p.positional.length === 1)
    )
      await refuseAgent(
        verb === "cancel"
          ? "takes a Task off the landing queue"
          : "runs the landing queue",
        o,
      );
    if (verb === "run" && p.positional.length === 0) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const away = landElsewhereAt(root, lo);
      if (away !== undefined) {
        o.err(`not landing here: ${away}; run it on that machine`);
        return 1;
      }
      const r = await runLandQueue(root, lo);
      if (r.busy) o.out("another landing is running here; it lands the queue");
      else if (
        r.landed.length +
          r.stuck.length +
          r.catchingUp.length +
          r.passed.length ===
        0
      )
        o.out("nothing to land");
      for (const t of r.landed) o.out(`landed ${t}`);
      for (const x of r.passed)
        o.out(`not landed here: ${x.task}: ${x.reason}`);
      for (const s of r.stuck)
        o.err(`${s.task} stopped at ${s.step}: ${s.reason}`);
      return r.stuck.length > 0 ? 1 : 0;
    }
    // A screen's Merge press (task P30.SS2.SH5.T14): onto the queue and back at once, the run goes on by itself.
    if (verb === "queue" && p.positional.length === 1) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const task = p.positional[0] as string;
      const away = landElsewhereAt(root, lo);
      if (away !== undefined) {
        o.err(`not landing ${task} here: ${away}; merge it on that machine`);
        return 1;
      }
      const item = findItem(requirePlan(root, { home: o.home }), task);
      // An open entry, or a Task that has landed, is answered as it stands: nothing is changed and no gate is asked
      // again. Only a stuck entry is queued anew.
      const open = readLandQueue(root).find(
        (x) => x.task === task && x.state !== "landed",
      );
      const stands = open !== undefined && open.state !== "stuck";
      if (!stands) {
        if (open === undefined && hasLanded(root, item)) {
          o.out(`${task} has landed already; nothing was queued`);
          return 0;
        }
        if (item.accepted === undefined) {
          o.err(
            `${task} is not merged: ${notAccepted(task)} (nothing was merged)`,
          );
          return 1;
        }
        await enqueueLanding(root, task, lo);
      }
      const said = stands
        ? `${task} is on the landing queue already: ${open.state}`
        : `queued ${task}; it is landing`;
      // A catch-up worker's entry waits for its report. A run for any other is started: with one at work it does
      // nothing, and it takes up what a dead one left.
      if (open?.state !== "catching-up") {
        let started = false;
        try {
          started = await (o.start ?? startLandRun)(root);
        } catch {
          // said below, as a start that answered no
        }
        if (!started) {
          o.err(
            `queued ${task}, but no landing run could be started: fleetctl land run lands it`,
          );
          return 1;
        }
      }
      o.out(said);
      return 0;
    }
    if (verb === "retry" && p.positional.length === 1) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const task = p.positional[0] as string;
      const away = landElsewhereAt(root, lo);
      if (away !== undefined) {
        o.err(
          `not landing ${task} here: ${away}; run it on that machine, or fleetctl land cancel ${task} to drop it`,
        );
        return 1;
      }
      const whole = await wholeTestGateAnywhere(root, task, {
        home: o.home,
        env: o.env,
      });
      for (const l of whole.lines) o.out(l);
      if (whole.refused !== undefined) {
        o.err(`not queued: ${whole.refused}`);
        return 1;
      }
      await enqueueLanding(root, task, {
        ...lo,
        ...(p.clashReason === undefined ? {} : { clashReason: p.clashReason }),
      });
      const r = await runLandQueue(root, lo);
      if (r.busy)
        o.out(
          `queued ${task}; another landing is running here and lands it next`,
        );
      for (const t of r.landed) o.out(`landed ${t}`);
      for (const x of r.passed)
        o.out(`not landed here: ${x.task}: ${x.reason}`);
      for (const c of r.catchingUp)
        o.out(`${c.task} waits for its catch-up worker: ${c.reason}`);
      for (const s of r.stuck)
        o.err(`${s.task} stopped at ${s.step}: ${s.reason}`);
      return r.stuck.length > 0 ? 1 : 0;
    }
    if (verb === "cancel" && p.positional.length === 1) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const task = p.positional[0] as string;
      const e = await cancelLanding(root, task, lo);
      if (e === undefined) {
        o.err(`${task} is not on the landing queue here`);
        return 1;
      }
      o.out(
        `dropped ${task} from the landing queue (it was ${e.state}${e.steps.length > 0 ? `, done: ${e.steps.join(", ")}` : ""}); nothing was undone`,
      );
      return 0;
    }
    if (verb === "clean-branches" && p.positional.length === 0) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const base = defaultBase(root);
      const r = await cleanMergedBranches(root, base, lo.run ?? realRun, {
        dryRun: p.dryRun,
      });
      o.out(
        `${p.dryRun ? "would delete" : "deleted"} ${r.deleted.length} merged task branch(es) on origin; kept ${r.kept}`,
      );
      for (const b of r.deleted) o.out(`  ${b}`);
      for (const m of r.problems) o.err(`clean-branches: ${m}`);
      return r.problems.length > 0 ? 1 : 0;
    }
    if (verb === "setup" && p.positional.length === 0) {
      const local = localLandSector({ sector: lo.sector, home: o.home });
      let code = 0;
      for (const d of docks(p.root, o)) {
        const file = join(d.path, SILO_DIR, "ops.toml");
        let what: string;
        let line: string;
        let pick: { machine?: string; note: string } | undefined;
        try {
          const had =
            existsSync(file) &&
            /^\s*(\[land\]|land\s*=)/m.test(readFileSync(file, "utf8"));
          const recorded = had
            ? parseCharter(readFileSync(file, "utf8")).land.machine
            : undefined;
          if (recorded === undefined && existsSync(file))
            pick = chooseLandMachine(d.path, file, p, o, local);
          what = addLandTable(file, d.name, p.dryRun, pick?.machine);
          if (what === "added")
            line = `${p.dryRun ? "would add" : "added"} ${landTableFor(d.name, pick?.machine)}${pick?.machine === undefined ? "" : ` (${pick.note})`}`;
          else if (what === "no charter")
            line = "no charter, so no land setting";
          else if (
            recorded !== undefined &&
            p.machine !== undefined &&
            p.machine !== recorded
          ) {
            replaceLandMachine(file, p.machine, p.dryRun);
            what = "added";
            line = `${p.dryRun ? "would change" : "changed"} the landing machine from ${recorded} to ${p.machine}`;
          } else if (recorded !== undefined) {
            line = `already has a land setting; ${recorded} lands for it`;
            if (recorded === local && p.machine === undefined) {
              const probe = (o.canPush ?? probePush)(d.path);
              if (!probe.ok) {
                line += `, but this machine cannot push: ${probe.reason}; run fleetctl land setup --machine <sector> after changing the charter's land machine`;
                code = 1;
              }
            }
          } else if (pick?.machine !== undefined) {
            addLandMachine(file, pick.machine, p.dryRun);
            what = "added";
            line = `already has a land setting; ${p.dryRun ? "would record" : "recorded"} machine = "${pick.machine}" (${pick.note})`;
          } else line = "already has a land setting";
          if (pick !== undefined && pick.machine === undefined) {
            line += `; no landing machine recorded: ${pick.note}`;
            code = 1;
          }
        } catch (e) {
          o.err(
            `${d.name}: not changed: ${e instanceof CharterError ? e.problems.join("; ") : (e as Error).message}`,
          );
          continue;
        }
        if (what === "added" && !p.dryRun) {
          // The fleet home's copy follows, so doctor --fix restores the charter with [land] in it.
          const mirror = join(
            spacedockMirrorDir(d.path, {
              home: o.home,
              fleetHome: o.fleetHome,
            }),
            "ops.toml",
          );
          if (existsSync(mirror)) writeFileSync(mirror, readFileSync(file));
        }
        o.out(`${d.name}: ${line}`);
      }
      return code;
    }
    o.err(LAND_USAGE);
    return 1;
  } catch (e) {
    o.err(`fleetctl land ${verb ?? ""}: ${(e as Error).message}`);
    return 1;
  }
}
