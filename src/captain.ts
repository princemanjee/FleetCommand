// The Captain of a big Ship (plan task 59). A Ship with at least the charter's
// `ship.big_task_threshold` Tasks (or one launched with `--captain`) has a Captain in its bridge
// log: an orchestrator agent that owns the Ship's integration branch and bridge log, may dispatch
// only the Ship's own Tasks, only up to a limit, and asks the First Mate for anything else. A small
// Ship has none; one of its Commanders commands it, and `captain start` refuses it with the reason.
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

import type { RoutingResolver } from "./launch-route.ts";
import { existsSync } from "node:fs";
import {
  closeAgent,
  launchAgent,
  type ShipClass as AdapterClass,
} from "./adapters.ts";
import {
  type BridgeLog,
  type CaptainRecord,
  BridgeLogError,
  readBridgeLog,
  setCaptain,
} from "./bridge-log.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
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
import { appendEvent, type LedgerOptions } from "./ledger.ts";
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
/** Who a message is for. */
export type Party = typeof CAPTAIN_TO_FIRST_MATE | typeof FIRST_MATE_TO_CAPTAIN;

export class CaptainError extends Error {
  /**
   * `usage`, `plan`, `not_launched`, `small`, `already_started`, `no_captain`, `launch`,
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
}): Record<string, string> {
  return {
    [LABEL_SHIP]: a.ship,
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: ROLE_CAPTAIN,
    [LABEL_RANK]: RANK_CAPTAIN,
    [LABEL_HERDR_SPACE]: a.spacedock,
    [LABEL_HERDR_TAB]: captainNameOf(a.ship),
  };
}

/** The inbox a party reads, by the name `fleetctl inbox` takes. */
export function inboxNameOf(sprint: string, reader: Party): string {
  return reader === FIRST_MATE_TO_CAPTAIN ? sprint : `mate-${sprint}`;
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
}): string {
  const { ship, tasks, charter, log, limit } = a;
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
  lines.push(
    "",
    "What you own",
    `  You command this Ship: its integration branch ${log.branch}, its bridge log (fleetctl ship show ${ship.id}) and the order its Tasks are flown in.`,
    "  You are an orchestrator. You write no code and run no state-changing command in the project; Commanders change the project, in their own berths.",
    "  You never address the Fleet Admiral. Everything you say goes to the First Mate.",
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
    "  Dispatch a Task once every Task it waits on is done. Do not dispatch one that is done or already has a Commander.",
    `  Dispatch limit: at most ${limit} Commander${limit === 1 ? "" : "s"} active at once (active_commanders in the bridge log). Do not dispatch past it; wait for a Commander to finish.`,
    "",
    "When you must ask the First Mate",
    "  - You want more Commanders active than the limit, or a Task that is not listed above.",
    `  - A Ship is to land on the default branch, or a Commander's branch is to merge into ${log.branch}: merging needs the Fleet Admiral's word, which only the First Mate can get.`,
    "  - A Commander reports needs-decision, blocked or failed and the answer is not in its Task.",
    "  - The budget shield is used up, a credential or login is wanted, or anything is destructive, irreversible or security-sensitive.",
    "  - The ask of a Task is unclear or has to change.",
    "  Ask with one line, evidence first, then the options and your recommendation:",
    `  fleetctl captain send ${ship.id} "<line>" --to first-mate`,
    "",
    "Messages",
    `  The First Mate writes to your inbox. Read it with: fleetctl inbox list ${ship.id}`,
    `  Acknowledge each message once you have acted on it: fleetctl captain ack ${ship.id} <number>`,
    "  The acknowledgement is a record in the ledger the First Mate reads.",
    "",
    "Definition of done",
    "  Every Task of the Ship is done and its work is on the Ship's branch.",
    `  Tell the First Mate in one line with: fleetctl captain send ${ship.id} "<what the Ship delivered>" --to first-mate`,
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

/** Why a Ship has no Captain, in plain words. */
export function smallShipReason(f: ShipFacts): string {
  const t = f.charter.ship.big_task_threshold;
  const n = f.tasks.length;
  const who =
    f.log.commanding_officer.task === undefined
      ? "one of its Commanders"
      : `its Commander of ${f.log.commanding_officer.task}`;
  return `Ship ${f.ship.id} is small: it was launched with ${n} Task${n === 1 ? "" : "s"}, fewer than the charter's ship.big_task_threshold (${t}), so it has no Captain and ${who} commands it. Launch a big Ship, or launch this one with --captain, to have a Captain`;
}

/**
 * Start the Captain of a big Ship. Refuses a Ship that is not launched, is done, is small (the
 * reason is the size rule) or already has a live Captain; nothing changes until those checks
 * pass. Then it starts the harness with the brief as its first message, records the Captain in the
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
  if (f.log.commanding_officer.rank !== "captain")
    throw new CaptainError("small", smallShipReason(f));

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
  const labels = captainLabels({ ship: f.ship.id, spacedock });
  const message = renderCaptainBrief({
    plan: f.plan,
    ship: f.ship,
    tasks: f.tasks,
    charter: f.charter,
    log: f.log,
    limit,
  });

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
  try {
    const routed =
      deps.routing === undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "captain",
            ship: f.ship.id,
            task: f.ship.id,
          });
    const launched = await launchAgent(
      client,
      input.shipClass,
      {
        cwd: f.root,
        name,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(routed === undefined ? {} : { extraArgs: routed.extraArgs }),
        env: { FLEET_SHIP: f.ship.id, ...routed?.env },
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
  if (deps.window !== undefined) {
    try {
      warnings.push(
        ...(await deps.window({
          terminal: address,
          space: { id: spacedock, name: spacedock },
          tab: {
            id: name,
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
  };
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

/** A Ship with a Captain, or a refusal that says why it has none. */
function requireCaptainShip(repo: string, sprint: string, deps: CaptainDeps) {
  const f = readShip(repo, sprint, deps);
  if (f.log.commanding_officer.rank !== "captain")
    throw new CaptainError("small", smallShipReason(f));
  return f;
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
  const inbox = inboxNameOf(f.ship.id, input.to);
  try {
    checkInboxLine(input.line);
    const sent = await sendInbox(f.root, inbox, input.line, p);
    const from = input.to === FIRST_MATE_TO_CAPTAIN ? "first-mate" : "captain";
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
  const inbox = inboxNameOf(f.ship.id, input.reader);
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
