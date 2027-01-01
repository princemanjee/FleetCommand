// Fork an agent's conversation at a message into a new agent (task P21.SS3.SH1.T1, decision D2).
//
// `fleetctl fork <task> [--at <message>] [--fresh]` makes a new Ad hoc Task with its own Berth,
// whose branch starts at the source's last pushed commit (`origin/fleet/cmd/<task>`), and starts
// the source's program in it on a copy of the source's conversation:
//   - Claude Code: the source's session file is copied into the folder Claude Code keeps the new
//     Berth's sessions in, with every path of the source Berth rewritten to the new one (teleport's
//     path rewriting, src/teleport-paths.ts), then `claude --resume <source> --fork-session
//     --session-id <new> [--resume-session-at <message>]`. The copy stops at the chosen message.
//   - Codex: the source's rollout is copied, paths rewritten, under a new id, and `codex fork <copy>`
//     forks it. Codex's fork has no option to stop at a message, so `--at` is refused for it.
// Each option is checked against the installed program first. ACP programs are refused with the
// reason. `--fresh` forks the work and not the talk: same Berth start, a new conversation with the
// brief. Nothing of the source Task or its Berth is changed; its session file is only read.
//
// A ticket split while its agent works (src/task-split.ts, task P33.SS1.SH2.T3) gives each new ticket an order to start
// this way (`CopyOrder`, in its `detail`): `startPiece` runs the same fork on that ticket, which exists already, when
// dispatch starts it, and drops the order once it runs. Its first message says what the ticket is and what is not its own.
//
// The ledger gets `ship.session` for the new Task (from dispatch, with `forkOf`: the token counter's
// first reading of a forked session only sets the base) and `ship.fork { from, to, at, session }`.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { probeProgram, SHIP_CLASSES, type ShipClass } from "./adapters.ts";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import {
  type DispatchDeps,
  DispatchError,
  type Dispatched,
  type DispatchInput,
  dispatchTask,
} from "./dispatch.ts";
import type { HcClient } from "./herdr/client.ts";
import { emptyFound, recordDetail } from "./item-detail.ts";
import {
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { LOCAL_RUN_EVENT } from "./local-route.ts";
import type { Platform } from "./paths.ts";
import {
  addItem,
  findItem,
  findRepoRoot,
  type Plan,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { lastDispatch, sameTaskOn } from "./resume.ts";
import {
  dispatchSession,
  type PreflightDeps,
  preflightSession,
} from "./session-preflight.ts";
import { taskHistory } from "./teardown.ts";
import { claudeProjectFolder, rewriteSessionText } from "./teleport-paths.ts";
import { findTranscript } from "./token-readings.ts";

/** The ledger record of a fork. */
export const FORK_EVENT = "ship.fork";

export class ForkError extends Error {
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

/** The classes fork knows how to copy a conversation for. */
const FORKABLE = ["claude-code", "codex"] as const;

/** Why a class cannot be forked, or null when it can. */
export function forkRefusal(cls: ShipClass): string | null {
  if (cls.acp !== undefined)
    return `${cls.name} is an ACP program: ACP has no way to copy a conversation up to a message into a new session, so it cannot be forked`;
  if (!(FORKABLE as readonly string[]).includes(cls.name))
    return `${cls.name} has no fork: only Claude Code and Codex conversations can be forked`;
  return null;
}

/** One message of a Claude Code session a fork can stop at. */
export interface ForkPoint {
  /** The line's uuid: what `--resume-session-at` takes. */
  uuid: string;
  role: "user" | "assistant";
  /** The API message id of an assistant reply (`msg_...`), when it has one. */
  messageId: string | null;
  /** The first words of the message's text. */
  text: string;
  /** When the line was written (ISO), when the line says. */
  ts: string | null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c !== null &&
      typeof c === "object" &&
      (c as { type?: unknown }).type === "text" &&
      typeof (c as { text?: unknown }).text === "string"
        ? (c as { text: string }).text
        : "",
    )
    .filter((t) => t !== "")
    .join(" ");
}

/** The user and assistant messages of a Claude Code session, in order. */
export function forkPoints(text: string): ForkPoint[] {
  const out: ForkPoint[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let l: {
      type?: unknown;
      uuid?: unknown;
      isMeta?: unknown;
      timestamp?: unknown;
      message?: { id?: unknown; content?: unknown };
    };
    try {
      l = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      (l.type !== "user" && l.type !== "assistant") ||
      typeof l.uuid !== "string" ||
      l.isMeta === true
    )
      continue;
    out.push({
      uuid: l.uuid,
      role: l.type,
      messageId: typeof l.message?.id === "string" ? l.message.id : null,
      text: textOf(l.message?.content).replace(/\s+/g, " ").slice(0, 80),
      ts: typeof l.timestamp === "string" ? l.timestamp : null,
    });
  }
  return out;
}

/** A time (`2026-12-19T10:04:05Z`, with or without seconds, fraction or zone): what FleetView's Chat tab knows of a message. */
export const AT_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * The conversation as it stood at a time: the uuid of the last reply line with text written at or
 * before it. A reply line that only calls a tool is never chosen, so a cut there never ends on a
 * tool call left without its answer.
 */
export function pointAtTime(points: readonly ForkPoint[], at: string): string {
  const when = Date.parse(at);
  if (Number.isNaN(when))
    throw new ForkError("no_message", `${at} is not a time`);
  let hit: ForkPoint | undefined;
  for (const p of points) {
    if (p.role !== "assistant" || p.text === "" || p.ts === null) continue;
    const t = Date.parse(p.ts);
    if (!Number.isNaN(t) && t <= when) hit = p;
  }
  if (hit === undefined)
    throw new ForkError(
      "no_message",
      `the conversation has no reply at or before ${at}`,
    );
  return hit.uuid;
}

/**
 * The line uuid a Claude Code fork stops at, for `at`: an assistant reply's line uuid, its API
 * message id (`msg_...`, the last line of that reply), or a time (the last reply with text written
 * at or before it, see `pointAtTime`). Claude Code stops only at a reply, so a user message named
 * by its uuid is refused with the reply before it named.
 */
export function resolveForkPoint(text: string, at: string): string {
  const points = forkPoints(text);
  if (AT_TIME.test(at)) return pointAtTime(points, at);
  const byId = points.filter((p) => p.messageId === at);
  if (byId.length > 0) return (byId[byId.length - 1] as ForkPoint).uuid;
  const i = points.findIndex((p) => p.uuid === at);
  if (i < 0) {
    const recent = points
      .filter((p) => p.role === "assistant")
      .slice(-5)
      .map((p) => `${p.uuid} "${p.text}"`)
      .join("; ");
    throw new ForkError(
      "no_message",
      `the conversation has no message ${at}${recent === "" ? "" : `; its last replies: ${recent}`}`,
    );
  }
  const p = points[i] as ForkPoint;
  if (p.role === "assistant") return p.uuid;
  const before = points
    .slice(0, i)
    .reverse()
    .find((q) => q.role === "assistant");
  throw new ForkError(
    "user_message",
    `${at} is one of your messages; Claude Code forks at a reply, so pick the reply it answered${before === undefined ? "" : ` (${before.uuid} "${before.text}")`} or the reply after it`,
  );
}

/**
 * Checks the installed program takes every option the fork needs; returns what is missing, in
 * words, or an empty list. `probe` runs the program and returns what it printed.
 */
export function checkForkOptions(
  cls: ShipClass,
  o: { at: boolean },
  probe: (argv: string[]) => string | null = probeProgram,
): string[] {
  const missing: string[] = [];
  if (cls.name === "claude-code") {
    const help = probe([cls.program, "--help"]);
    if (help === null) return [`${cls.program} --help could not be run`];
    for (const f of ["--resume", "--fork-session", "--session-id"])
      if (!help.includes(f)) missing.push(f);
    if (o.at) {
      // A hidden option: its help line is not listed, so ask for it without its value. A version
      // that has it says its argument is missing; one that has not says it is unknown.
      const said = probe([cls.program, "--resume-session-at"]) ?? "";
      if (/unknown option/i.test(said) || !said.includes("resume-session-at"))
        missing.push("--resume-session-at");
    }
  } else if (cls.name === "codex") {
    const help = probe([cls.program, "fork", "--help"]);
    if (help === null || !/SESSION_ID/.test(help)) missing.push("fork");
  }
  return missing;
}

/** The arguments that start `cls` on a fork of `session`, before the model. */
export function forkLaunchArgs(
  cls: ShipClass,
  session: string,
  at?: string,
): string[] {
  if (cls.name === "claude-code")
    return [
      "--resume",
      session,
      "--fork-session",
      ...(at === undefined ? [] : ["--resume-session-at", at]),
    ];
  if (cls.name === "codex") return ["fork", session];
  throw new ForkError("class", forkRefusal(cls) ?? `${cls.name} has no fork`);
}

/** A session file's lines up to and including the line whose uuid is `stopAt`; all of it without one. */
export function cutAt(text: string, stopAt?: string): string {
  if (stopAt === undefined) return text;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!line.includes(stopAt)) continue;
    try {
      if ((JSON.parse(line) as { uuid?: unknown }).uuid === stopAt)
        return `${lines.slice(0, i + 1).join("\n")}\n`;
    } catch {
      // a half-written line is not the one
    }
  }
  throw new ForkError(
    "no_message",
    `the conversation has no message ${stopAt}`,
  );
}

/**
 * Copies a Claude Code session file into the folder Claude Code keeps `toBerth`'s sessions in,
 * with the source Berth's paths rewritten; returns the copy. The source file is only read.
 * With `stopAt` the copy ends at that line (by its uuid): an interactive Claude Code 2.1.334
 * ignores `--resume-session-at` (seen in the real proof: the fork quoted a later message), so the
 * conversation it resumes must itself end at the chosen message.
 */
export function copyClaudeSession(
  sourceFile: string,
  move: {
    from: string;
    to: string;
    platform: Platform;
    home: string;
    stopAt?: string;
  },
): string {
  const dir = join(
    move.home,
    ".claude",
    "projects",
    claudeProjectFolder(move.to),
  );
  mkdirSync(dir, { recursive: true });
  const target = join(dir, basename(sourceFile));
  const text = readFileSync(sourceFile, "utf8");
  writeFileSync(
    target,
    rewriteSessionText(cutAt(text, move.stopAt), {
      from: move.from,
      fromPlatform: move.platform,
      to: move.to,
      toPlatform: move.platform,
    }).text,
  );
  return target;
}

/**
 * Copies a Codex rollout under a new id beside it, with the source Berth's paths rewritten, so
 * `codex fork` starts from a conversation that names the new Berth; returns the new id.
 */
export function copyCodexRollout(
  sourceFile: string,
  session: string,
  move: { from: string; to: string; platform: Platform },
  makeId: () => string = randomUUID,
): { id: string; file: string } {
  const id = makeId();
  const text = rewriteSessionText(readFileSync(sourceFile, "utf8"), {
    from: move.from,
    fromPlatform: move.platform,
    to: move.to,
    toPlatform: move.platform,
  })
    .text.split(session)
    .join(id);
  const file = join(
    dirname(sourceFile),
    basename(sourceFile).split(session).join(id),
  );
  if (file === sourceFile)
    throw new ForkError(
      "copy",
      `the rollout ${sourceFile} does not carry its id in its name`,
    );
  writeFileSync(file, text);
  return { id, file };
}

/** The source Task's last pushed commit: `origin/fleet/cmd/<task>`, or null when never pushed. */
export function lastPushedCommit(root: string, task: string): string | null {
  const r = spawnSync(
    "git",
    [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${BERTH_BRANCH_PREFIX}${task}^{commit}`,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  const sha = (r.stdout ?? "").trim();
  return r.status === 0 && /^[0-9a-f]{7,64}$/.test(sha) ? sha : null;
}

/** The keys of a `CopyOrder` in a ticket's `detail`. */
const ORDER = {
  from: "copy_of",
  commit: "copy_commit",
  class: "copy_class",
  model: "copy_model",
  fresh: "copy_not",
} as const;

/** That a new ticket starts on a copy of the conversation of the agent on the ticket it was split from. */
export interface CopyOrder {
  /** The ticket whose agent's conversation is copied. */
  from: string;
  /** That agent's last pushed commit at the split; none when it had pushed nothing. */
  commit?: string;
  /** The program and model that agent runs on, which its copy runs on too. */
  class?: string;
  model?: string;
  /** Why the conversation cannot be copied: the ticket then starts a new one, with its brief. */
  fresh?: string;
}

/** `order` as it stands in a ticket's `detail`. */
export const orderDetail = (order: CopyOrder): Record<string, string> =>
  Object.fromEntries(
    Object.entries(ORDER).flatMap(([k, key]) => {
      const v = order[k as keyof CopyOrder];
      return v === undefined ? [] : [[key, v]];
    }),
  );

/** The order a ticket carries, or undefined when it has none or has started on it. */
export function copyOrder(
  item: Pick<PlanItem, "detail">,
): CopyOrder | undefined {
  const found = Object.fromEntries(
    Object.entries(ORDER).flatMap(([k, key]) => {
      const v = item.detail?.[key];
      return typeof v === "string" ? [[k, v]] : [];
    }),
  );
  return found.from === undefined ? undefined : (found as unknown as CopyOrder);
}

export interface ForkInput {
  /** The source Task. */
  task: string;
  /** A folder inside the spacedock's repository. */
  repo: string;
  /** The message to stop at; omitted: the whole conversation. */
  at?: string;
  /** A new conversation with the brief, on a Berth from the source's last push. */
  fresh?: boolean;
  readyTimeoutMs?: number;
  /** Start this ticket, which exists, and make no Ad hoc Task. */
  into?: {
    /** How dispatch would start it: its template and limits. The program and the model are the source's. */
    start: DispatchInput;
    /** Where its branch starts when the source has no pushed commit any more; omitted: as any other Task's. */
    commit?: string;
    note: NonNullable<NonNullable<DispatchInput["fork"]>["note"]>;
  };
}

export interface ForkDeps {
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  /** Runs the program to read its options; default `probeProgram`. Tests pass a fake. */
  probe?: (argv: string[]) => string | null;
  preflight?: Pick<PreflightDeps, "machine" | "run">;
  classes?: readonly ShipClass[];
  /** The source's last pushed commit; default `lastPushedCommit`. */
  pushed?: (root: string, task: string) => string | null;
  /** Makes the id of a Codex rollout copy; default a random UUID. */
  makeId?: () => string;
  /** Starts the new Task; default `dispatchTask`. */
  dispatch?: typeof dispatchTask;
  /** Passed to dispatch: route, window, fakes. */
  dispatchDeps?: DispatchDeps;
}

export interface Forked {
  from: string;
  to: string;
  /** The message it stopped at, as Claude Code names it; null for the whole conversation. */
  at: string | null;
  /** The source session the conversation was copied from; null with `--fresh`. */
  source: string | null;
  /** The commit the new Berth started from. */
  commit: string;
  class: string;
  dispatched: Dispatched;
  event: string;
  warnings: string[];
}

/** What a fork of a Task starts from. */
export interface ForkSource {
  root: string;
  /** The Task's id as its dispatch recorded it. */
  task: string;
  cls: ShipClass;
  model: string | undefined;
  kind: "build" | "scout";
  /** The Berth its conversation names. */
  berth: string | null;
  /** The native session and its file; none with `fresh`. */
  session: string | null;
  file: string | undefined;
  at: string | null;
  warnings: string[];
}

/** Everything a fork of `input.task` needs, or a ForkError that says why it cannot be forked. Only reads. */
export function forkSource(
  input: Pick<ForkInput, "task" | "repo" | "at" | "fresh">,
  deps: ForkDeps = {},
): ForkSource {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const home = deps.home ?? homedir();
  const warnings: string[] = [];
  if (input.fresh === true && input.at !== undefined)
    throw new ForkError(
      "usage",
      "--fresh starts a new conversation, so it takes no --at",
    );

  let root: string;
  try {
    root = findRepoRoot(input.repo, popts);
  } catch (e) {
    throw new ForkError("repo", problem(e));
  }
  const lp = ledgerPath(root, deps.ledger ?? popts);
  const records = existsSync(lp) ? readLedger(lp).records : [];
  const last = lastDispatch(records, input.task, platform);
  if (
    last === null ||
    taskHistory(records, input.task, platform).dispatch === null
  )
    throw new ForkError(
      "not_dispatched",
      `${input.task} was never dispatched here, so it has no conversation to fork`,
    );
  const task = String(last.dispatch.data?.task ?? input.task);
  const d = last.dispatch.data ?? {};
  const str = (v: unknown): string | null =>
    typeof v === "string" && v !== "" ? v : null;
  const className = str(d.class) ?? "claude-code";
  const cls = (deps.classes ?? SHIP_CLASSES).find((c) => c.name === className);
  if (cls === undefined)
    throw new ForkError(
      "class",
      `${task} ran as ${className}, which this build has no adapter for`,
    );
  const refused = forkRefusal(cls);
  if (refused !== null) throw new ForkError("not_forkable", refused);
  if (
    str(d.route) !== null ||
    last.after.some(
      (r) => r.kind === LOCAL_RUN_EVENT && r.data?.address === d.terminal,
    )
  )
    throw new ForkError(
      "local_route",
      `${task} ran on a local model route, which fork does not start again`,
    );
  const srcBerth = str(d.berth);
  const model = str(d.model) ?? undefined;
  const kind = d.kind === "scout" ? "scout" : "build";

  let source: string | null = null;
  let sourceFile: string | undefined;
  let at: string | null = null;
  if (input.fresh !== true) {
    const rec = dispatchSession(
      records,
      last.index,
      task,
      sameTaskOn(platform),
    );
    const pre = preflightSession(rec, {
      home,
      ...deps.preflight,
      ...(deps.classes === undefined ? {} : { classes: deps.classes }),
    });
    if (pre.status !== "ready" || pre.id === null || rec === null)
      throw new ForkError(
        "not_ready",
        `${task}'s conversation cannot be forked: its native session is ${pre.status} (${pre.detail})`,
      );
    source = pre.id;
    const fromBerth = rec.berth;
    sourceFile = findTranscript(
      cls.name === "codex" ? "codex" : "claude-code",
      source,
      { home, berth: fromBerth },
    );
    if (sourceFile === undefined)
      throw new ForkError("missing", `no session file for ${source}`);
    if (input.at !== undefined) {
      if (cls.name !== "claude-code")
        throw new ForkError(
          "no_at",
          `${cls.name}'s fork has no option to stop at a message, so --at works for Claude Code only; leave out --at to fork the whole conversation`,
        );
      at = resolveForkPoint(readFileSync(sourceFile, "utf8"), input.at);
    }
    const missing = checkForkOptions(
      cls,
      { at: at !== null },
      deps.probe ?? probeProgram,
    );
    if (missing.length > 0) {
      const version = (deps.probe ?? probeProgram)([cls.program, "--version"]);
      throw new ForkError(
        "version",
        `the installed ${cls.program}${version === null ? "" : ` (${version.trim().split("\n")[0]})`} does not take ${missing.join(", ")}, which the fork needs`,
      );
    }
    if (srcBerth === null) warnings.push(`${task}'s Berth was not recorded`);
  }
  return {
    root,
    task,
    cls,
    model,
    kind,
    berth: srcBerth,
    session: source,
    file: sourceFile,
    at,
    warnings,
  };
}

/** Fork a Task's conversation into a new Ad hoc Task, or into `input.into`. Refuses before anything is made. */
export async function forkTask(
  client: Pick<HcClient, "call">,
  input: ForkInput,
  deps: ForkDeps = {},
): Promise<Forked> {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const home = deps.home ?? homedir();
  // --- Read: nothing is made until all of this has passed.
  const {
    root,
    task,
    cls,
    model,
    kind,
    berth: srcBerth,
    session: source,
    file: sourceFile,
    at,
    warnings,
  } = forkSource(input, deps);
  const lp = ledgerPath(root, deps.ledger ?? popts);
  const { into } = input;
  const commit = (deps.pushed ?? lastPushedCommit)(root, task) ?? into?.commit;
  if (commit === undefined && into === undefined)
    throw new ForkError(
      "not_pushed",
      `${task} has no pushed commit (no origin/${BERTH_BRANCH_PREFIX}${task}): report from its Berth to push it, then fork`,
    );

  // --- Act: the new Ad hoc Task, then its dispatch with the copied conversation.
  const adHoc = async (): Promise<PlanItem> => {
    let title = "";
    let desc = "";
    try {
      const src = findItem(requirePlan(root, popts), task);
      title = src.title;
      desc = src.desc;
    } catch {
      // a Task the plan no longer holds is still forked; its title is the id
    }
    const where = at === null ? "" : ` at message ${at}`;
    return addItem(
      root,
      {
        level: "task",
        title:
          `Fork of ${task}${where}${title === "" ? "" : `: ${title}`}`.slice(
            0,
            200,
          ),
        desc: [
          `Forked from ${task}${where}, on a Berth from its last pushed commit ${String(commit).slice(0, 12)}.`,
          input.fresh === true
            ? "The conversation was not copied (--fresh)."
            : "The conversation was copied up to that point.",
          desc === "" ? "" : `\n${task}'s task:\n${desc}`,
        ]
          .filter((l) => l !== "")
          .join("\n"),
        status: "todo",
      },
      { ...popts, adhoc: true },
    );
  };
  const { id } = into === undefined ? await adHoc() : { id: into.start.task };

  const sessionFrom = source;
  const prepare =
    sessionFrom === null || sourceFile === undefined
      ? undefined
      : (berth: string): string[] => {
          const fromBerth = srcBerth ?? berth;
          if (cls.name === "claude-code") {
            copyClaudeSession(sourceFile as string, {
              from: fromBerth,
              to: berth,
              platform,
              home,
              ...(at === null ? {} : { stopAt: at }),
            });
            return forkLaunchArgs(cls, sessionFrom, at ?? undefined);
          }
          const copy = copyCodexRollout(
            sourceFile as string,
            sessionFrom,
            { from: fromBerth, to: berth, platform },
            deps.makeId,
          );
          return forkLaunchArgs(cls, copy.id);
        };

  const dispatched = await (deps.dispatch ?? dispatchTask)(
    client,
    {
      ...into?.start,
      task: id,
      repo: root,
      kind,
      shipClass: cls,
      model,
      ...(input.readyTimeoutMs === undefined
        ? {}
        : { readyTimeoutMs: input.readyTimeoutMs }),
      fork: {
        ...(commit === undefined ? {} : { base: commit }),
        ...(into === undefined ? {} : { note: into.note }),
        ...(sessionFrom === null ? {} : { session: sessionFrom }),
        ...(prepare === undefined ? {} : { prepare }),
      },
    },
    {
      platform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
      ...(deps.ledger === undefined ? {} : { ledger: deps.ledger }),
      ...(deps.probe === undefined ? {} : { probe: deps.probe }),
      ...deps.dispatchDeps,
    },
  );
  warnings.push(...dispatched.warnings);

  // The new Task's session, as dispatch recorded it.
  const after = readLedger(lp).records;
  let session: string | null = null;
  for (let i = after.length - 1; i >= 0; i--) {
    const r = after[i];
    if (r?.kind === "ship.session" && r.data?.task === id) {
      session = typeof r.data.session === "string" ? r.data.session : null;
      break;
    }
  }
  let event = "";
  try {
    const r = await appendEvent(
      root,
      {
        kind: FORK_EVENT,
        data: {
          from: task,
          to: id,
          at,
          session,
          ...(sessionFrom === null ? {} : { source: sessionFrom }),
          commit: commit ?? dispatched.berth.commit,
          class: cls.name,
          fresh: input.fresh === true,
        },
      },
      deps.ledger ?? popts,
    );
    event = r.record.id;
  } catch (e) {
    warnings.push(`fork not recorded in the ledger: ${problem(e)}`);
  }
  return {
    from: task,
    to: id,
    at,
    source: sessionFrom,
    commit: commit ?? dispatched.berth.commit,
    class: cls.name,
    dispatched,
    event,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// A piece of a split ticket

const quoted = (i: PlanItem): string => `${i.id} "${i.title}"`;

/** What the agent of a piece is told: its ticket, where its copy starts, and what is not its own. */
export function pieceNote(
  plan: Plan,
  item: PlanItem,
  order: CopyOrder,
  copied: boolean,
): (berth: { path: string; branch: string | null; head: string }) => string {
  const others = plan.items.filter(
    (i) =>
      i.level === "task" &&
      i.id !== item.id &&
      (i.id === order.from || i.detail?.split_from === order.from),
  );
  return (berth) =>
    [
      copied
        ? `You are the agent of ${quoted(item)} from now on, and of nothing else. The owner split ${order.from}, and you are a copy of its agent: the conversation above is that agent's, and that agent goes on without you.`
        : `The owner split ${order.from} while its agent was at work, and this ticket is one piece of it.`,
      `Your isolated copy is ${berth.path}, on the branch ${berth.branch ?? "(none)"}, from commit ${berth.head.slice(0, 12)}. What the agent of ${order.from} had not pushed is not in it. Work only there.`,
      ...(copied
        ? [
            `Your ticket, in place of the one above:\n${item.title}\n${item.desc}`,
          ]
        : []),
      `Not yours, so do not work on them: ${others.map(quoted).join("; ")}. Each has its own agent.`,
      ...(copied
        ? [
            `The rules you were given still hold, now for ${item.id}: its branch, its inbox (fleetctl inbox list ${item.id}) and its reports, sent with fleetctl report from your isolated copy. Begin with it now.`,
          ]
        : []),
    ].join("\n\n");
}

/** `sha` when this repository has that commit. */
function commitHere(root: string, sha: string | undefined): string | undefined {
  if (sha === undefined) return undefined;
  const r = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: root,
    windowsHide: true,
  });
  return r.status === 0 ? sha : undefined;
}

/**
 * Start a ticket that carries a `CopyOrder`, `start` being how dispatch would start it. The order is dropped once its
 * agent runs; a start that fails leaves it, so the next one is on a copy again. `fresh`: a new conversation all the same.
 */
export async function startPiece(
  client: Pick<HcClient, "call">,
  start: DispatchInput,
  order: CopyOrder,
  deps: ForkDeps & { fresh?: boolean } = {},
): Promise<Dispatched> {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const root = findRepoRoot(start.repo, popts);
  const plan = requirePlan(root, popts);
  const copied = order.fresh === undefined && deps.fresh !== true;
  const note = pieceNote(plan, findItem(plan, start.task), order, copied);
  const commit = commitHere(root, order.commit);
  let done: Dispatched;
  if (copied)
    try {
      const r = await forkTask(
        client,
        {
          task: order.from,
          repo: root,
          into: { start, note, ...(commit === undefined ? {} : { commit }) },
        },
        deps,
      );
      done = { ...r.dispatched, warnings: r.warnings };
    } catch (e) {
      if (!(e instanceof ForkError)) throw e;
      throw new DispatchError(
        "copy",
        `${start.task} starts on a copy of ${order.from}'s conversation: ${e.message}. To start it on a new conversation: fleetctl dispatch ${start.task} --new-conversation`,
      );
    }
  else {
    const base = (deps.pushed ?? lastPushedCommit)(root, order.from) ?? commit;
    done = await (deps.dispatch ?? dispatchTask)(
      client,
      { ...start, fork: { note, ...(base === undefined ? {} : { base }) } },
      {
        platform,
        ...(deps.home === undefined ? {} : { home: deps.home }),
        ...(deps.ledger === undefined ? {} : { ledger: deps.ledger }),
        ...(deps.probe === undefined ? {} : { probe: deps.probe }),
        ...deps.dispatchDeps,
      },
    );
  }
  try {
    const keys = Object.values(ORDER);
    await recordDetail(root, start.task, emptyFound(), popts, true, keys);
  } catch (e) {
    done.warnings.push(
      `${start.task} runs, but its order to start on a copy is still in the plan: ${problem(e)}`,
    );
  }
  return done;
}
