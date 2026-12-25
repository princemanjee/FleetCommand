// Command line for `fleetctl ship launch|ls|show` (plan task 104).
import { homedir } from "node:os";
import { refuseAgent } from "./agent-guard.ts";
import { BerthError } from "./berth.ts";
import { BridgeLogError } from "./bridge-log.ts";
import { LedgerError } from "./ledger.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import { ReportError } from "./report.ts";
import { resumeShip, ShieldError } from "./shield.ts";
import { launchShip, listShips, ShipError, type ShipSummary } from "./ship.ts";
import { landShip, signOffShip } from "./ship-land.ts";
import { mergeTask } from "./ship-merge.ts";
import { ShipReportError, shipReport } from "./ship-report.ts";
import { WindowProofError } from "./window-proof.ts";
import { passGate } from "./window-proof-cli.ts";

const USAGE = `Usage: fleetctl ship launch <sprint-id> [--class <ship class>] [--budget <usd>] [--captain] [--repo <path>]
       fleetctl ship ls [--json] [--repo <path>]
       fleetctl ship show <sprint-id> [--json] [--repo <path>]
       fleetctl ship merge <task> [--skip-check "<the owner's words>"] [--owner-override "<the owner's words>"] [--repo <path>]
       fleetctl ship signoff <sprint-id> <the Fleet Admiral's words> [--repo <path>]
       fleetctl ship land <sprint-id> [--repo <path>]
       fleetctl ship report <state> <line> [--ship <sprint-id>] [--key <slug>]
       fleetctl ship resume <sprint-id> [--budget <usd>] [--daily <usd>] [--weekly <usd>] [--monthly <usd>] [--url <address>] [--force] [--repo <path>] [--json]`;

/** One readable line for a Ship: id, status, class, commanding officer, branch, active Commanders, hold. */
export function describeShip(s: ShipSummary): string {
  const co = s.commanding_officer;
  const officer =
    co.task !== undefined ? `${co.rank} (${co.task})` : String(co.rank);
  const parts = [
    `${s.sprint}  ${s.status ?? "not in the plan"}`,
    `class ${s.ship_class}`,
    `led by ${officer}`,
    `branch ${s.branch}${s.head !== undefined ? ` at ${s.head.slice(0, 7)}` : ""}`,
    s.active_commanders.length === 0
      ? "no Commanders at work"
      : `Commanders: ${s.active_commanders.join(", ")}`,
  ];
  if (s.held !== undefined)
    parts.push(`held since ${s.held.since}: ${s.held.cause}`);
  if (s.hold !== undefined) parts.push("held: budget shield reached");
  return parts.join("; ");
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** The folder the command runs in; default the process's own. */
  cwd?: string;
  /** The caller's terminal role for the window-proof gate; default asks herdr-core. Tests pass a stand-in. */
  callerRole?: () => Promise<string | undefined>;
  /** The caller's environment for the window-proof gate; default the process's own. */
  env?: Record<string, string | undefined>;
}

function parse(args: string[], values: string[], bools: string[]) {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (bools.includes(name)) flags.set(name, true);
    else if (values.includes(name)) {
      const v = args[++i];
      if (v === undefined || v.startsWith("--"))
        throw new ShipError(`--${name} needs a value`);
      flags.set(name, v);
    } else throw new ShipError(`unknown option ${a}`);
  }
  return { positional, repo: (flags.get("repo") as string) ?? ".", flags };
}

/** Run `fleetctl ship ...` and return the exit code. */
export async function runShipCommand(args: string[], io: Io): Promise<number> {
  const [sub, ...rest] = args;
  const home = io.home ?? homedir();
  try {
    if (sub === "launch") {
      const p = parse(rest, ["class", "budget", "repo"], ["captain"]);
      if (p.positional.length !== 1) throw new ShipError(USAGE);
      const budget = p.flags.get("budget");
      if (budget !== undefined && !/^\d+(\.\d+)?$/.test(budget as string))
        throw new ShipError("--budget must be a number of dollars");
      const r = await launchShip(p.repo, p.positional[0] as string, {
        home,
        shipClass: p.flags.get("class") as string | undefined,
        budgetUsd: budget === undefined ? undefined : Number(budget),
        captain: p.flags.has("captain"),
      });
      if (r.mirrorError !== undefined)
        io.err(
          `fleetctl ship: the bridge log mirror was not written: ${r.mirrorError}`,
        );
      io.out(
        `launched Ship ${r.log.sprint}: branch ${r.log.branch}, bridge log ${r.file}`,
      );
      return 0;
    }
    if (sub === "merge") {
      const p = parse(rest, ["repo", "skip-check", "owner-override"], []);
      if (p.positional.length !== 1) throw new ShipError(USAGE);
      await refuseAgent("merges a branch", io);
      const skip = p.flags.get("skip-check") as string | undefined;
      if (skip !== undefined && skip.trim() === "")
        throw new ShipError("--skip-check needs the owner's words");
      // The window-proof gate (task P10.SS1.SH1.T233): a FleetView change merges only with window
      // proof on its head, or the owner's --owner-override; --skip-check does not pass it.
      const gate = await passGate(
        findRepoRoot(p.repo, { home: io.home }),
        p.positional[0] as string,
        "merge",
        p.flags.get("owner-override") as string | undefined,
        {
          cwd: io.cwd ?? process.cwd(),
          home: io.home,
          env: io.env,
          callerRole: io.callerRole,
        },
        "pass",
      );
      if (!gate.ok) {
        for (const l of gate.lines) io.err(`fleetctl ship: ${l}`);
        return 1;
      }
      for (const l of gate.lines) io.out(l);
      const r = await mergeTask(p.repo, p.positional[0] as string, {
        home,
        skipCheck: skip,
      });
      for (const w of r.warnings) io.err(`fleetctl ship: ${w}`);
      if (r.older !== undefined) io.out(`note: ${r.older}`);
      if (r.outcome === "conflict") {
        io.err(
          `fleetctl ship: ${r.task} conflicts with ${r.branch} in: ${r.files.join(", ")}; ${r.branch} was not moved`,
        );
        return 1;
      }
      io.out(
        r.outcome === "up-to-date"
          ? `${r.task} is already part of ${r.branch}`
          : `merged ${r.task} into ${r.branch} (${r.head})`,
      );
      return 0;
    }
    if (sub === "signoff") {
      const p = parse(rest, ["repo"], []);
      if (p.positional.length < 2) throw new ShipError(USAGE);
      const r = await signOffShip(
        p.repo,
        p.positional[0] as string,
        p.positional.slice(1).join(" "),
        { home },
      );
      io.out(`recorded the sign-off for Ship ${p.positional[0]} at ${r.head}`);
      return 0;
    }
    if (sub === "land") {
      const p = parse(rest, ["repo"], []);
      if (p.positional.length !== 1) throw new ShipError(USAGE);
      await refuseAgent("lands a Ship", io);
      const r = await landShip(p.repo, p.positional[0] as string, { home });
      io.out(
        r.how === "already-landed"
          ? `${r.into} already holds ${r.branch}; nothing to land`
          : `landed ${r.branch} on ${r.into} (${r.how}): ${r.from} -> ${r.to}`,
      );
      return 0;
    }
    if (sub === "report") {
      const p = parse(rest, ["ship", "key"], []);
      if (p.positional.length !== 2) throw new ShipError(USAGE);
      const r = await shipReport(
        {
          state: p.positional[0] as string,
          line: p.positional[1] as string,
          ship: p.flags.get("ship") as string | undefined,
          key: p.flags.get("key") as string | undefined,
        },
        { home },
      );
      io.out(`reported for Ship ${r.ship} as its ${r.officer}: ${r.record.id}`);
      return 0;
    }
    if (sub === "resume") {
      const p = parse(
        rest,
        ["budget", "daily", "weekly", "monthly", "url", "repo"],
        ["force", "json"],
      );
      if (p.positional.length !== 1) throw new ShipError(USAGE);
      const parseUsd = (name: string): number | undefined => {
        const v = p.flags.get(name);
        if (v === undefined) return undefined;
        if (!/^\d+(\.\d+)?$/.test(v as string))
          throw new ShipError(`--${name} must be a number of dollars`);
        return Number(v);
      };
      const shield_usd = parseUsd("budget");
      const daily_usd = parseUsd("daily");
      const weekly_usd = parseUsd("weekly");
      const monthly_usd = parseUsd("monthly");
      const budget =
        shield_usd !== undefined ||
        daily_usd !== undefined ||
        weekly_usd !== undefined ||
        monthly_usd !== undefined
          ? { shield_usd, daily_usd, weekly_usd, monthly_usd }
          : undefined;
      const r = await resumeShip(
        {
          root: p.repo,
          ship: p.positional[0] as string,
          budget,
          force: p.flags.has("force"),
        },
        {
          home,
          url: p.flags.get("url") as string | undefined,
        },
      );
      if (p.flags.has("json")) {
        io.out(JSON.stringify(r));
      } else {
        for (const w of r.warnings) io.err(`fleetctl ship: ${w}`);
        if (!r.resumed)
          io.out(`Ship ${r.ship} is not held for budget; nothing to resume`);
        else
          io.out(
            `resumed Ship ${r.ship} (${r.reason}; messaged ${r.resumedAgents.length} held agent(s))`,
          );
      }
      return 0;
    }
    if (sub === "ls" || sub === "show") {
      const p = parse(rest, ["repo"], ["json"]);
      if (p.positional.length !== (sub === "ls" ? 0 : 1))
        throw new ShipError(USAGE);
      const { ships, problems } = listShips(p.repo, { home });
      for (const m of problems) io.err(`fleetctl ship: ${m}`);
      if (sub === "ls") {
        if (p.flags.has("json")) io.out(JSON.stringify(ships));
        else if (ships.length === 0) io.out("no Ships launched");
        else for (const s of ships) io.out(describeShip(s));
        return problems.length > 0 ? 1 : 0;
      }
      const one = ships.find((s) => s.sprint === p.positional[0]);
      if (one === undefined)
        throw new ShipError(`Ship ${p.positional[0]} is not launched`);
      io.out(p.flags.has("json") ? JSON.stringify(one) : describeShip(one));
      return 0;
    }
    throw new ShipError(USAGE);
  } catch (e) {
    if (
      e instanceof ShipError ||
      e instanceof ShieldError ||
      e instanceof ShipReportError ||
      e instanceof ReportError ||
      e instanceof PlanError ||
      e instanceof BerthError ||
      e instanceof BridgeLogError ||
      e instanceof LedgerError ||
      e instanceof WindowProofError
    ) {
      for (const l of e.message.split("\n")) io.err(`fleetctl ship: ${l}`);
      return 1;
    }
    throw e;
  }
}
