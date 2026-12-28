// Fighters and their Lieutenants (plan task 107, decision D15). A Commander starts a Fighter at
// one Target of its Task: a child herdr-core terminal of the Commander's own terminal, working in
// the Commander's berth, flown by an agent of the rank Lieutenant. The Target's files are reserved
// for it (src/reservations.ts) and git stays with the Commander: the Lieutenant's brief forbids git
// and further sub-agents. The Lieutenant reports with `hc send` to its parent; the Commander's
// acceptance marks the Target done, releases the files and removes the Fighter's terminal. It
// composes the berth, the Ship Class launch, the plan store and the ledger; it adds no second copy
// of any of them. Standard library only.
//
// Labels on a Fighter's terminal (what `hc get <terminal> --json` shows):
//   fleet.target, fleet.task (the Commander's Task), fleet.ship (when it has one), fleet.spacedock,
//   fleet.role=fighter, fleet.rank=lieutenant, fleet.class.
// The terminal's `parent` is the Commander's terminal.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  agentState,
  closeAgent,
  harnessLimits,
  launchAgent,
  probeProgram,
  type ShipClass,
} from "./adapters.ts";
import type { AgentTemplate } from "./agent-templates.ts";
import { listBerths } from "./berth.ts";
import type { ChainRank } from "./chain.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  LABEL_ROLE,
  LABEL_SHIP,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  shipOf,
} from "./dispatch.ts";
import { builtBlockLines } from "./dispatch-template.ts";
import { repoName } from "./fleet-home.ts";
import {
  globalInstructionsOff,
  type LimitsLaunch,
  mergeOpencodeConfig,
} from "./harness-limits.ts";
import type { HcClient } from "./herdr/client.ts";
import type { RoutingResolver } from "./launch-route.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  findItem,
  moveItem,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";
import {
  DEFAULT_LEASE_SECONDS,
  normalizeGlob,
  type Reservation,
  ReservationError,
  release,
  reserve,
} from "./reservations.ts";
import {
  type FullPackSource,
  launchFullPack,
  launchRuleCard,
  type RuleCardSource,
} from "./rule-cards.ts";

export const FIGHTER_LAUNCH_EVENT = "fighter.launch";
export const FIGHTER_ACCEPT_EVENT = "fighter.accept";
export const FIGHTER_FAILED_EVENT = "fighter.launch_failed";

export const LABEL_TARGET = "fleet.target";
export const LABEL_RANK = "fleet.rank";
/** The agent template a Fighter was built from. */
export const LABEL_TEMPLATE = "fleet.template";
export const RANK_LIEUTENANT = "lieutenant";
export const ROLE_FIGHTER = "fighter";

export class FighterError extends Error {
  /**
   * `usage`, `plan`, `no_commander`, `no_berth`, `no_files`, `reserved`, `already_launched`,
   * `launch`, `ledger`, `no_fighter` or `not_finished`.
   */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface FighterDeps {
  /** Routes the Lieutenant through StarFleet Command (plan task 85). */
  routing?: RoutingResolver;
  platform?: Platform;
  home?: string;
  /** The fleet home whose rule cards a launch takes; default: this machine's (`getFleetHome`). */
  fleetHome?: string;
  ledger?: LedgerOptions;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Reads the harness's help to learn which flags its version takes; default: probeProgram. */
  probe?: (argv: string[]) => string | null;
  /** Finds the rule card a launch gets (src/rule-cards.ts); default: this machine's fleet home. */
  ruleCard?: RuleCardSource;
  /** Finds the whole rule pack for a templated launch with no card; default: this machine's fleet home. */
  fullPack?: FullPackSource;
}

/**
 * A Fighter is flown from a Lieutenant template only: any other rank is refused, naming the rank
 * and what to run (task P23.SS1.SH1.T6).
 */
export function assertFighterTemplate(
  t: Pick<AgentTemplate, "slug" | "rank">,
): void {
  if (t.rank === "lieutenant") return;
  throw new FighterError(
    "wrong_rank",
    `${t.slug} is a ${t.rank} template, not a Lieutenant template; fleetctl fighter launch starts Fighters from Lieutenant templates only; run fleetctl agent template list and pick one of rank lieutenant${t.rank === "commander" ? `, or start it as a Commander with fleetctl dispatch <task> --agent ${t.slug}` : ""}`,
  );
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A terminal name for a Fighter: `ftr-<target>` lower-cased, in the core's alphabet, at most 32. */
export function fighterNameOf(target: string): string {
  return `ftr-${target}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 32);
}

/** The paths a Target names in its description on a line `Files: a, b/**`, or []. */
export function filesOfTarget(item: PlanItem): string[] {
  const m = /^[ \t]*files:[ \t]*(.+)$/im.exec(item.desc);
  if (m === null) return [];
  return (m[1] as string)
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** The labels a Fighter's terminal carries. */
export function fighterLabels(a: {
  target: string;
  task: string;
  ship: string | null;
  spacedock: string;
  template?: string;
}): Record<string, string> {
  return {
    ...(a.template === undefined ? {} : { [LABEL_TEMPLATE]: a.template }),
    [LABEL_TARGET]: a.target,
    [LABEL_TASK]: a.task,
    ...(a.ship === null ? {} : { [LABEL_SHIP]: a.ship }),
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: ROLE_FIGHTER,
    [LABEL_RANK]: RANK_LIEUTENANT,
  };
}

/** Commands a Lieutenant must never run, as the brief words them. */
const FORBIDDEN_GIT =
  "git add, commit, push, pull, fetch, checkout, switch, branch, merge, rebase, reset, stash, tag or worktree";

/**
 * The Lieutenant's brief. Pure: the same input gives the same text on every system. It names the
 * Target and its files, forbids git and further sub-agents, and says how to report back.
 */
export function renderLieutenantBrief(a: {
  plan: Plan;
  item: PlanItem;
  task: PlanItem;
  files: string[];
  parent: string;
  /** The "How you are built" lines for a Fighter started from a template. */
  built?: string[];
  /** The Fighter's rule card as brief lines (src/rule-cards.ts). Absent: the brief says nothing about cards. */
  card?: string[];
}): string {
  const lines = [
    `Lieutenant's brief: ${a.item.id}`,
    "",
    "Target",
    `  id: ${a.item.id}`,
    `  title: ${a.item.title}`,
    `  of task: ${a.task.id} ${a.task.title}`,
  ];
  if (a.item.desc !== "") lines.push(`  ${a.item.desc.replace(/\r?\n/g, " ")}`);
  lines.push(
    "",
    "Files reserved for you",
    ...a.files.map((f) => `  ${f}`),
    "  Edit only these files. Another Fighter may hold the files around them.",
    ...(a.built === undefined || a.built.length === 0 ? [] : ["", ...a.built]),
    // The owner's standing rules for a Fighter, in place of the whole rule pack (task P29.SS5.SH1.T1).
    ...(a.card === undefined || a.card.length === 0 ? [] : ["", ...a.card]),
    "",
    "Rules",
    "  You are a Lieutenant, flown by the Commander who started you, in the Commander's berth.",
    `  Do not run git: no ${FORBIDDEN_GIT}. The Commander alone stages and commits.`,
    "  Do not start further sub-agents or other terminals (no fleetctl fighter or agent, no hc run).",
    "  Do not edit files outside your reservation. If the work needs one, say so in your report.",
    "",
    "Reporting",
    "  When the Target is done, or you are stuck, send one line to your parent and stop:",
    `  hc send ${a.parent} "<Target ${a.item.id}: what you did, or what blocks you>"`,
    "  Then wait. The Commander accepts the work and ends you.",
  );
  return `${lines.join("\n")}\n`;
}

export interface FighterLaunchInput {
  /** The Target's id (a plan item of level `item`). */
  target: string;
  /** Folder inside the spacedock's repository (its berths count). */
  repo: string;
  /** The Commander's terminal address; the Fighter becomes its child. */
  parent: string;
  /** The Lieutenant's harness. */
  shipClass: ShipClass;
  model?: string;
  /** Paths or globs to reserve; default: the Target's `Files:` line. */
  files?: string[];
  /** The reservation's lease in seconds. Default one hour. */
  leaseSeconds?: number;
  /** Reserve shared instead of exclusive. */
  shared?: boolean;
  readyTimeoutMs?: number;
  /**
   * The Lieutenant template this Fighter is built from (task P23.SS1.SH1.T6). Its effort, tool
   * allow list and MCP servers go on the launch the way dispatch gives them; its rank must be
   * lieutenant. Its class and model are `shipClass` and `model`, chosen by the caller.
   */
  template?: AgentTemplate;
  /** The template's skills not on this machine: the brief says it starts without them. */
  missingSkills?: string[];
}

export interface FighterLaunched {
  target: string;
  task: string;
  ship: string | null;
  spacedock: string;
  address: string;
  name: string;
  parent: string;
  rank: string;
  class: string;
  berth: string;
  labels: Record<string, string>;
  reservations: Reservation[];
  event: string;
  warnings: string[];
  /** The template the Fighter was built from, when one was named. */
  template?: string;
  /** What the template's effort, tools and MCP got on this launch. */
  limits?: { applied: string[]; notSupported: string[] };
}

function popts(deps: FighterDeps): { platform: Platform; home?: string } {
  return {
    platform: deps.platform ?? (process.platform as Platform),
    home: deps.home,
  };
}

/** The spacedock's main working tree for a folder in it or in one of its berths. */
function rootOf(repo: string, deps: FighterDeps): string {
  const p = popts(deps);
  try {
    const { root } = resolveSpacedock(repo, p.platform, p.home);
    if (!existsSync(joinPath(p, root, SILO_DIR)))
      throw new FighterError(
        "plan",
        `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    return root;
  } catch (e) {
    if (e instanceof FighterError) throw e;
    throw new FighterError("plan", problem(e));
  }
}

/**
 * Start a Fighter at a Target. Nothing changes until the Target, the Commander and its berth have
 * been checked; then the files are reserved (a reserved file refuses the launch), the Lieutenant is
 * started as a child of the Commander's terminal in its berth, the Target is marked doing, and
 * `fighter.launch` goes to the ledger. A failure after the reservation is undone.
 */
export async function launchFighter(
  client: Pick<HcClient, "call">,
  input: FighterLaunchInput,
  deps: FighterDeps = {},
): Promise<FighterLaunched> {
  const p = popts(deps);
  const warnings: string[] = [];
  if (input.template !== undefined) assertFighterTemplate(input.template);
  const root = rootOf(input.repo, deps);

  // --- Read: nothing is changed until this has all succeeded.
  let plan: Plan;
  let item: PlanItem;
  let task: PlanItem;
  let charter: Charter;
  try {
    plan = requirePlan(root, p);
    item = findItem(plan, input.target);
    ({ charter } = loadCharter(root, p));
    if (item.level !== "item")
      throw new FighterError(
        "usage",
        `${item.id} is a ${item.level}, not a Target (level item)`,
      );
    if (item.status === "done")
      throw new FighterError("usage", `${item.id} is already done`);
    task = findItem(plan, item.parent as string);
  } catch (e) {
    if (e instanceof FighterError) throw e;
    if (e instanceof CharterError)
      throw new FighterError("plan", e.problems.join("; "));
    if (e instanceof PlanError) throw new FighterError("plan", e.message);
    throw e;
  }
  if (task.level !== "task")
    throw new FighterError("plan", `${item.id} does not belong to a task`);
  const ship = shipOf(plan, task) ?? shipOf(plan, item);

  const commander = await client
    .call("terminal.get", { terminal: input.parent })
    .catch((e) => {
      throw new FighterError(
        "no_commander",
        `cannot find the Commander's terminal ${input.parent}: ${problem(e)}`,
      );
    });
  if (commander.state === "finished")
    throw new FighterError(
      "no_commander",
      `the Commander's terminal ${input.parent} has finished`,
    );
  if (commander.labels?.[LABEL_TASK] !== task.id)
    throw new FighterError(
      "no_commander",
      `${input.parent} is not the Commander of ${task.id} (its ${LABEL_TASK} label is ${commander.labels?.[LABEL_TASK] ?? "absent"}); a Target is flown from its own Task's Commander`,
    );
  const berth = listBerths(root, p).find((b) => b.task === task.id);
  if (berth === undefined || berth.state === "missing")
    throw new FighterError(
      "no_berth",
      `${task.id} has no berth; the Commander works in one (fleetctl berth get ${task.id})`,
    );

  const live = await client.call("terminal.list", {
    labels: { [LABEL_TARGET]: item.id },
  });
  if (live.terminals.length > 0)
    throw new FighterError(
      "already_launched",
      `${item.id} already has a live Fighter (${live.terminals.map((t) => t.address).join(", ")}); accept or close it first`,
    );

  const files = input.files ?? filesOfTarget(item);
  if (files.length === 0)
    throw new FighterError(
      "no_files",
      `${item.id} names no files: give --files or put a "Files: a, b" line in the Target's description`,
    );
  let patterns: string[];
  try {
    patterns = files.map(normalizeGlob);
  } catch (e) {
    throw new FighterError("usage", problem(e));
  }

  // --- Act: reserve first, so a reserved file refuses the launch before anything starts.
  const done = new Set(
    plan.items.filter((i) => i.status === "done").map((i) => i.id),
  );
  let reservations: Reservation[];
  try {
    reservations = await reserve(
      root,
      {
        owner: `fighter:${item.id}`,
        patterns,
        exclusive: input.shared !== true,
        leaseSeconds: input.leaseSeconds ?? DEFAULT_LEASE_SECONDS,
        task: item.id,
        reason: item.title,
        // A Target that is done has let its files go, whatever its lease says.
        ignore: (r) => done.has(r.task),
      },
      { ...p, ...(deps.ledger ?? {}) },
    );
  } catch (e) {
    if (e instanceof ReservationError)
      throw new FighterError(
        e.kind === "conflict" ? "reserved" : "usage",
        e.kind === "conflict"
          ? `${item.id} was not launched: ${e.message}`
          : e.message,
      );
    throw e;
  }

  const spacedock = charter.name ?? repoName(root, p.platform);
  const name = fighterNameOf(item.id);
  const labels = fighterLabels({
    target: item.id,
    task: task.id,
    ship,
    spacedock,
    ...(input.template === undefined ? {} : { template: input.template.slug }),
  });
  const undone: string[] = [];
  const fail = async (stage: string, e: unknown): Promise<never> => {
    try {
      const left = await client.call("terminal.list", {
        labels: { [LABEL_TARGET]: item.id },
      });
      for (const t of left.terminals) {
        await closeAgent(client, t.address);
        undone.push(`closed terminal ${t.address}`);
      }
    } catch (ce) {
      undone.push(`could not close the Fighter: ${problem(ce)}`);
    }
    try {
      const n = await release(root, { task: item.id }, p);
      undone.push(`released ${n} reservation(s)`);
    } catch (re) {
      undone.push(`could not release the reservations: ${problem(re)}`);
    }
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        root,
        {
          kind: FIGHTER_FAILED_EVENT,
          data: {
            target: item.id,
            task: task.id,
            stage,
            error: problem(e),
            undone,
          },
        },
        deps.ledger ?? p,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new FighterError(
      stage,
      `launch of the Fighter for ${item.id} failed: ${problem(e)}; ${undone.join(", ")}; ${recorded}`,
    );
  };

  let address: string;
  let limits: LimitsLaunch | undefined;
  // The Fighter's rule card, or for a templated launch with none the whole rule pack, when this
  // machine has one: only then are the global instructions off.
  const rulesFrom =
    deps.fleetHome === undefined ? {} : { fleetHome: deps.fleetHome };
  let cardLines = (
    deps.ruleCard ?? ((rank: ChainRank) => launchRuleCard(rank, rulesFrom))
  )("fighter");
  if (cardLines === null && input.template !== undefined)
    cardLines = (
      deps.fullPack ?? (() => launchFullPack("fighter", rulesFrom))
    )();
  try {
    // The template's effort, tools and MCP servers, as dispatch gives them (same arguments).
    if (input.template !== undefined) {
      limits = harnessLimits(
        input.shipClass,
        {
          effort: input.template.effort,
          tools: input.template.tools.allow,
          mcp: input.template.tools.mcp,
          readOnly: input.template.tools.read_only,
        },
        {
          ...(input.model === undefined ? {} : { model: input.model }),
          berth: berth.path,
          platform: p.platform,
          probe: deps.probe ?? probeProgram,
          ruleCard: cardLines !== null,
        },
      );
      for (const f of limits.files) {
        mkdirSync(dirname(f.path), { recursive: true });
        writeFileSync(f.path, f.content);
      }
    }
    // The global instructions go off only when the brief carries the Fighter's rule card (task
    // P29.SS5.SH1.T1); with no card the launch is as it was.
    const off =
      limits ??
      (cardLines === null
        ? undefined
        : globalInstructionsOff(input.shipClass.name, {
            platform: p.platform,
          }));
    const limitsArgs = off?.extraArgs ?? [];
    const routed =
      deps.routing === undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "lieutenant",
            ship,
            task: task.id,
          });
    const launched = await launchAgent(
      client,
      input.shipClass,
      {
        cwd: berth.path,
        name,
        parent: input.parent,
        ...((limits?.model ?? input.model) === undefined
          ? {}
          : { model: (limits?.model ?? input.model) as string }),
        ...(routed === undefined && limitsArgs.length === 0
          ? {}
          : { extraArgs: [...(routed?.extraArgs ?? []), ...limitsArgs] }),
        env: (() => {
          const env: Record<string, string> = {
            ...off?.userEnv,
            FLEET_TARGET: item.id,
            FLEET_PARENT: input.parent,
            ...routed?.env,
            ...off?.env,
          };
          if (limits?.opencodeConfig !== undefined)
            env.OPENCODE_CONFIG_CONTENT = mergeOpencodeConfig(
              env.OPENCODE_CONFIG_CONTENT,
              limits.opencodeConfig,
            );
          return env;
        })(),
        labels: { ...labels, ...routed?.labels },
        message: renderLieutenantBrief({
          plan,
          item,
          task,
          files: patterns,
          parent: input.parent,
          ...(cardLines === null ? {} : { card: cardLines }),
          ...(input.template === undefined
            ? {}
            : {
                built: builtBlockLines({
                  template: input.template,
                  source: "flag",
                  className: input.shipClass.name,
                  model: limits?.model ?? input.model,
                  title: item.title,
                  ...(input.missingSkills === undefined
                    ? {}
                    : { missingSkills: input.missingSkills }),
                }),
              }),
        }),
        ...(input.readyTimeoutMs === undefined
          ? {}
          : { readyTimeoutMs: input.readyTimeoutMs }),
      },
      { sleep: deps.sleep, now: deps.now },
    );
    address = launched.address;
  } catch (e) {
    return fail("launch", e);
  }

  let event: string;
  let seenLabels: Record<string, string>;
  try {
    if (item.status !== "doing") await moveItem(root, item.id, "start", p);
    seenLabels = (await client.call("terminal.get", { terminal: address }))
      .labels;
    const r = await appendEvent(
      root,
      {
        kind: FIGHTER_LAUNCH_EVENT,
        data: {
          target: item.id,
          task: task.id,
          ...(ship === null ? {} : { ship }),
          spacedock,
          class: input.shipClass.name,
          rank: RANK_LIEUTENANT,
          terminal: address,
          parent: input.parent,
          berth: berth.path,
          files: patterns,
          ...(input.template === undefined
            ? {}
            : { template: input.template.slug }),
        },
      },
      deps.ledger ?? p,
    );
    event = r.record.id;
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
  } catch (e) {
    return fail("ledger", e);
  }

  return {
    target: item.id,
    task: task.id,
    ship,
    spacedock,
    address,
    name,
    parent: input.parent,
    rank: RANK_LIEUTENANT,
    class: input.shipClass.name,
    berth: berth.path,
    labels: seenLabels,
    reservations,
    event,
    warnings: [
      ...warnings,
      ...(limits?.notSupported ?? []).map(
        (n) => `template ${input.template?.slug}: ${n}`,
      ),
    ],
    ...(input.template === undefined
      ? {}
      : {
          template: input.template.slug,
          limits: {
            applied: limits?.applied ?? [],
            notSupported: limits?.notSupported ?? [],
          },
        }),
  };
}

export interface FighterAcceptInput {
  target: string;
  repo: string;
  /** Accept although the Lieutenant is still working. */
  force?: boolean;
}

export interface FighterAccepted {
  target: string;
  /** Terminals that were closed and removed. */
  closed: string[];
  released: number;
  /** False when the Target was already done. */
  marked: boolean;
  event: string;
  warnings: string[];
}

/**
 * The Commander accepts a Fighter's work: the Target is marked done, its files are released and
 * the Fighter's terminal is closed and removed. Refuses a Lieutenant that is still working unless
 * `force`. Running it again after a step failed finishes the rest.
 */
export async function acceptFighter(
  client: Pick<HcClient, "call">,
  input: FighterAcceptInput,
  deps: FighterDeps = {},
): Promise<FighterAccepted> {
  const p = popts(deps);
  const warnings: string[] = [];
  const root = rootOf(input.repo, deps);
  let plan: Plan;
  let item: PlanItem;
  try {
    plan = requirePlan(root, p);
    item = findItem(plan, input.target);
  } catch (e) {
    if (e instanceof PlanError) throw new FighterError("plan", e.message);
    throw e;
  }
  if (item.level !== "item")
    throw new FighterError(
      "usage",
      `${item.id} is a ${item.level}, not a Target`,
    );
  const found = await client.call("terminal.list", {
    all: true,
    labels: { [LABEL_TARGET]: item.id },
  });
  if (
    found.terminals.length === 0 &&
    item.status !== "doing" &&
    item.status !== "done"
  )
    throw new FighterError(
      "no_fighter",
      `${item.id} has no Fighter to accept (status ${item.status})`,
    );
  const busy = found.terminals.filter((t) => {
    const s = agentState(t);
    return s === "working" || s === "starting" || s === "blocked";
  });
  if (busy.length > 0 && input.force !== true)
    throw new FighterError(
      "not_finished",
      `${item.id}: the Lieutenant is still ${agentState(busy[0] as never)} (${busy.map((t) => t.address).join(", ")}); wait for its report, or accept with --force`,
    );

  const closed: string[] = [];
  for (const t of found.terminals) {
    try {
      await closeAgent(client, t.address);
      closed.push(t.address);
    } catch (e) {
      throw new FighterError(
        "launch",
        `could not close terminal ${t.address}: ${problem(e)}; the Target was not marked done; run the accept again`,
      );
    }
  }
  const moved = await moveItem(root, item.id, "done", p);
  const released = await release(root, { task: item.id }, p);
  let event: string;
  try {
    const r = await appendEvent(
      root,
      {
        kind: FIGHTER_ACCEPT_EVENT,
        data: { target: item.id, closed, released },
      },
      deps.ledger ?? p,
    );
    event = r.record.id;
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
  } catch (e) {
    throw new FighterError(
      "ledger",
      `${item.id} is done and its Fighter is gone, but the ledger record could not be written: ${problem(e)}`,
    );
  }
  return {
    target: item.id,
    closed,
    released,
    marked: moved.changed,
    event,
    warnings,
  };
}
