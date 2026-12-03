// `fleetctl land ...` (task P2.SS1.SH1.T57, decision D29): the landing queue from the command line.
//   land status [--root DIR] [--json]   every Task accepted and not landed, with how long it waited
//   land run [--root DIR]               run the queue now (catch-up workers that reported done land)
//   land retry <task> [--root DIR]      put a stuck Task back on the queue and run it
//   land setup [--dry-run]              write `land = { auto = true }` into every registered
//                                       spacedock's charter that has no land setting yet
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CharterError, parseCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  listSpacedocks,
  spacedockMirrorDir,
  type FleetHomeOptions,
} from "./fleet-home.ts";
import {
  enqueueLanding,
  type LandOptions,
  landStatus,
  overdueLandings,
  runLandQueue,
  type Waiting,
  waitingLine,
} from "./land.ts";
import { findRepoRoot } from "./plan-store.ts";

export const LAND_USAGE = `Usage: fleetctl land status [--root DIR] [--json]
       fleetctl land run [--root DIR]
       fleetctl land retry <task> [--root DIR]
       fleetctl land setup [--dry-run]`;

export interface LandCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
  /** The landing steps; tests pass stand-ins. */
  land?: LandOptions;
}

interface Parsed {
  positional: string[];
  root?: string;
  json: boolean;
  dryRun: boolean;
}

function parse(args: string[]): Parsed | string {
  const out: Parsed = { positional: [], json: false, dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") out.json = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--root" || a === "--repo") {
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
export function landTableFor(name: string): string {
  // MemPalace's origin is the public upstream: never pushed to.
  if (/^mempalace$/i.test(name)) return "land = { auto = true, push = false }";
  // FleetCommand: every paired Sector runs the new build after each landing.
  if (/^fleetcommand$/i.test(name))
    return 'land = { auto = true, after = ["sectors: git pull --ff-only && bun run upgrade"] }';
  return "land = { auto = true }";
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
): "added" | "present" | "no charter" {
  if (!existsSync(file)) return "no charter";
  const text = readFileSync(file, "utf8");
  if (/^\s*(\[land\]|land\s*=)/m.test(text)) return "present";
  const lines = text.split(/(?<=\n)/);
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const at = firstTable < 0 ? lines.length : firstTable;
  const before = lines.slice(0, at).join("");
  const line = `${landTableFor(name)}\n`;
  const next = `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${line}${lines.slice(at).join("")}`;
  parseCharter(next); // throws CharterError when the result would not load
  if (!dryRun) writeFileSync(file, next);
  return "added";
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
      const all: { spacedock: string; path: string; waiting: Waiting[] }[] = [];
      for (const d of docks(p.root, o)) {
        let waiting: Waiting[];
        try {
          waiting = landStatus(d.path, lo);
        } catch {
          continue; // a folder that is no longer a repository has nothing waiting
        }
        if (waiting.length > 0)
          all.push({ spacedock: d.name, path: d.path, waiting });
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
        o.out(`${d.spacedock}:`);
        for (const w of d.waiting) o.out(`  ${waitingLine(w)}`);
      }
      return 0;
    }
    if (verb === "run" && p.positional.length === 0) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const r = await runLandQueue(root, lo);
      if (r.busy) o.out("another landing is running here; it lands the queue");
      else if (r.landed.length + r.stuck.length + r.catchingUp.length === 0)
        o.out("nothing to land");
      for (const t of r.landed) o.out(`landed ${t}`);
      for (const s of r.stuck)
        o.err(`${s.task} stopped at ${s.step}: ${s.reason}`);
      return r.stuck.length > 0 ? 1 : 0;
    }
    if (verb === "retry" && p.positional.length === 1) {
      const root = findRepoRoot(p.root ?? ".", { home: o.home });
      const task = p.positional[0] as string;
      await enqueueLanding(root, task, lo);
      const r = await runLandQueue(root, lo);
      if (r.busy)
        o.out(
          `queued ${task}; another landing is running here and lands it next`,
        );
      for (const t of r.landed) o.out(`landed ${t}`);
      for (const c of r.catchingUp)
        o.out(`${c.task} waits for its catch-up worker: ${c.reason}`);
      for (const s of r.stuck)
        o.err(`${s.task} stopped at ${s.step}: ${s.reason}`);
      return r.stuck.length > 0 ? 1 : 0;
    }
    if (verb === "setup" && p.positional.length === 0) {
      for (const d of docks(p.root, o)) {
        const file = join(d.path, SILO_DIR, "ops.toml");
        let what: string;
        try {
          what = addLandTable(file, d.name, p.dryRun);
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
        o.out(
          `${d.name}: ${what === "added" ? `${p.dryRun ? "would add" : "added"} ${landTableFor(d.name)}` : what === "present" ? "already has a land setting" : "no charter, so no land setting"}`,
        );
      }
      return 0;
    }
    o.err(LAND_USAGE);
    return 1;
  } catch (e) {
    o.err(`fleetctl land ${verb ?? ""}: ${(e as Error).message}`);
    return 1;
  }
}
