// Command line for the window-proof gate (task P10.SS1.SH1.T233):
//   fleetctl task proof <task> --pictures <folder> --pages <list> [--machine <name>] [--root <path>]
//   fleetctl task accept <task> <words> [--owner-override "<the owner's words>"] [--proof-override "<why>"]
//   fleetctl ship merge <task> [--owner-override "<the owner's words>"]
// The gate itself is src/window-proof.ts; this file reads the flags, tells whether the caller
// is the owner, and runs the gate before `task accept` (src/plan-command.ts) and `ship merge`.
import { hostname } from "node:os";
import { terminalRole } from "./agent-guard.ts";
import { NO_BRANCH } from "./branch-head.ts";
import { originUnreached } from "./origin-base.ts";
import { ownerSign } from "./owner-hand.ts";
import type { Platform } from "./paths.ts";
import {
  assertNotAgent,
  type PlanCommandOptions,
  runPlanCommand,
} from "./plan-command.ts";
import { pullFromHome } from "./plan-home.ts";
import { findRepoRoot, PlanError, readPlan } from "./plan-store.ts";
import { acceptProof } from "./proof-cli.ts";
import { ReportError, resolveSpacedock } from "./report.ts";
import { retroRefusal } from "./retro-record.ts";
import { carrierAfter, readyLines, readyText } from "./task-ready.ts";
import { recordOwnerWord, wholeTestGate } from "./whole-test-result.ts";
import {
  wholeTestGateAnywhere,
  windowGateAnywhere,
} from "./window-check-fetch.ts";
import { summary } from "./window-check-result.ts";
import {
  AGENT_TERMINAL_ROLES,
  type CallerContext,
  notOwner,
  parsePages,
  recordOverride,
  recordProof,
  recordRefusal,
  WindowProofError,
  windowGate,
} from "./window-proof.ts";

export const PROOF_USAGE =
  "Usage: fleetctl task proof <task> --pictures <folder> --pages <page,page...> [--machine <name>] [--root <path>]";

export interface GateIo {
  cwd?: string;
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  /** The caller's terminal role; default asks herdr-core. Tests pass a stand-in. */
  callerRole?: () => Promise<string | undefined>;
}

/** Who is calling: the environment, the terminal's role, the berth it runs in and the sign of the owner's hand. */
export async function callerContext(o: GateIo): Promise<CallerContext> {
  const env = o.env ?? process.env;
  let role: string | undefined;
  try {
    role = await (o.callerRole ?? (() => terminalRole(env)))();
  } catch {
    role = undefined;
  }
  let berth: string | undefined;
  try {
    berth = resolveSpacedock(
      o.cwd ?? ".",
      o.platform ?? (process.platform as Platform),
      o.home,
    ).berth;
  } catch {
    berth = undefined;
  }
  const unsigned = await ownerSign.read(env, AGENT_TERMINAL_ROLES);
  return { env, role, berth, unsigned };
}

/** Take `--name <value>` out of `args`; the value and the rest. */
function takeFlag(
  args: string[],
  name: string,
): { value: string | undefined; rest: string[] } {
  const rest: string[] = [];
  let value: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === `--${name}`) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--"))
        throw new WindowProofError(`--${name} needs a value`);
      value = v;
      i++;
    } else if (a.startsWith(`--${name}=`)) value = a.slice(name.length + 3);
    else rest.push(a);
  }
  return { value, rest };
}

/**
 * Run the gate for `task` before `command`. Returns null when the command may go on, else the
 * lines to print. `override` is the owner's words from `--owner-override`.
 */
export async function passGate(
  root: string,
  task: string,
  command: "accept" | "merge",
  override: string | undefined,
  o: GateIo,
  missingBranch: "pass" | "refuse",
): Promise<{ lines: string[]; ok: boolean }> {
  const popts = { platform: o.platform, home: o.home };
  if (override !== undefined) {
    if (override.trim() === "")
      throw new WindowProofError("--owner-override needs the owner's words");
    const why = notOwner(await callerContext(o));
    if (why !== null)
      throw new WindowProofError(
        `${why}; only the owner passes --owner-override, from the owner's own terminal. Nothing was ${command === "accept" ? "accepted" : "merged"}`,
      );
  }
  // The Task whose branch is looked at: its own, or its carrier's when its work is built in another Task's branch.
  let subject = task;
  let gate: ReturnType<typeof windowGate>;
  for (;;) {
    try {
      // The owner's word needs no result, so no other machine is asked for one.
      gate =
        override !== undefined
          ? windowGate(root, subject, popts)
          : await windowGateAnywhere(root, subject, { ...popts, env: o.env });
      break;
    } catch (e) {
      const carrier = carrierAfter(
        root,
        task,
        subject,
        popts,
        e,
        missingBranch,
      );
      if (carrier === undefined) return { ok: true, lines: [] };
      subject = carrier;
    }
  }
  if (gate.state === "not-gated") return { ok: true, lines: [] };
  if (gate.state === "passed")
    return {
      ok: true,
      lines:
        gate.via === "check"
          ? [
              `window check: ${(gate.runs ?? []).map(summary).join("; ")}`,
              ...(gate.gone === undefined ? [] : [`note: ${gate.gone}`]),
            ]
          : [
              `window check: passed on the owner's word on ${gate.head.slice(0, 7)}`,
            ],
    };
  if (override !== undefined) {
    await recordOverride(root, subject, override, command, popts);
    return {
      ok: true,
      lines: [
        `window check: passed on the owner's word on ${gate.head.slice(0, 7)} (recorded): "${override.trim()}"`,
      ],
    };
  }
  await recordRefusal(root, task, command, gate, popts);
  return {
    ok: false,
    lines: [
      `${command === "accept" ? "not accepted" : "not merged"}: ${gate.message}`,
    ],
  };
}

/** The whole-test gate before an accept (task P31.SS1.SH1.T28); false when it refused, and said why. */
async function passWholeTest(
  root: string,
  task: string,
  override: string | undefined,
  o: PlanCommandOptions,
): Promise<boolean> {
  const popts = { platform: o.platform, home: o.home };
  // The owner's word needs no result, so no other machine is asked for one.
  let g =
    override !== undefined
      ? wholeTestGate(root, task, popts)
      : await wholeTestGateAnywhere(root, task, { ...popts, env: o.env });
  // `passGate` has seen that the override is the owner's.
  if (g.refused !== undefined && override !== undefined) {
    await recordOwnerWord(root, task, override, popts);
    g = wholeTestGate(root, task, popts);
  }
  for (const l of g.lines) o.out(l);
  if (g.refused === undefined) return true;
  o.err(`fleetctl task: not accepted: ${g.refused}`);
  return false;
}

/**
 * `fleetctl task accept <task> <words> [--owner-override "<words>"] [--proof-override "<why>"]`: the gate, then the
 * Task's proof run again (task P29.SS2.SH1.T1), then the accept. The First Mate passes a proof that does not hold with
 * `--proof-override` and a reason; the owner's own override passes both.
 */
export async function runTaskAccept(
  args: string[],
  o: PlanCommandOptions & {
    fleet?: Parameters<typeof acceptProof>[2]["fleet"];
  },
): Promise<number> {
  let at: { root: string; task: string } | undefined;
  const code = await acceptOne(args, o, (found) => {
    at = found;
  });
  // Refused: everything the accept asks at once, not the first fault alone (task P32.SS1.SH2.T67).
  if (code !== 0 && at !== undefined)
    try {
      const all = readyLines(at.root, at.task, {
        platform: o.platform,
        home: o.home,
      });
      if (all.some((t) => t.lines.some((l) => !l.there)))
        for (const l of readyText(all)) o.err(`fleetctl task: ${l}`);
    } catch {
      // The refusal above stands without the list.
    }
  return code;
}

async function acceptOne(
  args: string[],
  o: Parameters<typeof runTaskAccept>[1],
  looking: (at: { root: string; task: string }) => void,
): Promise<number> {
  try {
    const { value: override, rest: some } = takeFlag(args, "owner-override");
    const { value: why, rest } = takeFlag(some, "proof-override");
    if (why !== undefined && why.trim() === "")
      throw new WindowProofError("--proof-override needs a reason");
    const { value: rootArg, rest: noRoot } = takeFlag(rest, "root");
    // The id and the words alone: a flag's value is neither.
    const said = takeFlag(
      takeFlag(noRoot, "despite-clash").rest,
      "retro-override",
    ).rest.filter((a) => !a.startsWith("--"));
    const task = said[0];
    let commit: string | undefined;
    let kind: string | undefined;
    if (task !== undefined) {
      const root = findRepoRoot(rootArg ?? o.cwd ?? ".", {
        platform: o.platform,
        home: o.home,
      });
      looking({ root, task });
      const g = await passGate(root, task, "accept", override, o, "pass");
      if (!g.ok) {
        for (const l of g.lines) o.err(`fleetctl task: ${l}`);
        return 1;
      }
      for (const l of g.lines) o.out(l);
      // Only for an accept that would go on: a refused caller runs nothing.
      if (said.length >= 2) {
        await assertNotAgent(
          "accept",
          o.cwd ?? ".",
          o.platform ?? (process.platform as Platform),
          o,
        );
        // The plan home's plan: another machine's retro and proof are on the Task there.
        await (
          o.homePull ?? ((r) => pullFromHome(r, { env: o.env ?? process.env }))
        )(root);
        if (!(await passWholeTest(root, task, override, o))) return 1;
        // The retro's rule first (task P29.SS3.SH1.T2): nothing is run for a refused accept.
        if (!args.some((a) => /^--(retro|owner)-override\b/.test(a))) {
          const unready = retroRefusal(
            readPlan(root, { platform: o.platform, home: o.home }),
            task,
          );
          if (unready !== undefined) {
            o.err(`fleetctl task: not accepted: ${unready.join("\n")}`);
            o.err('fleetctl task: or pass it with --retro-override "<why>"');
            return 1;
          }
        }
        const p = await acceptProof(root, task, {
          ...o,
          run: true,
          override: why ?? override,
          owner: notOwner(await callerContext(o)) === null,
        });
        const unreached = originUnreached(root);
        if (unreached !== undefined)
          o.err(`fleetctl task: warning: ${unreached}`);
        for (const l of p.lines) o.err(`fleetctl task: ${l}`);
        if (!p.ok) {
          o.err(`fleetctl task: not accepted: ${task} is as it was`);
          return 1;
        }
        // The gate above looked at what was here before the branch came from origin (task P29.SS2.SH1.T2).
        if (p.elsewhere === true) {
          const now = await passGate(root, task, "accept", override, o, "pass");
          if (!now.ok) {
            for (const l of now.lines) o.err(`fleetctl task: ${l}`);
            return 1;
          }
          if (!(await passWholeTest(root, task, override, o))) return 1;
        }
        commit = p.commit;
        kind = p.kind;
      }
    }
    return await runPlanCommand("task", ["accept", ...rest], {
      ...o,
      // Always written: an accept that names none is from an older fleetctl, and lands by the older rule.
      acceptedCommit: commit ?? NO_BRANCH,
      acceptedKind: kind,
    });
  } catch (e) {
    if (e instanceof WindowProofError || e instanceof PlanError) {
      for (const l of e.message.split("\n")) o.err(`fleetctl task: ${l}`);
      return 1;
    }
    throw e;
  }
}

export const READY_USAGE = "Usage: fleetctl task ready <task> [--root <path>]";

/** `fleetctl task ready <task>`: what an accept asks, each there or missing. Reads only; exit 1 while one is missing. */
export function runTaskReady(args: string[], o: PlanCommandOptions): number {
  try {
    const { value: rootArg, rest } = takeFlag(args, "root");
    const [task, ...more] = rest;
    if (task === undefined || task.startsWith("--") || more.length > 0)
      throw new WindowProofError(READY_USAGE);
    const popts = { platform: o.platform, home: o.home };
    // From an agent's isolated copy, the plan and the ledger are the main copy's.
    const root =
      rootArg !== undefined
        ? findRepoRoot(rootArg, popts)
        : resolveSpacedock(
            o.cwd ?? ".",
            o.platform ?? (process.platform as Platform),
            o.home,
          ).root;
    const all = readyLines(root, task, popts);
    for (const l of readyText(all)) o.out(l);
    return all.some((t) => t.lines.some((l) => !l.there)) ? 1 : 0;
  } catch (e) {
    if (
      e instanceof WindowProofError ||
      e instanceof PlanError ||
      e instanceof ReportError
    ) {
      for (const l of e.message.split("\n")) o.err(`fleetctl task: ${l}`);
      return 1;
    }
    throw e;
  }
}

/** `fleetctl task proof <task> --pictures <folder> --pages <list> [--machine <name>] [--root <path>]`. */
export async function runTaskProof(
  args: string[],
  o: PlanCommandOptions,
): Promise<number> {
  try {
    let rest = args;
    const pick = (name: string): string | undefined => {
      const r = takeFlag(rest, name);
      rest = r.rest;
      return r.value;
    };
    const pictures = pick("pictures");
    const pages = pick("pages");
    const machine = pick("machine");
    const rootArg = pick("root");
    const unknown = rest.find((a) => a.startsWith("--"));
    if (unknown !== undefined)
      throw new WindowProofError(`unknown option ${unknown}\n${PROOF_USAGE}`);
    if (rest.length !== 1 || pictures === undefined || pages === undefined)
      throw new WindowProofError(PROOF_USAGE);
    const task = rest[0] as string;
    const platform = o.platform ?? (process.platform as Platform);
    const root =
      rootArg !== undefined
        ? findRepoRoot(rootArg, { platform, home: o.home })
        : resolveSpacedock(o.cwd ?? ".", platform, o.home).root;
    const proof = await recordProof(
      root,
      task,
      {
        folder: pictures,
        pages: parsePages(pages),
        machine: machine ?? hostname(),
      },
      { platform, home: o.home },
    );
    o.out(
      `recorded pictures by hand for ${task}: ${proof.pages.join(", ")} seen on ${proof.machine} on commit ${proof.commit.slice(0, 7)} (${proof.pictures.length} picture${proof.pictures.length === 1 ? "" : "s"}); they do not pass the landing gate, which reads the whole-app check's own result (bun src/cli.ts window check)`,
    );
    return 0;
  } catch (e) {
    if (e instanceof WindowProofError || e instanceof PlanError) {
      for (const l of e.message.split("\n")) o.err(`fleetctl task: ${l}`);
      return 1;
    }
    if (e instanceof ReportError) {
      o.err(`fleetctl task: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
