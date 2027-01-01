// `fleetctl shipslog [--json]` and `fleetctl shipslog send <to> <text>`: the Ship's Log, one
// place where the conversation between agents and the supervisor log can be read and answered by
// the Fleet Admiral (the owner). It reads what is already recorded and adds nothing of its own:
// `message.say` (agent to agent, and the owner's words), `ship.report` and `ship.status` (a report
// climbing to the officer above), the steering inbox files (orders down), and `supervisor.*`
// records (the First Mate's notes and the plain-code watcher supervisor's actions, shown as First
// Mate lines beside the conversation; ADR 0004, decision D3). The agents are arranged by the
// ranks that exist today: Fleet Admiral > First Mate > Captain (only a Ship that has one) >
// Commander (one per Task) > Fighter (one per work item). A rank with nobody in it is left out.
// The chain-of-command redesign (docs/design/chain-of-command.md) is not approved, so no agent
// is invented for a rank that has none. Standard library only.
import { listLoggedShips, readBridgeLog } from "./bridge-log.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { QUESTION_UP_KIND } from "./hold.ts";
import {
  defaultCore,
  type InboxCore,
  inboxHistory,
  inboxTasks,
  sendInbox,
  tellAgent,
} from "./inbox.ts";
import {
  LedgerError,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import {
  ADMIRAL,
  checkAgent,
  checkText,
  MailboxError,
  type MailboxOptions,
  say,
} from "./mailbox.ts";
import type { Platform } from "./paths.ts";
import {
  findSpacedockRoot,
  type Plan,
  PlanError,
  readPlan,
} from "./plan-store.ts";
import { ownerSpeaker } from "./proof-source.ts";
import {
  SUPERVISOR_GAVE_UP_KIND,
  SUPERVISOR_LEASE_KIND,
  SUPERVISOR_LIMIT_HOLD_KIND,
  SUPERVISOR_NUDGE_KIND,
  SUPERVISOR_RESTART_KIND,
  SUPERVISOR_STUCK_KIND,
} from "./supervisor.ts";
import { SUPERVISOR_NOTE_KINDS } from "./supervisor-log.ts";

export const FIRST_MATE = "first-mate";

export type Rank =
  | "fleet-admiral"
  | "first-mate"
  | "captain"
  | "commander"
  | "fighter"
  | "agent";

export const RANK_LABEL: Record<Rank, string> = {
  "fleet-admiral": "Fleet Admiral",
  "first-mate": "First Mate",
  captain: "Captain",
  commander: "Commander",
  fighter: "Fighter",
  agent: "Agent",
};

const BERTH_PREFIX = "cmd-";
const HUMANS = new Set(["admiral", "ty", "fleet-admiral", "owner"]);
const FIRST_MATES = new Set(["supervisor", "firstmate", "first-mate", "fm"]);

/** The one name an agent goes by in the log: berth prefix off, owner and First Mate folded. */
export function nameOf(raw: string): string {
  const n = raw.startsWith(BERTH_PREFIX) ? raw.slice(BERTH_PREFIX.length) : raw;
  const low = n.toLowerCase();
  if (HUMANS.has(low)) return ADMIRAL;
  if (FIRST_MATES.has(low)) return FIRST_MATE;
  return n;
}

/** The rank a name stands for today. */
export function agentRank(raw: string): Rank {
  const n = nameOf(raw);
  if (n === ADMIRAL) return "fleet-admiral";
  if (n === FIRST_MATE) return "first-mate";
  if (n.startsWith("captain-")) return "captain";
  if (/\.TG\d+$/.test(n)) return "fighter";
  if (/\.T\d+$/.test(n)) return "commander";
  return "agent";
}

export interface LogEntry {
  id: string;
  ts: string;
  /** What kind of line: a message between agents, a report up, a status of a Ship, an order, or a supervisor log line. */
  kind: "say" | "report" | "status" | "order" | "supervisor";
  from: string;
  to: string;
  text: string;
  /** The report state (working, done, ...) for a report or status. */
  state?: string;
  /** For an order: true once the agent acknowledged it. */
  handled?: boolean;
  /** For a supervisor line: the action verb (`checked`, `nudged`, `retried`, `left_for_owner`, `skipped`, `restart`, `nudge`, `gave_up`, `stuck`, `limit_hold`, `lease`). */
  action?: string;
  /** For a supervisor line: the task id, when one applies. */
  task?: string;
  /** For a supervisor line: why the supervisor acted (or skipped / left for the owner). */
  why?: string;
  /** For a supervisor line: what was sent to the agent, when present. */
  sent?: string;
  /** For a supervisor line: the lesson/rule id applied, when present. */
  rule?: string;
  /** For a supervisor line: whether the First Mate or the plain-code watcher supervisor wrote it. */
  source?: "first-mate" | "watcher";
}

export interface RankNode {
  id: string;
  rank: Rank;
  label: string;
  /** The agent above it in the tree; null for the Fleet Admiral. */
  parent: string | null;
  /** Lines it sent or was sent. */
  count: number;
  /** When it last spoke or was spoken to. */
  last?: string;
}

export interface ShipsLog {
  nodes: RankNode[];
  entries: LogEntry[];
}

export interface SpacedockShipsLog extends ShipsLog {
  spacedock: string;
  path: string;
}

export interface FleetShipsLog {
  spacedocks: SpacedockShipsLog[];
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function formatSupervisorText(
  why: string,
  sent?: string,
  rule?: string,
): string {
  let text = why;
  if (sent !== undefined) text += ` — sent: "${sent}"`;
  if (rule !== undefined) text += ` (rule ${rule})`;
  return text;
}

/** Turn a `supervisor.*` ledger record (First Mate note or watcher supervisor action) into a Ship's Log entry. */
function supervisorEntryFromLedger(r: LedgerRecord): LogEntry | null {
  const d = r.data ?? {};
  if (SUPERVISOR_NOTE_KINDS.has(r.kind)) {
    const task = str(d.task);
    const why = str(d.why);
    if (task === undefined || why === undefined) return null;
    const to = nameOf(task);
    const sent = str(d.sent);
    const rule = str(d.rule);
    const action = r.kind.slice("supervisor.".length);
    return {
      id: r.id,
      ts: r.ts,
      kind: "supervisor",
      from: FIRST_MATE,
      to,
      text: formatSupervisorText(why, sent, rule),
      action,
      task: to,
      why,
      ...(sent === undefined ? {} : { sent }),
      ...(rule === undefined ? {} : { rule }),
      source: "first-mate",
    };
  }
  const actorName = r.actor === undefined ? undefined : nameOf(r.actor);
  const rawTasks = Array.isArray(d.tasks)
    ? d.tasks.filter((x): x is string => typeof x === "string" && x !== "")
    : [];
  const rawTask = str(d.task) ?? rawTasks[0];
  const task = rawTask === undefined ? undefined : nameOf(rawTask);
  const to =
    actorName !== undefined && actorName !== FIRST_MATE ? actorName : task;
  if (to === undefined) return null;

  let action: string;
  let why: string;
  let sent: string | undefined;

  if (r.kind === SUPERVISOR_NUDGE_KIND) {
    action = "nudge";
    const subKind = str(d.kind);
    if (subKind === "unblocked") {
      why = task !== undefined ? `${task} is unblocked` : "task is unblocked";
    } else if (subKind === "new_task") {
      why =
        rawTasks.length > 0
          ? `new task ${rawTasks.join(", ")}`
          : "new task assigned";
    } else if (subKind === "ready_work") {
      why =
        rawTasks.length > 0
          ? `idle with ready work ${rawTasks.join(", ")}`
          : "idle with ready work";
    } else if (subKind === "owner_nudge") {
      why =
        task !== undefined
          ? `task update on ${task}`
          : "task update from owner";
      sent = str(d.text);
    } else if (subKind === "chat_nudge") {
      const chatWhy = str(d.why);
      why =
        chatWhy !== undefined ? `${chatWhy} chat message` : "new chat message";
    } else {
      why = str(d.why) ?? subKind ?? "nudged agent";
    }
  } else if (r.kind === SUPERVISOR_RESTART_KIND) {
    action = "restart";
    const rawReason = str(d.reason);
    const reasonLabel =
      rawReason === "human-message"
        ? "unanswered human message"
        : rawReason === "open-tasks"
          ? "open tasks"
          : (rawReason ?? "stopped agent");
    const attempt = typeof d.attempt === "number" ? d.attempt : undefined;
    const maxRestarts =
      typeof d.maxRestarts === "number" ? d.maxRestarts : undefined;
    const attemptPart =
      attempt !== undefined
        ? maxRestarts !== undefined
          ? ` (attempt ${attempt}/${maxRestarts})`
          : ` (attempt ${attempt})`
        : "";
    why = `${reasonLabel}${attemptPart}`;
  } else if (r.kind === SUPERVISOR_GAVE_UP_KIND) {
    action = "gave_up";
    const restarts = typeof d.restarts === "number" ? d.restarts : undefined;
    why =
      str(d.line) ??
      (restarts !== undefined
        ? `paused auto-restart after ${restarts} restarts`
        : "paused auto-restart");
  } else if (r.kind === SUPERVISOR_STUCK_KIND) {
    action = "stuck";
    const stage = str(d.stage);
    const mins =
      typeof d.quietMinutes === "number" ? d.quietMinutes : undefined;
    why =
      stage !== undefined && stage !== "asked"
        ? (str(d.line) ??
          (mins !== undefined
            ? `escalated as stuck after ${mins} min quiet`
            : "escalated as stuck"))
        : mins !== undefined
          ? `asked if stuck (${mins} min quiet)`
          : "asked if stuck";
  } else if (r.kind === SUPERVISOR_LIMIT_HOLD_KIND) {
    action = "limit_hold";
    const provider = str(d.provider);
    const leftPct = typeof d.leftPct === "number" ? d.leftPct : undefined;
    why =
      str(d.line) ??
      (provider !== undefined
        ? `${provider} limit low${leftPct !== undefined ? ` (${leftPct}% left)` : ""}; auto-restart on hold`
        : "provider limit low; auto-restart on hold");
  } else if (r.kind === SUPERVISOR_LEASE_KIND) {
    action = "lease";
    const leaseAction = str(d.action);
    why =
      leaseAction === "released"
        ? task !== undefined
          ? `released expired claim on ${task}`
          : "released expired claim"
        : task !== undefined
          ? `claim on ${task} expired`
          : "expired claim";
  } else {
    return null;
  }

  return {
    id: r.id,
    ts: r.ts,
    kind: "supervisor",
    from: FIRST_MATE,
    to,
    text: formatSupervisorText(why, sent),
    action,
    ...(task === undefined ? {} : { task }),
    why,
    ...(sent === undefined ? {} : { sent }),
    source: "watcher",
  };
}

/** The log of one spacedock: every conversation line, oldest first, and the rank tree. */
export function readShipsLog(root: string, o: MailboxOptions = {}): ShipsLog {
  const ledger = readLedger(ledgerPath(root, o)).records;
  const captains = new Set<string>(); // ships that have a Captain who has spoken
  for (const r of ledger)
    if (r.kind === "ship.status" && r.data?.officer === "captain") {
      const ship = str(r.data.ship);
      if (ship !== undefined) captains.add(ship);
    }
  // Ships whose bridge log names a Captain count too.
  try {
    for (const id of listLoggedShips(root, o))
      if (readBridgeLog(root, id, o)?.commanding_officer.rank === "captain")
        captains.add(id);
  } catch {
    // no bridge logs here
  }
  // A Task's Ship is where the plan has it: one that was moved keeps its id. The id says it only for a Task the plan
  // no longer has.
  let plan: Plan | undefined;
  try {
    plan = readPlan(root, o);
  } catch {
    // a plan that cannot be read stops no log
  }
  const items = new Map(plan?.items.map((i) => [i.id, i]));
  const shipOf = (task: string): string =>
    items.get(task)?.parent ?? task.split(".").slice(0, -1).join(".");
  const parentOf = (name: string): string | null => {
    switch (agentRank(name)) {
      case "fleet-admiral":
        return null;
      case "first-mate":
        return ADMIRAL;
      case "commander": {
        const cap = `captain-${shipOf(name)}`;
        return captains.has(shipOf(name)) ? cap : FIRST_MATE;
      }
      case "fighter":
        return name.split(".").slice(0, -1).join(".");
      default:
        return FIRST_MATE;
    }
  };

  const entries: LogEntry[] = [];
  const push = (e: LogEntry) => entries.push(e);
  for (const r of ledger as LedgerRecord[]) {
    const d = r.data ?? {};
    if (r.kind === "message.say") {
      const from = str(d.from) ?? r.actor;
      const to = str(d.to);
      const text = str(d.text);
      if (from === undefined || to === undefined || text === undefined)
        continue;
      push({
        id: r.id,
        ts: r.ts,
        kind: "say",
        from: nameOf(from),
        to: nameOf(to),
        text,
      });
    } else if (r.kind === "ship.report") {
      const actor = r.actor === undefined ? undefined : nameOf(r.actor);
      const line = str(d.line);
      if (actor === undefined || line === undefined) continue;
      push({
        id: r.id,
        ts: r.ts,
        kind: "report",
        from: actor,
        to: parentOf(actor) ?? ADMIRAL,
        text: line,
        state: d.unknown === true ? "unknown" : str(d.state),
      });
    } else if (r.kind === QUESTION_UP_KIND) {
      const from = str(d.from);
      const to = str(d.to);
      const line = str(d.line);
      if (from === undefined || to === undefined || line === undefined)
        continue;
      push({
        id: r.id,
        ts: r.ts,
        kind: "report",
        from: nameOf(from),
        to: nameOf(to),
        text: line,
        state: str(d.state),
      });
    } else if (r.kind === "ship.status") {
      const line = str(d.line);
      const ship = str(d.ship);
      if (line === undefined) continue;
      const from =
        d.officer === "captain" && ship !== undefined
          ? `captain-${ship}`
          : nameOf(r.actor ?? "");
      push({
        id: r.id,
        ts: r.ts,
        kind: "status",
        from,
        to: FIRST_MATE,
        text: line,
        state: str(d.state),
      });
    } else if (r.kind.startsWith("supervisor.")) {
      const sup = supervisorEntryFromLedger(r);
      if (sup !== null) push(sup);
    }
  }
  // Orders: the steering inbox, pending and handled. The owner's own replies are already a
  // `message.say`, so an inbox file the owner wrote is not shown a second time.
  for (const task of inboxTasks(root, o)) {
    let msgs: ReturnType<typeof inboxHistory> = [];
    try {
      msgs = inboxHistory(root, task, o);
    } catch {
      continue;
    }
    for (const m of msgs) {
      const from = nameOf(m.from);
      if (from === ADMIRAL) continue;
      push({
        id: `inbox:${task}:${m.num}`,
        ts: m.sent,
        kind: "order",
        from,
        to: nameOf(task),
        text: m.line,
        handled: m.handled === true,
      });
    }
  }
  entries.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  const names = new Set<string>([ADMIRAL]);
  for (const e of entries) {
    names.add(e.from);
    names.add(e.to);
  }
  for (const n of [...names]) {
    if (agentRank(n) === "commander" && captains.has(shipOf(n)))
      names.add(`captain-${shipOf(n)}`);
    if (agentRank(n) !== "fleet-admiral" && parentOf(n) === FIRST_MATE)
      names.add(FIRST_MATE);
    if (agentRank(n) === "captain") names.add(FIRST_MATE);
  }
  const nodes: RankNode[] = [...names].map((id) => {
    const mine = entries.filter((e) => e.from === id || e.to === id);
    const last = mine.at(-1)?.ts;
    const rank = agentRank(id);
    return {
      id,
      rank,
      label: RANK_LABEL[rank],
      parent: parentOf(id),
      count: mine.length,
      ...(last === undefined ? {} : { last }),
    };
  });
  // A node whose parent is not in the tree (an empty level) hangs from the next one up.
  const have = new Set(nodes.map((n) => n.id));
  for (const n of nodes)
    while (n.parent !== null && !have.has(n.parent))
      n.parent = parentOf(n.parent);
  const order: Rank[] = [
    "fleet-admiral",
    "first-mate",
    "captain",
    "commander",
    "fighter",
    "agent",
  ];
  nodes.sort(
    (a, b) =>
      order.indexOf(a.rank) - order.indexOf(b.rank) || a.id.localeCompare(b.id),
  );
  return { nodes, entries };
}

/** The log of every registered spacedock that exists on this machine, in one read. */
export function readAllShipsLogs(
  o: MailboxOptions & { fleetHome?: string } = {},
): FleetShipsLog {
  const spacedocks: SpacedockShipsLog[] = [];
  for (const sd of listSpacedocks({ home: o.home, fleetHome: o.fleetHome })) {
    if (!sd.exists) continue;
    try {
      const log = readShipsLog(sd.path, o);
      spacedocks.push({ spacedock: sd.name, path: sd.path, ...log });
    } catch {
      // A spacedock whose ledger cannot be read does not hide the rest of the fleet.
    }
  }
  return { spacedocks };
}

export interface OwnerSendOptions extends MailboxOptions {
  /** How to reach herdr-core to type into the agent; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
  /** The environment a proof window is told by (tests); this program's own by default. */
  env?: Record<string, string | undefined>;
}

/**
 * The Fleet Admiral answers or addresses an agent. The words are a `message.say` from the
 * admiral, so they show in the log and in the agent's mailbox; for a Commander they are also
 * put in its steering inbox and typed into its terminal, the way `fleetctl inbox send` does.
 * Any other recipient is reached by the watcher, which nudges the agent a message is for.
 */
export async function ownerSend(
  root: string,
  to: string,
  text: string,
  o: OwnerSendOptions = {},
): Promise<{ id: string; told: string }> {
  const name = nameOf(to);
  checkAgent(name, "recipient");
  checkText(text);
  const by = ownerSpeaker(ADMIRAL, root, o.env);
  const m = await say(root, by, name, text, o);
  if (agentRank(name) !== "commander")
    return {
      id: m.id,
      told: `logged for ${name}; the watcher nudges the agent it is for`,
    };
  const platform = o.platform ?? (process.platform as Platform);
  const sent = await sendInbox(root, name, text, { ...o, from: by });
  const told = await tellAgent(
    root,
    name,
    sent.num,
    text,
    o.core ?? defaultCore,
    platform,
    by === ADMIRAL ? "Fleet Admiral" : by,
  );
  return { id: m.id, told };
}

// ---------------------------------------------------------------------------
// Command line

export const SHIPSLOG_USAGE = [
  "Usage: fleetctl shipslog [--json] [--all | --root <path>]",
  "       fleetctl shipslog send <to> <text> [--root <path>]",
];

export interface ShipsLogCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
  platform?: Platform;
  core?: () => Promise<InboxCore>;
}

const SUPERVISOR_ACTION_VERB: Record<string, string> = {
  checked: "checked",
  nudged: "nudged",
  retried: "retried",
  left_for_owner: "left for owner",
  skipped: "skipped",
  restart: "restarted",
  nudge: "nudged",
  gave_up: "gave up on",
  stuck: "flagged stuck",
  limit_hold: "held on limit",
  lease: "checked claim on",
};

function lineOf(e: LogEntry): string {
  const t = e.ts.slice(11, 16);
  const mark =
    e.kind === "supervisor"
      ? (SUPERVISOR_ACTION_VERB[e.action ?? ""] ?? "noted")
      : e.kind === "report" || e.kind === "status"
        ? "reports"
        : e.kind === "order"
          ? "orders"
          : "says";
  return `${t}  ${e.from} ${mark} ${e.to}: ${e.text.replace(/\s+/g, " ")}`;
}

/** Run `shipslog`; returns the exit code. */
export async function runShipsLogCommand(
  args: string[],
  o: ShipsLogCommandOptions,
): Promise<number> {
  try {
    let json = false;
    let all = false;
    let rootArg = ".";
    let rootSet = false;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--json") json = true;
      else if (a === "--all") all = true;
      else if (a === "--root") {
        const v = args[++i];
        if (v === undefined || v.startsWith("--"))
          throw new MailboxError("--root needs a value");
        rootArg = v;
        rootSet = true;
      } else if (a.startsWith("--"))
        throw new MailboxError(`unknown option ${a}`);
      else pos.push(a);
    }
    const platform = o.platform ?? (process.platform as Platform);
    const opts: MailboxOptions = { platform, home: o.home };
    if (all) {
      if (pos.length !== 0) throw new MailboxError(SHIPSLOG_USAGE[0] as string);
      if (rootSet)
        throw new MailboxError("--all and --root cannot be used together");
      const logs = readAllShipsLogs({ ...opts, fleetHome: o.fleetHome });
      if (json) o.out(JSON.stringify(logs));
      else {
        const flat = logs.spacedocks
          .flatMap((sd) =>
            sd.entries.map((e) => ({ spacedock: sd.spacedock, e })),
          )
          .sort((a, b) => (a.e.ts < b.e.ts ? -1 : a.e.ts > b.e.ts ? 1 : 0));
        if (flat.length === 0) o.out("the log is empty");
        else
          for (const { spacedock, e } of flat)
            o.out(`[${spacedock}] ${lineOf(e)}`);
      }
      return 0;
    }
    let root: string;
    try {
      root = findSpacedockRoot(rootArg, opts);
    } catch (e) {
      if (e instanceof PlanError) throw new MailboxError(e.message);
      throw e;
    }
    if (pos[0] === "send") {
      if (pos.length !== 3) throw new MailboxError(SHIPSLOG_USAGE[1] as string);
      const r = await ownerSend(root, pos[1] as string, pos[2] as string, {
        ...opts,
        core: o.core,
      });
      o.out(`sent; ${r.told}`);
      return 0;
    }
    if (pos.length !== 0) throw new MailboxError(SHIPSLOG_USAGE[0] as string);
    const log = readShipsLog(root, opts);
    if (json) o.out(JSON.stringify(log, null, 2));
    else if (log.entries.length === 0) o.out("the log is empty");
    else for (const e of log.entries) o.out(lineOf(e));
    return 0;
  } catch (e) {
    if (e instanceof MailboxError || e instanceof LedgerError) {
      o.err(`fleetctl shipslog: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
