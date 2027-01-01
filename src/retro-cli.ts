// `fleetctl retro run|show|settle <item>` (task P29.SS3.SH1.T2) and `retro make|drop` (task P29.SS3.SH1.T6); the retro
// itself is src/retro.ts. `retro epic <planet>` (task P29.SS3.SH1.T3) is src/retro-epic.ts.
import { refuseAgent } from "./agent-guard.ts";
import type { Platform } from "./paths.ts";
import { pullFromHome } from "./plan-home.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import { ReportError, resolveSpacedock } from "./report.ts";
import {
  type AskRetro,
  decideProposal,
  RetroError,
  retroFile,
  runRetro,
  settleDefect,
  showRetro,
} from "./retro.ts";
import { runEpicRetro } from "./retro-epic.ts";
import { runRetroProject } from "./retro-project.ts";

export const RETRO_USAGE = [
  "Usage: fleetctl retro run|show <item> [--root <path>]",
  "       fleetctl retro epic <planet> [--root <path>]",
  "       fleetctl retro project <name>",
  "       fleetctl retro make|drop <item> <number> [--root <path>]   (the First Mate makes proposed work a Task, or turns it down)",
  "       fleetctl retro settle <item> <number> (--fix <commit> | --follow-up <task>) [--root <path>]",
].join("\n");

export interface RetroIo {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
  ask?: AskRetro;
  /** Who calls, as src/agent-guard.ts takes it. Tests pass stand-ins. */
  env?: Record<string, string | undefined>;
  callerRole?: () => Promise<string | undefined>;
}

export async function runRetroCommand(
  args: string[],
  io: RetroIo,
): Promise<number> {
  // Before the parse below: a project's retro reads its own words and flags.
  if (args[0] === "project") return runRetroProject(args.slice(1), io);
  const rest: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (["--root", "--fix", "--follow-up"].includes(a))
      flags.set(a, args[++i] ?? "");
    else rest.push(a);
  }
  const [verb, id, number] = rest;
  const fix = flags.get("--fix");
  const followUp = flags.get("--follow-up");
  const numbered = rest.length === 3 && /^[1-9]\d*$/.test(number ?? "");
  const settling =
    verb === "settle" &&
    numbered &&
    (fix === undefined) !== (followUp === undefined);
  const deciding =
    (verb === "make" || verb === "drop") &&
    numbered &&
    fix === undefined &&
    followUp === undefined;
  const reading =
    (verb === "run" || verb === "show" || verb === "epic") &&
    rest.length === 2 &&
    fix === undefined &&
    followUp === undefined;
  if (
    id === undefined ||
    !(settling || deciding || reading) ||
    [...flags.values()].includes("")
  ) {
    io.err(RETRO_USAGE);
    return 2;
  }
  const o = { platform: io.platform, home: io.home };
  try {
    if (deciding)
      await refuseAgent("makes a retro's proposal a Task or turns it down", io);
    const rootArg = flags.get("--root");
    const root =
      rootArg !== undefined
        ? findRepoRoot(rootArg, o)
        : resolveSpacedock(io.cwd ?? ".", io.platform, io.home).root;
    // Not the plan home: read the home's plan, not a copy that may lag it.
    await pullFromHome(root);
    if (verb === "run") {
      const { record } = await runRetro(root, id, { ...o, ask: io.ask });
      if (record.unread?.length)
        io.out(`could not read: ${record.unread.join(", ")}`);
      io.out(
        `retro of ${id} written to the plan; the readable copy is ${retroFile(id)}`,
      );
      return 0;
    }
    if (verb === "epic") {
      const { record, decision } = await runEpicRetro(root, id, o);
      io.out(
        `epic retro of ${id}: ${record.retros} agent retros read, ${record.mistakes.length} repeated mistakes; the readable copy is ${retroFile(id)}`,
      );
      for (const m of record.mistakes) io.out(`${m.count}x ${m.text}`);
      if (decision !== undefined)
        io.out(`the proposed rule changes wait on the owner: ${decision}`);
      else if (record.mistakes.some((m) => m.rule === "waiting"))
        io.out(
          "the proposed rule changes wait their turn: one retro choice is open at a time",
        );
      return 0;
    }
    if (verb === "make" || verb === "drop") {
      const n = Number(number);
      const { text, task, sent } = await decideProposal(root, id, n, verb, o);
      io.out(
        task === undefined
          ? `proposal ${n} of ${id} turned down: ${text}`
          : `proposal ${n} of ${id} is Task ${task} now: ${text}${sent ? ` (${sent})` : ""}`,
      );
      return 0;
    }
    if (verb === "settle") {
      const d = await settleDefect(
        root,
        id,
        Number(number),
        { fix, followUp },
        o,
      );
      io.out(
        `defect ${number} of ${id} settled by ${d.fix ? `commit ${d.fix}` : `Task ${d.followUp}`}: ${d.text}`,
      );
      return 0;
    }
    const text = showRetro(root, id, o);
    if (text === undefined) {
      io.err(
        `fleetctl retro: ${id} has no retro; run fleetctl retro run ${id}`,
      );
      return 1;
    }
    io.out(text.trimEnd());
    return 0;
  } catch (e) {
    if (
      e instanceof RetroError ||
      e instanceof ReportError ||
      e instanceof PlanError
    ) {
      io.err(`fleetctl retro: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
