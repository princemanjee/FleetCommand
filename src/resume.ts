// Resume a lost Commander into its own conversation (task P16.SS1.SH1.T3).
//
// `fleetctl resume <task>` and `fleetctl recover --resume` start the Task's program again in a new
// terminal, in its isolated copy, with the labels, model route and key its dispatch gave it. When the
// recovery preflight (src/session-preflight.ts) says the native session is ready, the program is
// started into that session (`claude --resume <id>`, `codex resume <id>`, `opencode run --session
// <id>`), so the Commander keeps its earlier conversation. Otherwise, or when resuming fails, it falls
// back to today's path: a fresh launch with handoff text that says why it was not resumed.
//
// An inbox message that was typed before the stop but not completed (its last receipt is
// `inbox.delivered`) is never typed again: the restart message names it by number only, and the inbox
// pass never types a delivered or claimed message twice (src/inbox.ts).
//
// Both launches carry the dispatch's own limits (effort, tools, MCP servers, settings, skills) and
// permission mode, from its ledger record (task P30.SS1.SH1.T30): a resume never gives an agent more
// access than its dispatch did.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  AdapterError,
  agentMissingHere,
  closeAgent,
  closeIfAgentMissing,
  harnessLimits,
  type LaunchDeps,
  type Launched,
  type LaunchOptions,
  launchAgent,
  probeProgram,
  type SessionFind,
  type ShipClass,
  shipClassNamed,
} from "./adapters.ts";
import { loadTemplates, toAgentTemplate } from "./agent-templates.ts";
import { agentsInWindow } from "./agent-window.ts";
import {
  type BerthBoundary,
  berthBoundary,
  readSandboxSetting,
  sandboxUnavailable,
} from "./berth-sandbox.ts";
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import {
  askMcpServer,
  commanderLabels,
  DISPATCH_EVENT,
  givenServers,
  herdrTabOf,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  terminalNameOf,
} from "./dispatch.ts";
import { FLEET_HOME_ENV, getFleetHome, thisSector } from "./fleet-home.ts";
import {
  globalInstructionsOff,
  type HarnessLimits,
  type LimitsLaunch,
  withLimitsEnv,
  writeLimitsFiles,
} from "./harness-limits.ts";
import type { HcClient } from "./herdr/client.ts";
import { AUTOMATIC_PREFIX, sessionRefusal } from "./herdr/held.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { inboxView } from "./inbox.ts";
import { installInboxHook } from "./inbox-hook.ts";
import type { RoutingResolver } from "./launch-route.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { LOCAL_RUN_EVENT } from "./local-route.ts";
import {
  type FindOptions,
  planSession,
  SESSION_EVENT,
  waitForSession,
} from "./native-session.ts";
import type { Platform } from "./paths.ts";
import { findRepoRoot } from "./plan-store.ts";
import { REA_MCP_SERVER } from "./rea.ts";
import {
  type FullPackSource,
  launchFullPack,
  launchRuleCard,
  type RuleCardSource,
} from "./rule-cards.ts";
import {
  dispatchSession,
  type PreflightDeps,
  preflightSession,
  type SessionPreflight,
} from "./session-preflight.ts";
import { taskHistory } from "./teardown.ts";

/** The ledger record of a resume or of its fallback launch. */
export const RESUME_EVENT = "ship.resume";

/** `ship.teleport` (src/teleport.ts), named here so resume need not import teleport. */
const TELEPORT_EVENT_KIND = "ship.teleport";

export class ResumeError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
  }
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function sameTaskOn(platform: Platform) {
  return (a: unknown, b: string): boolean =>
    typeof a === "string" &&
    (platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase());
}

/** The Task's latest dispatch and the records after it, or null when it was never dispatched. */
export function lastDispatch(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform,
): { dispatch: LedgerRecord; index: number; after: LedgerRecord[] } | null {
  const same = sameTaskOn(platform);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind === DISPATCH_EVENT && same(r.data?.task, task))
      return { dispatch: r, index: i, after: records.slice(i + 1) };
  }
  return null;
}

/**
 * The recovery preflight of a Task's native session, from the ledger's records: the session
 * recorded after its latest dispatch. Reads only. `unavailable` when nothing was dispatched.
 */
export function taskPreflight(
  records: readonly LedgerRecord[],
  task: string,
  deps: PreflightDeps & { platform?: Platform } = {},
): SessionPreflight {
  const platform = deps.platform ?? (process.platform as Platform);
  const last = lastDispatch(records, task, platform);
  return preflightSession(
    last === null
      ? null
      : dispatchSession(records, last.index, task, sameTaskOn(platform)),
    deps,
  );
}

/** Whether the dispatch ran on a local model server: only a new dispatch makes its tunnel and settings again. */
export function ranOnLocalRoute(
  last: NonNullable<ReturnType<typeof lastDispatch>>,
): boolean {
  const d = last.dispatch.data ?? {};
  return (
    (typeof d.route === "string" && d.route !== "") ||
    last.after.some(
      (r) => r.kind === LOCAL_RUN_EVENT && r.data?.address === d.terminal,
    )
  );
}

/** Inbox messages typed into the Commander and not known to be completed (last receipt `delivered`). */
export function uncertainMessages(
  root: string,
  task: string,
  o: { platform?: Platform; home?: string } = {},
): number[] {
  try {
    return inboxView(root, task, o)
      .filter((m) => m.state === "delivered")
      .map((m) => m.num);
  } catch {
    return [];
  }
}

/** The words that name uncertain messages without typing them again; empty when there are none. */
export function uncertainNote(task: string, nums: readonly number[]): string {
  if (nums.length === 0) return "";
  const list = nums.map((n) => String(n).padStart(4, "0")).join(", ");
  const one = nums.length === 1;
  return ` Inbox message${one ? "" : "s"} ${list} reached you before the stop and ${one ? "is" : "are"} not known to be finished; ${one ? "it is" : "they are"} not typed again: if you had not finished ${one ? "it" : "them"}, read ${one ? "it" : "them"} with fleetctl inbox list ${task}.`;
}

/** The first message a resumed Commander gets: its conversation is already there. */
export function resumeMessage(
  task: string,
  uncertain: readonly number[],
): string {
  return `Your terminal stopped and you were resumed into your own conversation. Carry on with Task ${task} from where you left off, commit your work and report with fleetctl report.${uncertainNote(task, uncertain)}`;
}

/** The first message of the fallback: a fresh launch that says why it was not resumed. */
export function freshMessage(
  task: string,
  reason: string,
  uncertain: readonly number[],
  handoff = "",
): string {
  return `You were restarted because you still have open task ${task}; your earlier conversation was not resumed (${reason}). Continue the task that is In Progress and report with fleetctl report.${uncertainNote(task, uncertain)}${handoff}`;
}

/**
 * The arguments that start `cls` into session `id`, after the class's own arguments: a leading
 * word the class's arguments already start with is not given twice (OpenCode's `run`).
 */
export function resumeLaunchArgs(cls: ShipClass, id: string): string[] {
  if (cls.resume === undefined)
    throw new ResumeError("no_resume", `${cls.name} has no resume entry`);
  const args = cls.resume.resumeArgs(id);
  let i = 0;
  while (i < args.length && i < cls.args.length && args[i] === cls.args[i]) i++;
  return args.slice(i);
}

function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? (v as string[])
    : undefined;
}

/**
 * The limits a dispatch gave its Commander (effort, tools, MCP servers, read-only), from its ledger
 * record. A dispatch from before they were recorded names its template, whose limits are used as
 * they are now. `unreadable` says what cannot be read: never taken for no limits (task
 * P30.SS1.SH1.T31). Neither: it was started without limits.
 */
export function limitsOfRecord(
  data: Record<string, unknown>,
  o: { repoRoot: string; home?: string; platform?: Platform },
): { limits?: HarnessLimits; unreadable?: string } {
  const l = data.limits;
  if (l !== undefined) {
    const bad = { unreadable: "the limits in its dispatch record" };
    if (typeof l !== "object" || l === null || Array.isArray(l)) return bad;
    const r = l as Record<string, unknown>;
    const tools = strings(r.tools);
    const mcp = strings(r.mcp);
    if (
      (r.tools !== undefined && tools === undefined) ||
      (r.mcp !== undefined && mcp === undefined) ||
      (r.effort !== undefined && typeof r.effort !== "string") ||
      (r.read_only !== undefined && typeof r.read_only !== "boolean")
    )
      return bad;
    return {
      limits: {
        ...(typeof r.effort === "string" ? { effort: r.effort } : {}),
        ...(tools === undefined ? {} : { tools }),
        ...(mcp === undefined ? {} : { mcp }),
        ...(typeof r.read_only === "boolean" ? { readOnly: r.read_only } : {}),
      },
    };
  }
  if (typeof data.template !== "string") return {};
  const found = loadTemplates(o).find((t) => t.slug === data.template);
  if (found?.table === undefined)
    return { unreadable: `its agent template ${data.template}` };
  const t = toAgentTemplate(found);
  return {
    limits: {
      effort: t.effort,
      tools: t.tools.allow,
      mcp: t.tools.mcp,
      readOnly: t.tools.read_only,
    },
  };
}

export interface ResumeInput {
  task: string;
  /** A folder inside the spacedock's repository. */
  repo: string;
  /** Handoff text added to a fresh launch's message (the terminal's last lines), or how to read it. */
  handoff?: string | ((spacedock: string, task: string) => string);
  /** Never fall back to a fresh launch: refuse instead (`recover --resume` on a session not ready). */
  resumeOnly?: boolean;
  /**
   * Refuse a fresh launch when the dispatch's permission mode is not known, instead of letting the
   * program pick one: the watcher's restarts, which nobody sees start (task P30.SS1.SH1.T31).
   */
  knownMode?: boolean;
  /** Who asked, for the ledger record: `owner` (the command), `supervisor` or `wake` (a message to an asleep Task). */
  by?: string;
  /** The first message when resumed into its own conversation; default `resumeMessage`. */
  message?: (task: string, uncertain: readonly number[]) => string;
  /** Resumed into its own conversation with no first message: the owner speaks first (a rewind, src/rewind.ts). */
  quiet?: boolean;
  readyTimeoutMs?: number;
}

export interface ResumeDeps {
  /** Finds the rule card a fresh start sends again (src/rule-cards.ts); default: this machine's fleet home. */
  ruleCard?: RuleCardSource;
  /** Finds the whole rule pack for a templated agent with no card; default: this machine's fleet home. */
  fullPack?: FullPackSource;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  machine?: string;
  /** Routes the Commander through StarFleet Command again, with the same key; omit when there is none. */
  routing?: RoutingResolver;
  /** How the native session is checked; tests pass fakes. */
  preflight?: Pick<PreflightDeps, "machine" | "run">;
  classes?: readonly ShipClass[];
  /** Starts the program; default `launchAgent`. Tests pass a fake that records its arguments. */
  launch?: (
    client: Pick<HcClient, "call">,
    cls: ShipClass,
    opts: LaunchOptions,
    deps?: LaunchDeps,
  ) => Promise<Launched>;
  launchDeps?: LaunchDeps;
  /** The Berth sandbox: the fleet home whose setting is read and how the boundary is worked out. */
  sandbox?: { fleetHome?: string; boundary?: typeof berthBoundary };
  makeSession?: () => string;
  findSession?: (
    find: SessionFind,
    o: FindOptions,
    opts: { sleep?: (ms: number) => Promise<void>; now?: () => number },
  ) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface Resumed {
  task: string;
  /** `resume`: into its own conversation; `fresh`: today's path, a new conversation with handoff text. */
  how: "resume" | "fresh";
  /** Why it was not resumed; null when it was. */
  reason: string | null;
  /** The preflight the choice was made on. */
  preflight: SessionPreflight;
  /** The session the program now runs in, when known. */
  session: string | null;
  address: string;
  name: string;
  class: string;
  berth: string;
  labels: Record<string, string>;
  /** Inbox messages delivered and not completed: named, never typed again. */
  uncertain: number[];
  /** The message the program was given first. */
  message: string;
  event: string;
  warnings: string[];
}

/**
 * Start a lost Commander again: into its native session when the preflight says ready, else (or
 * when that fails) a fresh launch with handoff text and the reason. Refuses a Task that was never
 * dispatched, was torn down, still has a live Commander, has lost its isolated copy, or ran on a
 * local route.
 */
export async function resumeTask(
  client: Pick<HcClient, "call">,
  input: ResumeInput,
  deps: ResumeDeps = {},
): Promise<Resumed> {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const warnings: string[] = [];
  let root: string;
  try {
    root = findRepoRoot(input.repo, popts);
  } catch (e) {
    throw new ResumeError("repo", problem(e));
  }
  const records = existsSync(ledgerPath(root, deps.ledger ?? popts))
    ? readLedger(ledgerPath(root, deps.ledger ?? popts)).records
    : [];
  const history = taskHistory(records, input.task, platform);
  const last = lastDispatch(records, input.task, platform);
  if (last === null || history.dispatch === null)
    throw new ResumeError(
      "not_dispatched",
      `${input.task} was never dispatched here: dispatch it with fleetctl dispatch ${input.task}`,
    );
  if (history.tornDown)
    throw new ResumeError(
      "torn_down",
      `${input.task} was torn down: dispatch it again with fleetctl dispatch ${input.task}`,
    );
  const task = String(last.dispatch.data?.task ?? input.task);
  // A Task teleported to another Sector runs there: never start it here too (P16.SS3.SH1.T1).
  for (let i = last.after.length - 1; i >= 0; i--) {
    const r = last.after[i] as LedgerRecord;
    if (
      r.kind === TELEPORT_EVENT_KIND &&
      r.data?.stage === "done" &&
      sameTaskOn(platform)(r.data?.task, task)
    )
      throw new ResumeError(
        "teleported",
        `${task} was teleported to ${String(r.data.to ?? "another Sector")}: resume it there`,
      );
  }
  const d = last.dispatch.data ?? {};
  const str = (v: unknown): string | null =>
    typeof v === "string" && v !== "" ? v : null;
  const className = str(d.class) ?? "claude-code";
  const cls = shipClassNamed(className, deps.classes);
  if (cls === undefined)
    throw new ResumeError(
      "class",
      `${task} ran as ${className}, which this build has no adapter for`,
    );
  const berth = str(d.berth);
  if (berth === null || !existsSync(berth))
    throw new ResumeError(
      "no_berth",
      `${task}'s isolated copy ${berth ?? "(not recorded)"} is gone: tear it down and dispatch it again`,
    );
  // A run on a local model server needs its tunnel and settings made again: dispatch does that.
  if (ranOnLocalRoute(last))
    throw new ResumeError(
      "local_route",
      `${task} ran on a local model route, which resume does not start again: tear it down and dispatch it again`,
    );
  const spacedock = str(d.spacedock) ?? "";
  const ship = str(d.ship);
  const kind = d.kind === "scout" ? "scout" : "build";
  const space = str(d.space) ?? spacedock;
  const tab = str(d.tab) ?? herdrTabOf(spacedock, task);
  const name = str(d.name) ?? terminalNameOf(task);

  // One live Commander per Task; a finished terminal that holds the name is removed first, and so
  // is one that lost its agent and holds only a shell (task P30.SS1.SH1.T25).
  const listed = await client.call("terminal.list", { all: true });
  const mine = listed.terminals.filter(
    (t) =>
      t.labels?.[LABEL_TASK] === task &&
      (spacedock === "" || t.labels?.[LABEL_SPACEDOCK] === spacedock),
  );
  const live = mine.filter(
    (t) => t.state !== "finished" && !agentMissingHere(t),
  );
  if (live.length > 0)
    throw new ResumeError(
      "already_running",
      `${task} already has a live Commander (${live.map((t) => t.address).join(", ")}); close it with fleetctl agent close first`,
    );
  for (const t of listed.terminals)
    if (t.state === "finished" && (t.name === name || mine.includes(t)))
      await createTerminalOps(client)
        .remove(t.address)
        .catch(() => undefined);
    else if (mine.includes(t) && agentMissingHere(t))
      await closeIfAgentMissing(client, t.address).catch(() => undefined);

  const rec = dispatchSession(records, last.index, task, sameTaskOn(platform));
  const preflight = preflightSession(rec, {
    home: deps.home,
    ...deps.preflight,
    ...(deps.classes === undefined ? {} : { classes: deps.classes }),
  });
  const uncertain = uncertainMessages(root, task, popts);
  const model = rec?.model ?? str(d.model) ?? undefined;

  // The same limits as the dispatch: its template's effort, tools, MCP servers, settings and skills
  // (task P30.SS1.SH1.T30). A template that cannot be read any more is a refusal, never more access.
  const skills = strings(d.skills) ?? [];
  const rea = d.rea === true;
  // Whether the conversation has the rule card, or the whole pack, from its brief or a later resume.
  let hadCard = d.rule_card === true;
  for (const r of last.after)
    if (r.kind === RESUME_EVENT && sameTaskOn(platform)(r.data?.task, task))
      if (r.data?.rule_card === true) hadCard = true;
      else if (r.data?.how === "fresh") hadCard = false;
  let templated = false;
  /** The launch's limits with the rule card's settings on or off; with no template, only those. */
  const limitsWith = (card: boolean): LimitsLaunch | undefined => {
    const was = limitsOfRecord(d, {
      repoRoot: root,
      platform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
    });
    if (was.unreadable !== undefined)
      throw new Error(`${was.unreadable} cannot be read`);
    templated = was.limits !== undefined;
    if (was.limits === undefined)
      return card ? globalInstructionsOff(cls.name, { platform }) : undefined;
    const l = harnessLimits(cls, was.limits, {
      ...(model === undefined ? {} : { model }),
      berth,
      platform,
      skills,
      probe: deps.launchDeps?.probe ?? probeProgram,
      ruleCard: card,
      given: givenServers(cls, rea),
    });
    writeLimitsFiles(l);
    return l;
  };
  let launchLimits: LimitsLaunch | undefined;
  // What a conversation gets when it has no rules and none can be sent: the global instructions on.
  let plainLimits: LimitsLaunch | undefined;
  let cardLimits: LimitsLaunch | undefined;
  // The card as it is now; a templated agent with none gets the whole pack (task P29.SS5.SH1.T2).
  let rules: string[] | null = null;
  try {
    plainLimits = limitsWith(false);
    if (hadCard || templated) {
      rules = (deps.ruleCard ?? ((rank) => launchRuleCard(rank)))("commander");
      if (rules === null && templated)
        rules = (deps.fullPack ?? (() => launchFullPack("commander")))();
      cardLimits = limitsWith(true);
    }
    // A quiet resume types nothing, so rules the conversation has not had cannot be sent with it.
    launchLimits =
      hadCard || (rules !== null && input.quiet !== true)
        ? cardLimits
        : plainLimits;
  } catch (e) {
    throw new ResumeError(
      "limits",
      `${task}'s limits could not be set up again: ${problem(e)}`,
    );
  }
  const askModel = launchLimits?.model ?? model;

  // The same permission mode as the dispatch, from its record or, for an older one, the session file.
  const modeOf = cls.resume?.mode;
  let modeUnknown = false;
  let modeArgs: string[] = [];
  if (modeOf !== undefined) {
    const transcripts = cls.transcripts?.({
      home: deps.home ?? homedir(),
      cwd: berth,
      platform,
    });
    const mode =
      str(d.permission_mode) ??
      (rec === null || transcripts === undefined
        ? null
        : modeOf.recorded(join(transcripts.dir, `${rec.session}.jsonl`)));
    modeUnknown = mode === null;
    modeArgs = mode === null ? [] : modeOf.args(mode);
    if (modeArgs.length === 0)
      warnings.push(
        mode === null
          ? `the permission mode ${task} was dispatched in is not known: ${cls.name} picks it`
          : `${task} was dispatched in ${mode} mode, which a resume does not ask for: ${cls.name} picks the mode from its settings`,
      );
  }
  /** The arguments both launches below end with, for the limits a launch gets. */
  const sameArgsOf = (l: LimitsLaunch | undefined): string[] => [
    ...modeArgs,
    ...(rea ? (cls.mcpServer?.(REA_MCP_SERVER) ?? []) : []),
    ...(l?.extraArgs ?? []),
  ];
  const sameArgs = sameArgsOf(launchLimits);

  // The same route and key as the dispatch: the route's key is the Ship's and rank's, or the Task's own.
  let routed: Awaited<ReturnType<RoutingResolver>> | undefined;
  try {
    routed = await deps.routing?.({
      cls,
      rank: "commander",
      ship,
      task,
      berth,
      ...(askModel === undefined ? {} : { model: askModel }),
    });
  } catch (e) {
    throw new ResumeError(
      "route",
      `${task}'s model route could not be set up again: ${problem(e)}`,
    );
  }
  const runModel = routed?.model ?? askModel;

  let sandbox: BerthBoundary | undefined;
  if (
    readSandboxSetting({
      platform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
      ...(deps.sandbox?.fleetHome === undefined
        ? {}
        : { fleetHome: deps.sandbox.fleetHome }),
    }) === "on"
  ) {
    const why = sandboxUnavailable(platform);
    if (why !== null)
      throw new ResumeError("sandbox", `the Berth sandbox is on but ${why}`);
    sandbox = (deps.sandbox?.boundary ?? berthBoundary)({
      berth,
      repo: root,
      className: cls.name,
      platform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
    });
  }

  /** The launch's environment, for the limits it gets. */
  const envOf = (l: LimitsLaunch | undefined): Record<string, string> =>
    withLimitsEnv(
      {
        [FLEET_HOME_ENV]: getFleetHome(),
        [COMMANDER_ENV]: task,
        ...routed?.env,
      },
      l,
    );

  // An isolated copy dispatched before the inbox hook gets it now (task P30.SS1.SH1.T83).
  try {
    installInboxHook({ berth, repo: root, task, harness: cls.name });
  } catch (e) {
    warnings.push(`inbox hook not installed: ${problem(e)}`);
  }

  const base: LaunchOptions = {
    cwd: berth,
    name,
    env: envOf(launchLimits),
    // The ask tool, as at dispatch: the limits turn off every server not given on the launch.
    mcpServers: [askMcpServer()],
    labels: {
      ...commanderLabels({
        task,
        ship,
        spacedock,
        kind,
        space,
        tab,
        // Headless unless the owner set agents_in_window (task P10.SS1.SH1.T171).
        show: agentsInWindow(),
      }),
      ...routed?.labels,
    },
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(input.readyTimeoutMs === undefined
      ? {}
      : { readyTimeoutMs: input.readyTimeoutMs }),
  };
  const launch = deps.launch ?? launchAgent;
  const launchDeps: LaunchDeps = {
    sleep: deps.sleep,
    now: deps.now,
    ...deps.launchDeps,
  };
  const closeLeftovers = async (): Promise<void> => {
    try {
      const left = await client.call("terminal.list", {
        labels: {
          [LABEL_TASK]: task,
          ...(spacedock === "" ? {} : { [LABEL_SPACEDOCK]: spacedock }),
        },
      });
      for (const t of left.terminals)
        await closeAgent(client, t.address).catch(() => undefined);
    } catch {
      // nothing to close, or the core is gone: the fallback says what fails next
    }
  };

  let how: "resume" | "fresh" = "fresh";
  let reason: string | null = null;
  let launched: Launched | undefined;
  let session: string | null = null;
  let message = "";
  let sentRules = false;

  // A first message must not read as leave to do what the safety check refused (task P30.SS2.SH5.T19).
  const standing =
    sessionRefusal(berth, deps.home)?.refused === undefined
      ? ""
      : `${AUTOMATIC_PREFIX}Your last step before the stop was refused by the safety check. That refusal stands: do not try that step again by any route; report it with fleetctl report blocked and wait.\n\n`;

  if (preflight.status === "ready" && preflight.id !== null) {
    message =
      input.quiet === true
        ? ""
        : standing === ""
          ? (input.message ?? resumeMessage)(task, uncertain)
          : `${standing}${uncertainNote(task, uncertain).trim()}`.trim();
    // A templated conversation from before its brief carried the rules gets them now.
    if (!hadCard && rules !== null && input.quiet !== true) {
      message = `${message}\n\n${rules.join("\n")}`;
      sentRules = true;
    }
    try {
      launched = await launch(
        client,
        cls,
        {
          ...base,
          ...(input.quiet === true ? {} : { message }),
          extraArgs: [
            ...resumeLaunchArgs(cls, preflight.id),
            ...(runModel === undefined ? [] : [cls.modelFlag, runModel]),
            ...(routed?.extraArgs ?? []),
            ...sameArgs,
          ],
        },
        launchDeps,
      );
      how = "resume";
      session = preflight.id;
    } catch (e) {
      reason = `resuming session ${preflight.id} failed: ${problem(e)}`;
      await closeLeftovers();
    }
  } else
    reason = `its native session is ${preflight.status}: ${preflight.detail}`;

  if (launched === undefined) {
    if (input.resumeOnly === true)
      throw new ResumeError("not_ready", `${task} was not resumed: ${reason}`);
    if (input.knownMode === true && modeUnknown)
      throw new ResumeError(
        "mode",
        `${task} was not started again: ${reason}; the permission mode it was dispatched in cannot be read, so a fresh start could give it more access: start it yourself with fleetctl resume ${task}`,
      );
    // Today's path: a fresh conversation in the same isolated copy, told why.
    let handoff = "";
    try {
      handoff =
        typeof input.handoff === "function"
          ? input.handoff(spacedock, task)
          : (input.handoff ?? "");
    } catch (e) {
      warnings.push(`no handoff text: ${problem(e)}`);
    }
    message = `${standing}${freshMessage(task, reason as string, uncertain, handoff)}`;
    // A fresh conversation has lost the brief, and the rule card with it (task P29.SS5.SH1.T1): the card,
    // or the pack in its place, is sent with this message, and when there is neither now, the global
    // instructions stay on.
    const freshLimits = rules === null ? plainLimits : cardLimits;
    sentRules = rules !== null;
    if (rules !== null) message = `${message}\n\n${rules.join("\n")}`;
    const plan = planSession(cls, deps.makeSession);
    const launchedAt = (deps.now ?? Date.now)();
    try {
      launched = await launch(
        client,
        cls,
        {
          ...base,
          env: envOf(freshLimits),
          message,
          ...(runModel === undefined ? {} : { model: runModel }),
          extraArgs: [
            ...(plan.kind === "fixed" ? plan.extraArgs : []),
            ...(routed?.extraArgs ?? []),
            ...sameArgsOf(freshLimits),
          ],
        },
        launchDeps,
      );
    } catch (e) {
      await closeLeftovers();
      if (e instanceof AdapterError)
        throw new ResumeError(
          e.kind,
          `${task} was not started again: ${reason}; the fresh launch failed: ${e.message}`,
        );
      throw new ResumeError(
        "launch",
        `${task} was not started again: ${reason}; the fresh launch failed: ${problem(e)}`,
      );
    }
    // The new conversation is the one a later resume goes back to.
    if (plan.kind === "none") warnings.push(plan.say);
    else if (plan.kind === "fixed") session = plan.session;
    else {
      session = await (deps.findSession ?? waitForSession)(
        plan.find,
        { cwd: berth, since: launchedAt, home: deps.home },
        { sleep: deps.sleep, now: deps.now },
      );
      if (session === null)
        warnings.push(
          `${cls.name}'s new native session was not found after launch: nothing recorded`,
        );
    }
    if (session !== null)
      try {
        await appendEvent(
          root,
          {
            kind: SESSION_EVENT,
            data: {
              task,
              class: cls.name,
              session,
              berth,
              sector: deps.machine ?? thisSector(),
              ...(model === undefined ? {} : { model }),
            },
          },
          deps.ledger ?? popts,
        );
      } catch (e) {
        warnings.push(`native session not recorded: ${problem(e)}`);
      }
  }

  let event = "";
  try {
    const r = await appendEvent(
      root,
      {
        kind: RESUME_EVENT,
        data: {
          task,
          class: cls.name,
          how,
          ...(reason === null ? {} : { reason }),
          ...(session === null ? {} : { session }),
          // Never the rules' text: only that the conversation has them.
          ...(sentRules ? { rule_card: true } : {}),
          preflight: preflight.status,
          terminal: launched.address,
          name,
          berth,
          uncertain,
          by: input.by ?? "owner",
        },
      },
      deps.ledger ?? popts,
    );
    event = r.record.id;
  } catch (e) {
    warnings.push(`resume not recorded in the ledger: ${problem(e)}`);
  }

  return {
    task,
    how,
    reason,
    preflight,
    session,
    address: launched.address,
    name,
    class: cls.name,
    berth,
    labels: base.labels ?? {},
    uncertain,
    message,
    event,
    warnings,
  };
}
