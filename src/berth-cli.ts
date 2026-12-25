// Command line for `fleetctl berth get|return|ls|relocate|diff|merge`.
import { homedir } from "node:os";
import { refuseAgent } from "./agent-guard.ts";
import {
  type Berth,
  BerthError,
  getBerth,
  listBerths,
  relocateBerths,
  returnBerth,
} from "./berth.ts";
import { berthCommits, berthDiff, reviewText } from "./berth-diff.ts";
import { shipOf } from "./dispatch.ts";
import { LedgerError } from "./ledger.ts";
import { findItem, findRepoRoot, PlanError, readPlan } from "./plan-store.ts";
import { ShipError } from "./ship.ts";
import { mergeBerth, TASK_BRANCH_PREFIX } from "./ship-merge.ts";
import { WindowProofError } from "./window-proof.ts";
import { passGate } from "./window-proof-cli.ts";

const USAGE = `Usage: fleetctl berth get <task> [--ship <id>] [--repo <path>] [--json]
       fleetctl berth return <task> [--force] [--discard] [--repo <path>] [--json]
       fleetctl berth ls [--repo <path>] [--json]
       fleetctl berth diff <task> [--scope all|uncommitted] [--file <path>] [--repo <path>] [--json]
       fleetctl berth relocate [--repo <path>] [--json]
       fleetctl berth merge <task> [--skip-check "<the owner's words>"] [--owner-override "<the owner's words>"] [--repo <path>] [--json]`;

interface Parsed {
  positional: string[];
  repo: string;
  ship?: string;
  scope?: string;
  file?: string;
  skipCheck?: string;
  ownerOverride?: string;
  json: boolean;
  force: boolean;
  discard: boolean;
}

function parse(args: string[], allowed: string[]): Parsed {
  const p: Parsed = {
    positional: [],
    repo: ".",
    json: false,
    force: false,
    discard: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) p.positional.push(a);
    else if (!allowed.includes(a)) throw new BerthError(`unknown option ${a}`);
    else if (a === "--json") p.json = true;
    else if (a === "--force") p.force = true;
    else if (a === "--discard") p.discard = true;
    else {
      const v = args[++i];
      if (v === undefined || v.startsWith("--"))
        throw new BerthError(`${a} needs a value`);
      if (a === "--repo") p.repo = v;
      else if (a === "--scope") p.scope = v;
      else if (a === "--file") p.file = v;
      else if (a === "--skip-check") p.skipCheck = v;
      else if (a === "--owner-override") p.ownerOverride = v;
      else p.ship = v;
    }
  }
  return p;
}

/** The Ship a Task belongs to in the stored plan, when there is a plan and the Task is in it. */
function shipFromPlan(repo: string, task: string): string | undefined {
  try {
    const plan = readPlan(findRepoRoot(repo));
    if (plan === undefined) return undefined;
    return shipOf(plan, findItem(plan, task)) ?? undefined;
  } catch {
    return undefined;
  }
}

function line(b: Berth): string {
  return `${b.task}\t${b.state}\t${b.branch ?? "(detached)"}\t${b.path}`;
}

async function runBerthMerge(
  rest: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const json = rest.includes("--json");
  try {
    const p = parse(rest, [
      "--repo",
      "--json",
      "--skip-check",
      "--owner-override",
    ]);
    if (p.positional.length !== 1) throw new BerthError(USAGE);
    if (p.skipCheck !== undefined && p.skipCheck.trim() === "")
      throw new BerthError("--skip-check needs the owner's words");
    await refuseAgent("merges a branch");
    // The window-proof gate (task P10.SS1.SH1.T235): berth merge is a landing path too.
    const gate = await passGate(
      findRepoRoot(p.repo, { home: homedir() }),
      p.positional[0] as string,
      "merge",
      p.ownerOverride,
      { cwd: process.cwd(), home: homedir() },
      "pass",
    );
    if (!gate.ok) {
      if (p.json)
        err(
          JSON.stringify({
            error: { kind: "window-proof", message: gate.lines.join(" ") },
          }),
        );
      else for (const l of gate.lines) err(`fleetctl berth: ${l}`);
      return 1;
    }
    if (!p.json) for (const l of gate.lines) out(l);
    const r = await mergeBerth(p.repo, p.positional[0] as string, {
      home: homedir(),
      skipCheck: p.skipCheck,
    });
    if (!p.json) for (const w of r.warnings) err(`fleetctl berth: ${w}`);
    if (!p.json && r.older !== undefined) out(`note: ${r.older}`);
    if (r.outcome === "conflict") {
      const message = `${r.task} conflicts with ${r.branch} in: ${r.files.join(", ")}; ${r.branch} was not moved`;
      if (p.json)
        err(
          JSON.stringify({
            error: { kind: "conflict", message, files: r.files },
          }),
        );
      else err(`fleetctl berth: ${message}`);
      return 1;
    }
    if (p.json) out(JSON.stringify(r));
    else
      out(
        r.outcome === "up-to-date"
          ? `${TASK_BRANCH_PREFIX}${r.task} is already part of ${r.branch}`
          : `merged ${TASK_BRANCH_PREFIX}${r.task} into ${r.branch} (${r.head})`,
      );
    return 0;
  } catch (e) {
    if (
      e instanceof ShipError ||
      e instanceof BerthError ||
      e instanceof PlanError ||
      e instanceof LedgerError ||
      e instanceof WindowProofError
    ) {
      if (json)
        err(JSON.stringify({ error: { kind: "error", message: e.message } }));
      else for (const l of e.message.split("\n")) err(`fleetctl berth: ${l}`);
      return 1;
    }
    throw e;
  }
}

/** Run `fleetctl berth ...` and return the exit code. */
export function berthMain(
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): number | Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "merge") return runBerthMerge(rest, out, err);
  try {
    if (sub === "get") {
      const p = parse(rest, ["--ship", "--repo", "--json"]);
      if (p.positional.length !== 1) throw new BerthError(USAGE);
      const task = p.positional[0] as string;
      const r = getBerth(p.repo, task, {
        ship: p.ship ?? shipFromPlan(p.repo, task),
      });
      if (r.note !== undefined) err(`fleetctl berth: ${r.note}`);
      if (p.json) out(JSON.stringify(r));
      else
        out(
          `${r.action} berth ${r.berth.task}: ${r.berth.path} (${r.berth.branch})`,
        );
      return 0;
    }
    if (sub === "return") {
      const p = parse(rest, ["--force", "--discard", "--repo", "--json"]);
      if (p.positional.length !== 1) throw new BerthError(USAGE);
      const r = returnBerth(p.repo, p.positional[0] as string, {
        force: p.force,
        discard: p.discard,
      });
      if (p.json) out(JSON.stringify(r));
      else out(`${r.action} berth ${r.berth.task}: ${r.berth.path}`);
      return 0;
    }
    if (sub === "relocate") {
      const p = parse(rest, ["--repo", "--json"]);
      if (p.positional.length !== 0) throw new BerthError(USAGE);
      const r = relocateBerths(p.repo);
      if (p.json) out(JSON.stringify(r));
      else {
        for (const b of r.moved)
          out(`moved berth ${b.task}: ${b.path} -> ${b.target}`);
        for (const x of r.failed)
          err(
            `fleetctl berth: could not move berth ${x.berth.task} (${x.berth.path}): ${x.reason}; close its terminal and run again`,
          );
        if (r.moved.length === 0 && r.failed.length === 0)
          out("every berth is inside its repository");
      }
      return r.failed.length === 0 ? 0 : 1;
    }
    if (sub === "ls") {
      const p = parse(rest, ["--repo", "--json"]);
      if (p.positional.length !== 0) throw new BerthError(USAGE);
      const berths = listBerths(p.repo);
      if (p.json) out(JSON.stringify(berths));
      else for (const b of berths) out(line(b));
      return 0;
    }
    if (sub === "diff") {
      const p = parse(rest, ["--scope", "--file", "--repo", "--json"]);
      if (p.positional.length !== 1) throw new BerthError(USAGE);
      if (
        p.scope !== undefined &&
        p.scope !== "all" &&
        p.scope !== "uncommitted"
      )
        throw new BerthError(
          `--scope takes all or uncommitted, got ${p.scope}`,
        );
      const d = berthDiff(p.repo, p.positional[0] as string, {
        scope: p.scope as "all" | "uncommitted" | undefined,
        file: p.file,
      });
      if (p.json) out(JSON.stringify(d));
      else {
        const root = findRepoRoot(p.repo);
        for (const l of reviewText(d, berthCommits(root, d))) out(l);
      }
      return 0;
    }
    throw new BerthError(USAGE);
  } catch (e) {
    if (e instanceof BerthError || e instanceof PlanError) {
      for (const l of e.message.split("\n")) err(`fleetctl berth: ${l}`);
      return 1;
    }
    throw e;
  }
}
