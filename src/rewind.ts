// Rewind an agent's conversation, and its Berth only when asked (task P21.SS3.SH1.T2, decision D2).
//
// `fleetctl rewind <task> --to <message> [--berth]` restarts the Task's agent in its own Berth on its
// conversation cut at the message, so it no longer knows what came after:
//   1. Everything is checked first: the Task was dispatched here and not torn down or teleported, it
//      runs Claude Code (an ACP program is refused, as fork refuses it; Codex has no way to stop a
//      conversation at a message), its native session is ready, and the message is in it.
//   2. The Task's live terminal is closed.
//   3. With `--berth` only: the Berth must be on its Task branch `fleet/cmd/<task>` (never main). Its
//      HEAD, and any uncommitted work as one more commit made through a scratch index, is saved as
//      `fleet/backup/<task>-<time>`; then the Berth is reset to the commit recorded at that message:
//      the newest first-parent commit made before the next message the agent got (so what it
//      committed while finishing that turn counts; `turnEnd`), and files git does not track are cleaned (they are in the backup). The backup branch is pushed to origin,
//      and only then the Task branch with `--force-with-lease`, so later report pushes still work.
//   4. The session file is copied beside the original under a new id, cut at the message. The
//      original file is never changed, so the whole conversation is kept.
//   5. `ship.session` records the new id (`forkOf` the old, so the token counter does not count the
//      copied replies again) and resume starts the program into it with no first message: the owner
//      speaks first.
// The ledger records `ship.rewind { task, to, berth, backup, ... }`.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { closeAgent, SHIP_CLASSES, type ShipClass } from "./adapters.ts";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import { thisSector } from "./fleet-home.ts";
import {
  cutAt,
  type ForkPoint,
  forkPoints,
  forkRefusal,
  resolveForkPoint,
} from "./fork.ts";
import type { HcClient } from "./herdr/client.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { LOCAL_RUN_EVENT } from "./local-route.ts";
import { SESSION_EVENT } from "./native-session.ts";
import type { Platform } from "./paths.ts";
import { findRepoRoot } from "./plan-store.ts";
import {
  lastDispatch,
  type ResumeDeps,
  type Resumed,
  resumeTask,
  sameTaskOn,
} from "./resume.ts";
import {
  dispatchSession,
  type PreflightDeps,
  preflightSession,
} from "./session-preflight.ts";
import { taskHistory } from "./teardown.ts";
import { findTranscript } from "./token-readings.ts";

/** The ledger record of a rewind. */
export const REWIND_EVENT = "ship.rewind";
/** Where a Berth rewind keeps the old commits: `fleet/backup/<task>-<time>`. */
export const BACKUP_BRANCH_PREFIX = "fleet/backup/";

export class RewindError extends Error {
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

/** Why a class cannot be rewound, or null when it can. */
export function rewindRefusal(cls: ShipClass): string | null {
  if (cls.acp !== undefined)
    return `${cls.name} is an ACP program: ACP has no way to load a conversation cut at a message, so it cannot be rewound`;
  if (cls.name !== "claude-code")
    return (
      forkRefusal(cls) ??
      `${cls.name} has no way to stop its conversation at a message, so only Claude Code conversations can be rewound`
    ).replace("cannot be forked", "cannot be rewound");
  return null;
}

/** `fleet/backup/<task>-<yyyymmdd-hhmmss>` in UTC. */
export function backupBranchName(task: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}-${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}`;
  return `${BACKUP_BRANCH_PREFIX}${task}-${stamp}`;
}

/** A session file's text cut at the line `stopAt`, with every mention of the old id made the new one. */
export function rewoundSessionText(
  text: string,
  stopAt: string,
  oldId: string,
  newId: string,
): string {
  return cutAt(text, stopAt).split(oldId).join(newId);
}

type Git = (
  args: string[],
  env?: Record<string, string>,
) => { code: number; out: string; err: string };

function gitIn(cwd: string, timeout = 60_000): Git {
  return (args, env) => {
    const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
    });
    return {
      code: r.error ? 127 : (r.status ?? 1),
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
    };
  };
}

/** The Berth's checked-out branch; refuses anything but the Task's own branch, so main is never touched. */
export function checkBerthBranch(
  berth: string,
  root: string,
  task: string,
): string {
  const same = (a: string, b: string) =>
    process.platform === "linux"
      ? a === b
      : a.toLowerCase() === b.toLowerCase();
  if (same(resolve(berth), resolve(root)))
    throw new RewindError(
      "main",
      `${task}'s Berth is the repository's own checkout, so a Berth rewind would reset main: refused`,
    );
  const r = gitIn(berth)(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const want = `${BERTH_BRANCH_PREFIX}${task}`;
  if (r.code !== 0)
    throw new RewindError(
      "main",
      `${task}'s Berth is not on a branch (a detached HEAD); a Berth rewind resets only ${want}`,
    );
  if (r.out !== want)
    throw new RewindError(
      "main",
      `${task}'s Berth is on ${r.out}, not ${want}; a Berth rewind resets only the Task's own branch, never main`,
    );
  return r.out;
}

/**
 * Until when the Berth belongs to the conversation cut at `to`: just before the next message the
 * agent got with words in it (a tool's answer is part of the same turn), since whatever the agent
 * committed while finishing that turn is part of it. Null when nothing came after (the Berth as it
 * is now); undefined when that message carries no time.
 */
export function turnEnd(
  points: readonly ForkPoint[],
  to: string,
): string | null | undefined {
  const i = points.findIndex((p) => p.uuid === to);
  const next = points
    .slice(i + 1)
    .find((p) => p.role === "user" && p.text !== "");
  if (next === undefined) return null;
  if (next.ts === null) return undefined;
  const t = Date.parse(next.ts);
  return Number.isNaN(t) ? undefined : new Date(t - 1).toISOString();
}

/**
 * The sessions an earlier rewind cut `session` from, oldest first, from `ship.session`'s `rewindOf`;
 * `session` itself last.
 */
export function rewoundFrom(
  records: readonly LedgerRecord[],
  task: string,
  session: string,
  platform: Platform,
): string[] {
  const same = sameTaskOn(platform);
  const chain = [session];
  for (let guard = 0; guard < 100; guard++) {
    const cur = chain[0] as string;
    const rec = records.find(
      (r) =>
        r.kind === SESSION_EVENT &&
        same(r.data?.task, task) &&
        r.data?.session === cur &&
        typeof r.data?.rewindOf === "string",
    );
    const from = rec?.data?.rewindOf as string | undefined;
    if (from === undefined || chain.includes(from)) break;
    chain.unshift(from);
  }
  return chain;
}

/** The newest first-parent commit of the Berth's HEAD at or before `when`, or null. */
export function commitAt(berth: string, when: string): string | null {
  const r = gitIn(berth)([
    "rev-list",
    "-1",
    "--first-parent",
    `--before=${when}`,
    "HEAD",
  ]);
  return r.code === 0 && /^[0-9a-f]{7,64}$/.test(r.out) ? r.out : null;
}

export interface BerthRewound {
  /** The backup branch that holds the old commits (and any uncommitted work). */
  backup: string;
  /** What the backup branch points at. */
  backupCommit: string;
  /** The Berth's HEAD before the rewind. */
  from: string;
  /** The commit the Berth was reset to. */
  to: string;
  /** True when uncommitted work was saved as one more commit on the backup branch. */
  savedWork: boolean;
  /** What reached origin: the backup branch, then the Task branch. */
  pushed: string[];
  warnings: string[];
}

/**
 * Saves the Berth on a backup branch and resets it to `target`. The backup is made before anything
 * is reset; a failure before the reset leaves the Berth as it was.
 */
export function rewindBerth(
  berth: string,
  task: string,
  target: string,
  backup: string,
): BerthRewound {
  const git = gitIn(berth);
  const warnings: string[] = [];
  const must = (args: string[], env?: Record<string, string>): string => {
    const r = git(args, env);
    if (r.code !== 0)
      throw new RewindError(
        "git",
        `git ${args.join(" ")} failed in ${berth}: ${r.err}`,
      );
    return r.out;
  };
  const from = must(["rev-parse", "HEAD"]);
  if (
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${backup}`]).code === 0
  )
    throw new RewindError("backup", `the branch ${backup} already exists`);
  let backupCommit = from;
  let savedWork = false;
  if (must(["status", "--porcelain"]) !== "") {
    // Uncommitted work goes on the backup branch as one more commit, through a scratch index, so
    // neither the Berth's index nor its files change before the reset.
    const dir = mkdtempSync(join(tmpdir(), "fleetctl-rewind-"));
    try {
      const env = { GIT_INDEX_FILE: join(dir, "index") };
      must(["read-tree", "HEAD"], env);
      must(["add", "-A"], env);
      const tree = must(["write-tree"], env);
      backupCommit = must(
        [
          "commit-tree",
          tree,
          "-p",
          from,
          "-m",
          `WIP: ${task} uncommitted work saved by fleetctl rewind`,
        ],
        env,
      );
      savedWork = true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  must(["branch", backup, backupCommit]);
  must(["reset", "--quiet", "--hard", target]);
  must(["clean", "-fdq"]);

  const pushed: string[] = [];
  if (git(["remote", "get-url", "origin"]).code === 0) {
    const b = git([
      "push",
      "--quiet",
      "origin",
      `refs/heads/${backup}:refs/heads/${backup}`,
    ]);
    if (b.code !== 0)
      warnings.push(
        `the backup branch ${backup} was not pushed to origin (${b.err}); origin still has the old ${BERTH_BRANCH_PREFIX}${task}, so the Task branch was not pushed either`,
      );
    else {
      pushed.push(backup);
      const branch = `${BERTH_BRANCH_PREFIX}${task}`;
      const remote = git([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}`,
      ]);
      const lease =
        remote.code === 0
          ? `--force-with-lease=refs/heads/${branch}:${remote.out}`
          : "--force-with-lease";
      const t = git([
        "push",
        "--quiet",
        lease,
        "origin",
        `refs/heads/${branch}:refs/heads/${branch}`,
      ]);
      if (t.code !== 0)
        warnings.push(
          `${branch} was not pushed to origin after the reset (${t.err}); a later report push will be refused until it is`,
        );
      else pushed.push(branch);
    }
  }
  return {
    backup,
    backupCommit,
    from,
    to: target,
    savedWork,
    pushed,
    warnings,
  };
}

export interface RewindInput {
  task: string;
  /** A folder inside the spacedock's repository. */
  repo: string;
  /** The message: a reply's line uuid, its API message id (`msg_...`) or a time (see `resolveForkPoint`). */
  to: string;
  /** Reset the Berth too, after saving it on a backup branch. */
  berth?: boolean;
  readyTimeoutMs?: number;
}

export interface RewindDeps extends Omit<ResumeDeps, "preflight"> {
  preflight?: Pick<PreflightDeps, "machine" | "run">;
  /** Makes the new session id; default a random UUID. */
  makeId?: () => string;
  /** Starts the program again; default `resumeTask`. */
  resume?: typeof resumeTask;
}

export interface Rewound {
  task: string;
  /** The line the conversation now ends at. */
  to: string;
  /** What was asked for (`--to`). */
  asked: string;
  /** The session the agent was in, kept whole. */
  source: string;
  /** The new, cut session it now runs in. */
  session: string;
  berth: BerthRewound | null;
  resumed: Resumed;
  event: string;
  warnings: string[];
}

/** Rewind a Task's conversation to a message, and its Berth when asked. Refuses before anything changes. */
export async function rewindTask(
  client: Pick<HcClient, "call">,
  input: RewindInput,
  deps: RewindDeps = {},
): Promise<Rewound> {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const ledger: LedgerOptions = deps.ledger ?? popts;
  const home = deps.home ?? homedir();
  const warnings: string[] = [];

  // --- Read: nothing changes until all of this has passed.
  let root: string;
  try {
    root = findRepoRoot(input.repo, popts);
  } catch (e) {
    throw new RewindError("repo", problem(e));
  }
  const lp = ledgerPath(root, ledger);
  const records = existsSync(lp) ? readLedger(lp).records : [];
  const last = lastDispatch(records, input.task, platform);
  const history = taskHistory(records, input.task, platform);
  if (last === null || history.dispatch === null)
    throw new RewindError(
      "not_dispatched",
      `${input.task} was never dispatched here, so it has no conversation to rewind`,
    );
  if (history.tornDown)
    throw new RewindError(
      "torn_down",
      `${input.task} was torn down: nothing to rewind`,
    );
  const task = String(last.dispatch.data?.task ?? input.task);
  for (const r of last.after as LedgerRecord[])
    if (
      r.kind === "ship.teleport" &&
      r.data?.stage === "done" &&
      sameTaskOn(platform)(r.data?.task, task)
    )
      throw new RewindError(
        "teleported",
        `${task} was teleported to ${String(r.data.to ?? "another Sector")}: rewind it there`,
      );
  const d = last.dispatch.data ?? {};
  const str = (v: unknown): string | null =>
    typeof v === "string" && v !== "" ? v : null;
  const className = str(d.class) ?? "claude-code";
  const cls = (deps.classes ?? SHIP_CLASSES).find((c) => c.name === className);
  if (cls === undefined)
    throw new RewindError(
      "class",
      `${task} ran as ${className}, which this build has no adapter for`,
    );
  const refused = rewindRefusal(cls);
  if (refused !== null) throw new RewindError("not_rewindable", refused);
  if (
    str(d.route) !== null ||
    last.after.some(
      (r) => r.kind === LOCAL_RUN_EVENT && r.data?.address === d.terminal,
    )
  )
    throw new RewindError(
      "local_route",
      `${task} ran on a local model route, which rewind does not start again`,
    );
  const rec = dispatchSession(records, last.index, task, sameTaskOn(platform));
  const pre = preflightSession(rec, {
    home,
    ...deps.preflight,
    ...(deps.classes === undefined ? {} : { classes: deps.classes }),
  });
  if (pre.status !== "ready" || pre.id === null || rec === null)
    throw new RewindError(
      "not_ready",
      `${task}'s conversation cannot be rewound: its native session is ${pre.status} (${pre.detail})`,
    );
  const source = pre.id;
  const berthPath = rec.berth;
  if (!existsSync(berthPath))
    throw new RewindError("no_berth", `${task}'s Berth ${berthPath} is gone`);
  const sourceFile = findTranscript("claude-code", source, {
    home,
    berth: berthPath,
  });
  if (sourceFile === undefined)
    throw new RewindError("missing", `no session file for ${source}`);
  let to: string;
  try {
    to = resolveForkPoint(readFileSync(sourceFile, "utf8"), input.to);
  } catch (e) {
    throw new RewindError("no_message", problem(e));
  }
  let target: string | null = null;
  if (input.berth === true) {
    checkBerthBranch(berthPath, root, task);
    // After an earlier rewind, the messages that follow the cut point in the current session came
    // later than the Berth's commits of that turn: read the turn in the oldest session file the
    // message was first written in.
    const origin =
      rewoundFrom(records, task, source, platform)
        .map((s) =>
          findTranscript("claude-code", s, { home, berth: berthPath }),
        )
        .filter((f): f is string => f !== undefined)
        .find((f) =>
          forkPoints(readFileSync(f, "utf8")).some((p) => p.uuid === to),
        ) ?? sourceFile;
    const end = turnEnd(forkPoints(readFileSync(origin, "utf8")), to);
    if (end === undefined)
      throw new RewindError(
        "no_time",
        `the message after ${to} carries no time, so the commit at that message cannot be found`,
      );
    if (end === null) target = gitIn(berthPath)(["rev-parse", "HEAD"]).out;
    else {
      target = commitAt(berthPath, end);
      if (target === null)
        throw new RewindError(
          "no_commit",
          `the Berth has no commit before ${end}, when the message after ${to} came`,
        );
    }
  }

  // --- Act. First the live agent stops, so nothing writes the Berth or the session meanwhile.
  const spacedock = str(d.spacedock) ?? "";
  try {
    const live = await client.call("terminal.list", {
      labels: {
        [LABEL_TASK]: task,
        ...(spacedock === "" ? {} : { [LABEL_SPACEDOCK]: spacedock }),
      },
    });
    for (const t of live.terminals)
      if (t.state !== "finished") await closeAgent(client, t.address);
  } catch (e) {
    throw new RewindError(
      "close",
      `${task}'s agent could not be stopped: ${problem(e)}`,
    );
  }

  let berth: BerthRewound | null = null;
  if (input.berth === true && target !== null) {
    berth = rewindBerth(
      berthPath,
      task,
      target,
      backupBranchName(task, new Date((deps.now ?? Date.now)())),
    );
    warnings.push(...berth.warnings);
  }
  const saved =
    berth === null ? "" : ` The old commits are on ${berth.backup}.`;

  // The cut copy, under a new id beside the original; the original is only read.
  const session = (deps.makeId ?? randomUUID)();
  try {
    writeFileSync(
      join(dirname(sourceFile), `${session}.jsonl`),
      rewoundSessionText(readFileSync(sourceFile, "utf8"), to, source, session),
    );
    await appendEvent(
      root,
      {
        kind: SESSION_EVENT,
        data: {
          task,
          class: cls.name,
          session,
          berth: berthPath,
          sector: deps.machine ?? thisSector(),
          ...(rec.model === undefined ? {} : { model: rec.model }),
          forkOf: source,
          rewindOf: source,
        },
      },
      ledger,
    );
  } catch (e) {
    throw new RewindError(
      "copy",
      `the conversation could not be cut: ${problem(e)}.${saved} Start the agent again with fleetctl resume ${task}`,
    );
  }

  let resumed: Resumed;
  try {
    const { makeId: _m, resume: _r, preflight: _p, ...rest } = deps;
    resumed = await (deps.resume ?? resumeTask)(
      client,
      {
        task,
        repo: root,
        resumeOnly: true,
        quiet: true,
        by: "rewind",
        ...(input.readyTimeoutMs === undefined
          ? {}
          : { readyTimeoutMs: input.readyTimeoutMs }),
      },
      {
        ...rest,
        platform,
        home,
        ledger,
        ...(deps.preflight === undefined ? {} : { preflight: deps.preflight }),
      },
    );
  } catch (e) {
    throw new RewindError(
      "resume",
      `the conversation was cut at ${to} as session ${session}, but the agent did not start again: ${problem(e)}.${saved} Try fleetctl resume ${task}`,
    );
  }
  warnings.push(...resumed.warnings);

  let event = "";
  try {
    const r = await appendEvent(
      root,
      {
        kind: REWIND_EVENT,
        data: {
          task,
          to,
          asked: input.to,
          berth: berth !== null,
          backup: berth?.backup ?? null,
          ...(berth === null
            ? {}
            : {
                from: berth.from,
                commit: berth.to,
                savedWork: berth.savedWork,
              }),
          session,
          source,
          class: cls.name,
        },
      },
      ledger,
    );
    event = r.record.id;
  } catch (e) {
    warnings.push(`rewind not recorded in the ledger: ${problem(e)}`);
  }
  return {
    task,
    to,
    asked: input.to,
    source,
    session,
    berth,
    resumed,
    event,
    warnings,
  };
}
