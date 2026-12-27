// The Captain of a Ship (plan task 59; every Ship since decision D18, plan task P1.SS2.SH1.T7).
// The Captain is an orchestrator agent that owns the Ship's integration branch and bridge log, may
// dispatch only the Ship's own Tasks, only up to a limit, and reports up the chain of command to
// its Space Station's Commodore (the First Mate for a Ship under none). A Ship launched small before
// D18 is promoted when its Captain starts.
// This module composes the bridge log, the Ship Class launch, the inbox and the ledger and adds no
// second copy of any of them. Standard library only.
//
// The Captain's terminal is named `cpt-<ship>` and carries the labels fleet.ship, fleet.spacedock,
// fleet.role=captain and fleet.rank=captain. The core keeps terminal names unique, and `start`
// refuses a Ship that already has a live Captain, so a Ship has exactly one.
//
// It is placed in the Herdr window the way `fleetctl dispatch` places a Commander: the window
// shows a terminal only by its herdr.space and herdr.tab labels, so the Captain carries both
// (the space is the spacedock's name, beside the Ship's Commanders; the tab is `cpt-<ship>`)
// and the core is asked to keep it. A best-effort step then names the tab "Captain <ship>".
//
// Messages: the First Mate writes to the Captain's inbox, `.fleet/ledger/inbox/<ship>/`, and the
// Captain writes to the First Mate's, `.fleet/ledger/inbox/mate-<ship>/`. Each message and each
// acknowledgement is one ledger record (`captain.message`, `captain.ack`).

import { existsSync } from "node:fs";
import {
  type ShipClass as AdapterClass,
  closeAgent,
  launchAgent,
} from "./adapters.ts";
import { placementLabels } from "./agent-window.ts";
import {
  type BridgeLog,
  BridgeLogError,
  type CaptainRecord,
  promoteToCaptain,
  readBridgeLog,
  setCaptain,
} from "./bridge-log.ts";
import { commodoreInbox, planetOf, stationOf } from "./chain.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  herdrTabOf,
  LABEL_ROLE,
  LABEL_SHIP,
  LABEL_SPACEDOCK,
  type WindowNamer,
} from "./dispatch.ts";
import { repoName } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import {
  ackInbox,
  checkInboxLine,
  formatNumber,
  InboxError,
  sendInbox,
} from "./inbox.ts";
import type { RoutingResolver } from "./launch-route.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import {
  type LevelBuild,
  type LevelReport,
  levelBuiltLines,
  levelLaunch,
} from "./level-template.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  childrenOf,
  findItem,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

export const CAPTAIN_START_EVENT = "captain.start";
export const CAPTAIN_STOP_EVENT = "captain.stop";
export const CAPTAIN_MESSAGE_EVENT = "captain.message";
export const CAPTAIN_ACK_EVENT = "captain.ack";
export const CAPTAIN_FAILED_EVENT = "captain.start_failed";

export const LABEL_RANK = "fleet.rank";
export const RANK_CAPTAIN = "captain";
export const ROLE_CAPTAIN = "captain";

/** How many Commanders a Captain may have active at once unless `--limit` says otherwise. */
export const DEFAULT_DISPATCH_LIMIT = 3;

export const CAPTAIN_TO_FIRST_MATE = "first-mate";
export const FIRST_MATE_TO_CAPTAIN = "captain";
/** The Captain's report up the chain of command to its Space Station's Commodore (D31). */
export const CAPTAIN_TO_COMMODORE = "commodore";
/** Who a message is for. */
export type Party =
  | typeof CAPTAIN_TO_FIRST_MATE
  | typeof FIRST_MATE_TO_CAPTAIN
  | typeof CAPTAIN_TO_COMMODORE;

export class CaptainError extends Error {
  /**
   * `usage`, `plan`, `not_launched`, `already_started`, `no_captain`, `launch`,
   * `ledger` or `inbox`.
   */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface CaptainDeps {
  /** Routes the Captain through StarFleet Command (plan task 85). */
  routing?: RoutingResolver;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  /** Names the window's space and tab; omit to leave the window's own names. */
  window?: WindowNamer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function popts(deps: CaptainDeps): { platform: Platform; home?: string } {
  return {
    platform: deps.platform ?? (process.platform as Platform),
    home: deps.home,
  };
}

/** A terminal name for a Captain: `cpt-<ship>` lower-cased, in the core's alphabet, at most 32. */
export function captainNameOf(sprint: string): string {
  return `cpt-${sprint}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 32);
}

/**
 * The labels a Captain's terminal carries. The last two place it in the Herdr window: the
 * spacedock's space, and a tab of its own with the terminal's name as its id.
 */
export function captainLabels(a: {
  ship: string;
  spacedock: string;
  /** Also carry the Herdr window's labels (task P10.SS1.SH1.T171). Default false: headless. */
  show?: boolean;
}): Record<string, string> {
  return {
    [LABEL_SHIP]: a.ship,
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: ROLE_CAPTAIN,
    [LABEL_RANK]: RANK_CAPTAIN,
    ...placementLabels(
      a.spacedock,
      herdrTabOf(a.spacedock, captainNameOf(a.ship)),
      a.show === true,
    ),
  };
}

/**
 * The inbox a party reads, by the name `fleetctl inbox` takes. The Commodore's is its Space
 * Station's (`com-<station>`), shared with what the Admiral sends it.
 */
export function inboxNameOf(
  sprint: string,
  reader: Party,
  station?: string,
): string {
  if (reader === CAPTAIN_TO_COMMODORE) {
    if (station === undefined)
      throw new CaptainError(
        "usage",
        `Ship ${sprint} sits under no Space Station, so it has no Commodore to report to; send to the first-mate`,
      );
    return commodoreInbox(station);
  }
  return reader === FIRST_MATE_TO_CAPTAIN ? sprint : `mate-${sprint}`;
}

/**
 * Who a Captain reports to and is checked by, in the brief's words: the Commodore of its Space
 * Station, else the First Mate. A message waits in the inbox for a Commodore not yet started.
 */
export function captainSuperior(plan: Plan, sprint: string): string {
  const station = stationOf(plan, sprint);
  return station === undefined
    ? "the First Mate"
    : `the Commodore of ${station.id}`;
}

/**
 * The Captain's brief. Pure: the same input gives the same text on every system, and it names no
 * path of the running machine. It says what the Captain owns, which Tasks it may dispatch and how
 * many Commanders at once, and when it must ask the First Mate.
 */
export function renderCaptainBrief(a: {
  plan: Plan;
  ship: PlanItem;
  tasks: PlanItem[];
  charter: Charter;
  log: BridgeLog;
  limit: number;
  /** The "How you are built" block of the Captain's template (task P28.SS2.SH1.T1). */
  built?: readonly string[];
}): string {
  const { ship, tasks, charter, log, limit } = a;
  const planet = planetOf(a.plan, ship.id);
  const station = stationOf(a.plan, ship.id);
  const up = captainSuperior(a.plan, ship.id);
  const upFlag = station === undefined ? "first-mate" : "commodore";
  const budget =
    log.budget === undefined ? "none" : `${log.budget.shield_usd} USD`;
  const lines: string[] = [
    `Captain's brief: ${ship.id}`,
    "",
    "Ship",
    `  id: ${ship.id}`,
    `  title: ${ship.title}`,
    `  branch: ${log.branch}`,
    `  harness: ${log.ship_class}`,
    `  merge: ${charter.merge.policy}`,
    `  budget shield: ${budget}`,
  ];
  if (ship.desc !== "") lines.push(`  ${ship.desc.replace(/\r?\n/g, " ")}`);
  if (a.built !== undefined && a.built.length > 0) lines.push("", ...a.built);
  lines.push(
    "",
    "What you own",
    `  You command this Ship: its integration branch ${log.branch}, its bridge log (fleetctl ship show ${ship.id}) and the order its Tasks are flown in.`,
    "  You are an orchestrator. You write no code and run no state-changing command in the project; Commanders change the project, in their own berths.",
    "  You never address the Fleet Admiral.",
    station === undefined
      ? "  Everything you report goes to the First Mate."
      : `  Chain of command: Fleet Admiral (the owner) > Orchestrator > First Mate > ${planet === undefined ? "" : `the Admiral of ${planet.id} (${planet.title}) > `}the Commodore of ${station.id} (${station.title}) > you > a Commander for each Task. Everything you report goes to your Commodore, and your orders come from your Commodore.`,
    "",
    "Tasks you may dispatch",
  );
  if (tasks.length === 0) lines.push("  none yet");
  for (const t of tasks) {
    const after = t.after ?? [];
    lines.push(
      `  ${t.id}  ${t.title}  [${t.status}${after.length === 0 ? "" : `; after ${after.join(", ")}`}]`,
    );
  }
  lines.push(
    `  Dispatch one with: fleetctl dispatch <task>   (only a Task listed above, never one of another Ship)`,
    "  Prepare each Task before it starts: fleetctl task prepare <task> --agent <template> --read <path> --try '<step>'   (also --model <model> and --target '<work item>'; --read, --target and --try may be given more than once). The Director starts by itself only prepared Tasks, and wakes you once for one that waits.",
    "  Dispatch a Task once every Task it waits on is done. Do not dispatch one that is done or already has a Commander.",
    `  Dispatch limit: at most ${limit} Commander${limit === 1 ? "" : "s"} active at once (active_commanders in the bridge log). Do not dispatch past it; wait for a Commander to finish.`,
    "",
    `When you must ask ${up}`,
    "  - You want more Commanders active than the limit, or a Task that is not listed above.",
    `  - A Ship is to land on the default branch, or a Commander's branch is to merge into ${log.branch}: merging needs the Fleet Admiral's word, which only the First Mate can get, up the chain.`,
    "  - A Commander reports needs-decision, blocked or failed and the answer is not in its Task.",
    "  - The budget shield is used up, a credential or login is wanted, or anything is destructive, irreversible or security-sensitive.",
    "  - The ask of a Task is unclear or has to change.",
    "  Ask with one line, evidence first, then the options and your recommendation:",
    `  fleetctl captain send ${ship.id} '<line>' --to ${upFlag}`,
    "",
    "Messages",
    `  ${station === undefined ? "The First Mate writes" : "Your Commodore and the First Mate write"} to your inbox. Read it with: fleetctl inbox list ${ship.id}`,
    `  Acknowledge each message once you have acted on it: fleetctl captain ack ${ship.id} <number>`,
    "  The acknowledgement is a record in the ledger the First Mate reads.",
    "",
    "Definition of done",
    "  Every Task of the Ship is done and its work is on the Ship's branch.",
    `  Tell ${up} in one line with: fleetctl captain send ${ship.id} '<what the Ship delivered>' --to ${upFlag}`,
  );
  return `${lines.join("\n")}\n`;
}

export interface CaptainStartInput {
  /** The Ship's id (a sprint of the plan). */
  sprint: string;
  /** Folder inside the spacedock's repository. */
  repo: string;
  /** The Captain's harness. */
  shipClass: AdapterClass;
  model?: string;
  /** The most Commanders active at once. Default DEFAULT_DISPATCH_LIMIT. */
  limit?: number;
  readyTimeoutMs?: number;
  /** Give the Captain a tab in the Herdr window (task P10.SS1.SH1.T171). Default false: headless. */
  show?: boolean;
  /**
   * The Captain's agent template as this run uses it (task P28.SS2.SH1.T1): its effort, tools and
   * MCP servers go on the launch and its six fields into the brief. `shipClass` and `model`
   * are the run's own.
   */
  build?: LevelBuild;
}

export interface CaptainStarted {
  ship: string;
  spacedock: string;
  address: string;
  name: string;
  class: string;
  rank: string;
  dispatchLimit: number;
  labels: Record<string, string>;
  event: string;
  warnings: string[];
  /** The template the Captain was built from: its model and effort, what was set and what was not. */
  template?: LevelReport;
}

function rootOf(repo: string, deps: CaptainDeps): string {
  const p = popts(deps);
  try {
    const { root } = resolveSpacedock(repo, p.platform, p.home);
    if (!existsSync(joinPath(p, root, SILO_DIR)))
      throw new CaptainError(
        "plan",
        `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    return root;
  } catch (e) {
    if (e instanceof CaptainError) throw e;
    throw new CaptainError("plan", problem(e));
  }
}

interface ShipFacts {
  root: string;
  plan: Plan;
  ship: PlanItem;
  tasks: PlanItem[];
  charter: Charter;
  log: BridgeLog;
}

/** Read the Ship's plan item, Tasks, charter and bridge log; nothing is changed. */
function readShip(repo: string, sprint: string, deps: CaptainDeps): ShipFacts {
  const p = popts(deps);
  const root = rootOf(repo, deps);
  try {
    const plan = requirePlan(root, p);
    const ship = findItem(plan, sprint);
    if (ship.level !== "sprint")
      throw new CaptainError(
        "usage",
        `${sprint} is a ${ship.level}, not a Ship (sprint)`,
      );
    const { charter } = loadCharter(root, p);
    const log = readBridgeLog(root, sprint, p);
    if (log === undefined)
      throw new CaptainError(
        "not_launched",
        `Ship ${sprint} is not launched; run fleetctl ship launch ${sprint} first`,
      );
    const tasks = childrenOf(plan, sprint).filter((i) => i.level === "task");
    return { root, plan, ship, tasks, charter, log };
  } catch (e) {
    if (e instanceof CaptainError) throw e;
    if (e instanceof CharterError)
      throw new CaptainError("plan", e.problems.join("; "));
    if (e instanceof PlanError || e instanceof BridgeLogError)
      throw new CaptainError("plan", e.message);
    throw e;
  }
}

/**
 * Start the Captain of a Ship. Refuses a Ship that is not launched, is done or already has a live
 * Captain; nothing changes until those checks pass. A Ship launched small is first promoted (every
 * Ship has a Captain, decision D18). Then it starts the harness with the brief as its first message, records the Captain in the
 * bridge log and appends `captain.start`. A failure after the launch closes the terminal again.
 */
export async function startCaptain(
  client: Pick<HcClient, "call">,
  input: CaptainStartInput,
  deps: CaptainDeps = {},
): Promise<CaptainStarted> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readShip(input.repo, input.sprint, deps);
  const limit = input.limit ?? DEFAULT_DISPATCH_LIMIT;
  if (!Number.isInteger(limit) || limit < 1)
    throw new CaptainError(
      "usage",
      `the dispatch limit must be a whole number of at least 1, got ${limit}`,
    );
  if (f.ship.status === "done")
    throw new CaptainError("usage", `${f.ship.id} is already done`);
  // Every Ship has a Captain (decision D18). A Ship launched small, before that rule, is
  // promoted: its Captain takes command from the Commander that commanded it.
  if (f.log.commanding_officer.rank !== "captain") {
    const was = f.log.commanding_officer.task;
    const pr = promoteToCaptain(f.root, f.ship.id, p);
    if (pr.mirrorError !== undefined)
      warnings.push(`bridge log mirror not updated: ${pr.mirrorError}`);
    f.log.commanding_officer = { rank: "captain" };
    warnings.push(
      `Ship ${f.ship.id} was launched small${was === undefined ? "" : ` (its Commander of ${was} commanded it)`}; it now has a Captain, as every Ship does (decision D18)`,
    );
  }

  const live = await client.call("terminal.list", {
    labels: { [LABEL_SHIP]: f.ship.id, [LABEL_ROLE]: ROLE_CAPTAIN },
  });
  if (live.terminals.length > 0)
    throw new CaptainError(
      "already_started",
      `Ship ${f.ship.id} already has a Captain (${live.terminals.map((t) => t.address).join(", ")}); stop it with fleetctl captain stop ${f.ship.id} first`,
    );

  const spacedock = f.charter.name ?? repoName(f.root, p.platform);
  const name = captainNameOf(f.ship.id);
  const labels = captainLabels({
    ship: f.ship.id,
    spacedock,
    show: input.show === true,
  });
  const message = renderCaptainBrief({
    plan: f.plan,
    ship: f.ship,
    tasks: f.tasks,
    charter: f.charter,
    log: f.log,
    limit,
    ...(input.build === undefined
      ? {}
      : {
          built: levelBuiltLines(
            input.build,
            `${f.ship.id} ${f.ship.title}`,
            captainSuperior(f.plan, f.ship.id),
          ),
        }),
  });
  warnings.push(...(input.build?.warnings ?? []));

  const undone: string[] = [];
  const fail = async (stage: string, e: unknown): Promise<never> => {
    try {
      const left = await client.call("terminal.list", {
        labels: { [LABEL_SHIP]: f.ship.id, [LABEL_ROLE]: ROLE_CAPTAIN },
      });
      for (const t of left.terminals) {
        await closeAgent(client, t.address);
        undone.push(`closed terminal ${t.address}`);
      }
    } catch (ce) {
      undone.push(`could not close the Captain: ${problem(ce)}`);
    }
    try {
      setCaptain(f.root, f.ship.id, undefined, p);
    } catch (se) {
      undone.push(`could not clear the bridge log: ${problem(se)}`);
    }
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        f.root,
        {
          kind: CAPTAIN_FAILED_EVENT,
          data: { ship: f.ship.id, stage, error: problem(e), undone },
        },
        deps.ledger ?? p,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new CaptainError(
      stage,
      `start of the Captain for ${f.ship.id} failed: ${problem(e)}; ${undone.join(", ")}; ${recorded}`,
    );
  };

  let address: string;
  let built: LevelReport | undefined;
  try {
    const lim =
      input.build === undefined
        ? undefined
        : levelLaunch(input.shipClass, input.build, { holds: f.ship.id });
    built = lim?.report;
    const model = lim?.model ?? input.model;
    const env = { FLEET_SHIP: f.ship.id };
    const routed =
      deps.routing === undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "captain",
            ship: f.ship.id,
            task: f.ship.id,
          });
    const extraArgs = [...(routed?.extraArgs ?? []), ...(lim?.extraArgs ?? [])];
    const launched = await launchAgent(
      client,
      input.shipClass,
      {
        cwd: f.root,
        name,
        ...(model === undefined ? {} : { model }),
        ...(extraArgs.length === 0 ? {} : { extraArgs }),
        env:
          lim === undefined
            ? { ...env, ...routed?.env }
            : lim.env({ ...env, ...routed?.env }),
        labels: { ...labels, ...routed?.labels },
        message,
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

  // Its place in the window is best effort: the labels do the placing, the core's keep and
  // the names of the space and tab are extras that never stop the start.
  try {
    await client.call("terminal.keep", { terminal: address, keep: true });
  } catch (e) {
    warnings.push(`could not ask the core to keep the Captain: ${problem(e)}`);
  }
  if (input.show === true && deps.window !== undefined) {
    try {
      warnings.push(
        ...(await deps.window({
          terminal: address,
          space: { id: spacedock, name: spacedock },
          tab: {
            id: herdrTabOf(spacedock, name),
            name: `Captain ${f.ship.id} ${f.ship.title}`.slice(0, 80),
          },
        })),
      );
    } catch (e) {
      warnings.push(`window: ${problem(e)}`);
    }
  }

  let event: string;
  let seen: Record<string, string>;
  try {
    const record: CaptainRecord = {
      terminal: address,
      started_at: new Date().toISOString(),
      dispatch_limit: limit,
    };
    const set = setCaptain(f.root, f.ship.id, record, p);
    if (set.mirrorError !== undefined)
      warnings.push(`bridge log mirror not updated: ${set.mirrorError}`);
    seen = (await client.call("terminal.get", { terminal: address })).labels;
    const r = await appendEvent(
      f.root,
      {
        kind: CAPTAIN_START_EVENT,
        data: {
          ship: f.ship.id,
          spacedock,
          class: input.shipClass.name,
          terminal: address,
          dispatch_limit: limit,
          ...(built === undefined
            ? {}
            : {
                template: built.template,
                model: built.model,
                effort: built.effort,
              }),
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
    ship: f.ship.id,
    spacedock,
    address,
    name,
    class: input.shipClass.name,
    rank: RANK_CAPTAIN,
    dispatchLimit: limit,
    labels: seen,
    event,
    warnings,
    ...(built === undefined ? {} : { template: built }),
  };
}

/**
 * The brief a Captain of this Ship is given, with its template's block; nothing is changed
 * (`fleetctl captain brief`). The limit is the running Captain's, else the default.
 */
export function captainBrief(
  input: { sprint: string; repo: string; build?: LevelBuild },
  deps: CaptainDeps = {},
): string {
  const f = readShip(input.repo, input.sprint, deps);
  return renderCaptainBrief({
    plan: f.plan,
    ship: f.ship,
    tasks: f.tasks,
    charter: f.charter,
    log: f.log,
    limit: f.log.captain?.dispatch_limit ?? DEFAULT_DISPATCH_LIMIT,
    ...(input.build === undefined
      ? {}
      : {
          built: levelBuiltLines(
            input.build,
            `${f.ship.id} ${f.ship.title}`,
            captainSuperior(f.plan, f.ship.id),
          ),
        }),
  });
}

export interface CaptainStopped {
  ship: string;
  /** Terminals that were closed and removed. */
  closed: string[];
  /** False when there was no Captain to stop (a second stop changes nothing). */
  stopped: boolean;
  event?: string;
  warnings: string[];
}

/**
 * Stop the Captain of a Ship: close and remove its terminal (finished ones included), clear it
 * from the bridge log and append `captain.stop`. With no Captain it changes nothing.
 */
export async function stopCaptain(
  client: Pick<HcClient, "call">,
  input: { sprint: string; repo: string },
  deps: CaptainDeps = {},
): Promise<CaptainStopped> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readShip(input.repo, input.sprint, deps);
  const found = await client.call("terminal.list", {
    all: true,
    labels: { [LABEL_SHIP]: f.ship.id, [LABEL_ROLE]: ROLE_CAPTAIN },
  });
  if (found.terminals.length === 0 && f.log.captain === undefined)
    return { ship: f.ship.id, closed: [], stopped: false, warnings };
  const closed: string[] = [];
  for (const t of found.terminals) {
    try {
      await closeAgent(client, t.address);
      closed.push(t.address);
    } catch (e) {
      throw new CaptainError(
        "launch",
        `could not close terminal ${t.address}: ${problem(e)}; the Captain is still recorded; run the stop again`,
      );
    }
  }
  const set = setCaptain(f.root, f.ship.id, undefined, p);
  if (set.mirrorError !== undefined)
    warnings.push(`bridge log mirror not updated: ${set.mirrorError}`);
  try {
    const r = await appendEvent(
      f.root,
      { kind: CAPTAIN_STOP_EVENT, data: { ship: f.ship.id, closed } },
      deps.ledger ?? p,
    );
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
    return {
      ship: f.ship.id,
      closed,
      stopped: true,
      event: r.record.id,
      warnings,
    };
  } catch (e) {
    throw new CaptainError(
      "ledger",
      `the Captain of ${f.ship.id} is stopped, but the ledger record could not be written: ${problem(e)}`,
    );
  }
}

/** A launched Ship. Every Ship has a Captain (D18), so a message to one launched small waits for it. */
function requireCaptainShip(repo: string, sprint: string, deps: CaptainDeps) {
  return readShip(repo, sprint, deps);
}

/**
 * Send one line between the First Mate and the Captain of a Ship through the inbox and record it in
 * the ledger as `captain.message`. The message is a file, so it waits for a Captain that is not
 * running yet and survives a restart.
 */
export async function sendCaptainMessage(
  input: { sprint: string; repo: string; to: Party; line: string },
  deps: CaptainDeps = {},
): Promise<{ num: number; inbox: string; event: string }> {
  const p = popts(deps);
  const f = requireCaptainShip(input.repo, input.sprint, deps);
  const inbox = inboxNameOf(
    f.ship.id,
    input.to,
    stationOf(f.plan, f.ship.id)?.id,
  );
  try {
    checkInboxLine(input.line);
    const from = input.to === FIRST_MATE_TO_CAPTAIN ? "first-mate" : "captain";
    // The Commodore's inbox holds messages from the Admiral and from each of its Captains, so a
    // Captain's line names its Ship.
    const text =
      input.to === CAPTAIN_TO_COMMODORE
        ? `Captain of ${f.ship.id}: ${input.line}`
        : input.line;
    const sent = await sendInbox(f.root, inbox, text, {
      ...p,
      ...(input.to === CAPTAIN_TO_COMMODORE
        ? { from: `captain ${f.ship.id}` }
        : {}),
    });
    const r = await appendEvent(
      f.root,
      {
        kind: CAPTAIN_MESSAGE_EVENT,
        actor: from,
        data: {
          ship: f.ship.id,
          from,
          to: input.to,
          inbox,
          num: formatNumber(sent.num),
          line: input.line,
        },
      },
      deps.ledger ?? p,
    );
    return { num: sent.num, inbox, event: r.record.id };
  } catch (e) {
    if (e instanceof InboxError) throw new CaptainError("inbox", e.message);
    throw e;
  }
}

/**
 * The reader of a message acknowledges it: the message moves to the inbox's `handled/` folder and
 * `captain.ack` goes to the ledger. A message that is already handled is a no-op and writes no
 * second record.
 */
export async function ackCaptainMessage(
  input: { sprint: string; repo: string; reader: Party; num: number },
  deps: CaptainDeps = {},
): Promise<{ moved: boolean; inbox: string; event?: string }> {
  const p = popts(deps);
  const f = requireCaptainShip(input.repo, input.sprint, deps);
  const inbox = inboxNameOf(
    f.ship.id,
    input.reader,
    stationOf(f.plan, f.ship.id)?.id,
  );
  try {
    const a = await ackInbox(f.root, inbox, input.num, p);
    if (!a.moved) return { moved: false, inbox };
    const r = await appendEvent(
      f.root,
      {
        kind: CAPTAIN_ACK_EVENT,
        actor: input.reader,
        data: {
          ship: f.ship.id,
          by: input.reader,
          inbox,
          num: formatNumber(input.num),
        },
      },
      deps.ledger ?? p,
    );
    return { moved: true, inbox, event: r.record.id };
  } catch (e) {
    if (e instanceof InboxError) throw new CaptainError("inbox", e.message);
    throw e;
  }
}
