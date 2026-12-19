// `fleetctl teleport <task> --to <sector>` (task P16.SS3.SH1.T1): stop a Commander, move its
// branch and native session to another Sector, and resume it there in its own conversation.
//
// The command runs on the Sector the Task runs on (the source). The target's own fleetctl does
// the target's half, reached through herdr-core's machine exec (`fleetctl teleport check` and
// `fleetctl teleport arrive`), so each Sector reads its own registry, disk, programs and ledger.
//
// Stages, each recorded as `ship.teleport { task, id, from, to, stage }` in the ledger:
//   checked  the target has the Ship Class's program, the spacedock, a clean Berth and the disk
//            floor, and the model is one resume can start there. A refusal (`refused`) comes
//            before anything moves.
//   frozen   the Commander is interrupted and idle, its work committed and its branch pushed.
//   copied   the native session file is on the target, its Berth paths and Claude project
//            folder rewritten for the target's OS (src/teleport-paths.ts).
//   arrived  the target made the Berth from the pushed branch and resumed the Commander there.
//   done     the source terminal is closed and its Berth returned (the branch stays).
// A stage that fails is recorded as `failed` with its stage; what was frozen is told to carry on.
//
// Activated once: every stage carries the teleport's id. A teleport that finished (`done`) is
// not run again: a repeat changes nothing and says where the Task went. One that stopped half
// way goes on under the same id, and the target's `arrive` answers an id it already took with
// what it did then, so one Task never runs on two Sectors. A Task teleported away is not resumed
// on the source either (src/resume.ts refuses it).

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  type AcpSessionStore,
  acpStoreDir,
  agentState,
  closeAgent,
  probeProgram,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import { pushBranches, type PushResult } from "./berth-push.ts";
import {
  BERTH_BRANCH_PREFIX,
  BERTH_PREFIX,
  berthRootOf,
  getBerth,
  isClean,
  listBerths,
  returnBerth,
} from "./berth.ts";
import { checkDiskGuard, type DiskSpaceReader } from "./disk-guard.ts";
import { DISPATCH_EVENT, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { localModelProvider } from "./local-route.ts";
import { SESSION_EVENT } from "./native-session.ts";
import { joinPath, type Platform } from "./paths.ts";
import { findRepoRoot } from "./plan-store.ts";
import { type ResumeDeps, type Resumed, resumeTask } from "./resume.ts";
import {
  dispatchSession,
  type PreflightDeps,
  preflightSession,
} from "./session-preflight.ts";
import {
  type BerthMove,
  claudeProjectFolder,
  rewriteSessionText,
} from "./teleport-paths.ts";
import { taskHistory } from "./teardown.ts";

export const TELEPORT_EVENT = "ship.teleport";

export type TeleportStage =
  | "checked"
  | "frozen"
  | "copied"
  | "arrived"
  | "done"
  | "refused"
  | "failed";

/** Ship Classes whose native session is one file that can be copied to another Sector. */
export const TELEPORT_CLASSES: readonly string[] = ["claude-code", "codex"];

export class TeleportError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly stage?: TeleportStage,
  ) {
    super(message);
  }
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sameName(platform: Platform) {
  return (a: unknown, b: string): boolean =>
    typeof a === "string" &&
    (platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase());
}

function readRecords(root: string, o: LedgerOptions): LedgerRecord[] {
  const file = ledgerPath(root, o);
  return existsSync(file) ? readLedger(file).records : [];
}

/** The Task's latest dispatch and the records after it. */
function lastDispatch(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform,
): { dispatch: LedgerRecord; index: number; after: LedgerRecord[] } | null {
  const same = sameName(platform);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind === DISPATCH_EVENT && same(r.data?.task, task))
      return { dispatch: r, index: i, after: records.slice(i + 1) };
  }
  return null;
}

/** The teleport records of a Task among `records`, in order. */
export function teleportRecords(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): LedgerRecord[] {
  const same = sameName(platform);
  return records.filter(
    (r) => r.kind === TELEPORT_EVENT && same(r.data?.task, task),
  );
}

/** Where the Task went, when a teleport since its latest dispatch finished; else null. */
export function teleportedAway(
  after: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): { to: string; id: string } | null {
  for (const r of teleportRecords(after, task, platform).reverse())
    if (r.data?.stage === "done")
      return { to: String(r.data.to ?? ""), id: String(r.data.id ?? "") };
  return null;
}

// ---------------------------------------------------------------------------
// The target's half: `fleetctl teleport check` and `fleetctl teleport arrive`

export interface TargetCheckInput {
  task: string;
  spacedock: string;
  class: string;
  model?: string;
  id: string;
}

export interface TargetCheck {
  ok: boolean;
  /** Why it is refused, in words; empty when ok. */
  problems: string[];
  sector: string;
  platform: Platform;
  /** The home folder the native session goes under. */
  home: string;
  /** The spacedock's folder on the target, or null when it is not registered there. */
  root: string | null;
  /** The Berth the Task will have on the target, or null. */
  berth: string | null;
  /** True when this teleport already arrived here: nothing more is checked. */
  arrived: boolean;
}

export interface TargetDeps {
  platform?: Platform;
  home?: string;
  machine?: string;
  ledger?: LedgerOptions;
  classes?: readonly ShipClass[];
  /** Runs a program for its version; null when it is not there. Tests pass a fake. */
  probe?: (argv: string[]) => string | null;
  /** The spacedocks registered on this Sector; tests pass a list. */
  spacedocks?: () => { name: string; path: string; exists: boolean }[];
  disk?: { minFreeGb?: number; read?: DiskSpaceReader };
}

function findSpacedock(
  name: string,
  deps: TargetDeps,
  platform: Platform,
): string | null {
  const list = (
    deps.spacedocks ?? (() => listSpacedocks({ home: deps.home }))
  )();
  const same = sameName(platform);
  const hit = list.find((s) => same(s.name, name) && s.exists);
  return hit === undefined ? null : hit.path;
}

/** The ledger record of an arrival for teleport `id`, if this Sector took it. */
function arrivedRecord(
  records: readonly LedgerRecord[],
  task: string,
  id: string,
  platform: Platform,
): LedgerRecord | null {
  for (const r of teleportRecords(records, task, platform))
    if (r.data?.id === id && r.data?.stage === "arrived") return r;
  return null;
}

/** Check this Sector can take the Task. Reads only. */
export function checkTarget(
  input: TargetCheckInput,
  deps: TargetDeps = {},
): TargetCheck {
  const platform = deps.platform ?? (process.platform as Platform);
  const home = deps.home ?? homedir();
  const sector = deps.machine ?? thisSector();
  const problems: string[] = [];
  const base = { sector, platform, home, arrived: false };

  const root = findSpacedock(input.spacedock, deps, platform);
  if (root !== null) {
    const records = readRecords(root, deps.ledger ?? { platform, home });
    if (arrivedRecord(records, input.task, input.id, platform) !== null)
      return {
        ...base,
        ok: true,
        problems: [],
        root,
        berth: joinPath(
          { platform },
          berthRootOf(root, platform, home),
          `${BERTH_PREFIX}${input.task}`,
        ),
        arrived: true,
      };
  }

  const cls = (deps.classes ?? SHIP_CLASSES).find(
    (c) => c.name === input.class,
  );
  if (cls === undefined)
    problems.push(`${sector}'s fleetctl has no Ship Class ${input.class}`);
  else if ((deps.probe ?? probeProgram)([cls.program, "--version"]) === null)
    problems.push(
      `${sector} lacks the Ship Class ${cls.name}: ${cls.program} is not installed there`,
    );
  if (input.model !== undefined && localModelProvider(input.model) !== null)
    problems.push(
      `model ${input.model} is a local model route, which resume cannot start on ${sector}`,
    );
  if (root === null) {
    problems.push(
      `spacedock ${input.spacedock} is not registered on ${sector}: commission it there first`,
    );
    return { ...base, ok: false, problems, root: null, berth: null };
  }

  const berthRoot = berthRootOf(root, platform, home);
  const berth = joinPath(
    { platform },
    berthRoot,
    `${BERTH_PREFIX}${input.task}`,
  );
  try {
    const held = listBerths(root, { platform, home }).find((b) =>
      sameName(platform)(b.task, input.task),
    );
    if (held?.state === "in-use")
      problems.push(
        `${sector} already has an in-use Berth for ${input.task} (${held.path})`,
      );
    else if (held?.state === "free" && !isClean(held.path))
      problems.push(
        `${sector}'s returned Berth for ${input.task} has leftover changes (${held.path})`,
      );
  } catch (e) {
    problems.push(`${sector}'s Berths cannot be read: ${problem(e)}`);
  }
  const disk = checkDiskGuard(
    existsSync(berthRoot) ? berthRoot : root,
    input.task,
    {
      platform,
      home,
      ...(deps.disk?.minFreeGb === undefined
        ? {}
        : { minFreeGb: deps.disk.minFreeGb }),
      ...(deps.disk?.read === undefined ? {} : { read: deps.disk.read }),
    },
  );
  if (!disk.ok) problems.push(`${sector}: ${disk.reason}`);
  return { ...base, ok: problems.length === 0, problems, root, berth };
}

export interface ArriveInput {
  task: string;
  spacedock: string;
  id: string;
  /** The Sector it comes from. */
  from: string;
  /** The source dispatch's record data: labels, class, model, Ship. */
  dispatch: Record<string, unknown>;
  /** The native session that was copied here. */
  session: { class: string; session: string; model?: string };
}

export interface Arrived {
  task: string;
  id: string;
  /** True when this id had already arrived: nothing was done again. */
  already: boolean;
  berth: string;
  terminal: string;
  how: "resume" | "fresh" | string;
  reason: string | null;
  warnings: string[];
}

export interface ArriveDeps extends TargetDeps {
  /** Handoff text for a fresh launch, when the session cannot be resumed here. */
  handoff?: (spacedock: string, task: string) => string;
  /** Runs git; tests pass a fake. */
  git?: (cwd: string, args: string[]) => GitRun;
  /** Makes the Berth; default `getBerth`. */
  berth?: (root: string, task: string, ship?: string) => string;
  /** Starts the Commander in its session; default `resumeTask`. */
  resume?: (
    client: Pick<HcClient, "call">,
    input: Parameters<typeof resumeTask>[1],
    deps: ResumeDeps,
  ) => Promise<Resumed>;
  resumeDeps?: ResumeDeps;
}

export interface GitRun {
  code: number;
  out: string;
  err: string;
}

function runGit(cwd: string, args: string[]): GitRun {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  return {
    code: r.error ? -1 : (r.status ?? -1),
    out: (r.stdout ?? "").trim(),
    err: r.error ? r.error.message : (r.stderr ?? "").trim(),
  };
}

/** Take a teleported Task on this Sector: its Berth from the pushed branch, its record, its resume. */
export async function arriveTask(
  client: Pick<HcClient, "call">,
  input: ArriveInput,
  deps: ArriveDeps = {},
): Promise<Arrived> {
  const platform = deps.platform ?? (process.platform as Platform);
  const home = deps.home ?? homedir();
  const here = deps.machine ?? thisSector();
  const lo = deps.ledger ?? { platform, home };
  const root = findSpacedock(input.spacedock, deps, platform);
  if (root === null)
    throw new TeleportError(
      "spacedock",
      `spacedock ${input.spacedock} is not registered on ${here}`,
      "arrived",
    );
  const before = arrivedRecord(
    readRecords(root, lo),
    input.task,
    input.id,
    platform,
  );
  if (before !== null) {
    const d = before.data ?? {};
    return {
      task: input.task,
      id: input.id,
      already: true,
      berth: String(d.berth ?? ""),
      terminal: String(d.terminal ?? ""),
      how: String(d.how ?? ""),
      reason: typeof d.reason === "string" ? d.reason : null,
      warnings: [],
    };
  }

  const branch = `${BERTH_BRANCH_PREFIX}${input.task}`;
  const fetched = (deps.git ?? runGit)(root, [
    "fetch",
    "--quiet",
    "origin",
    `+refs/heads/${branch}:refs/heads/${branch}`,
  ]);
  if (fetched.code !== 0)
    throw new TeleportError(
      "fetch",
      `${here} could not fetch ${branch} from origin: ${fetched.err || `git exited ${fetched.code}`}`,
      "arrived",
    );
  const ship =
    typeof input.dispatch.ship === "string" ? input.dispatch.ship : undefined;
  let berth: string;
  try {
    berth = deps.berth
      ? deps.berth(root, input.task, ship)
      : getBerth(root, input.task, {
          platform,
          home,
          ...(ship === undefined ? {} : { ship }),
        }).berth.path;
  } catch (e) {
    throw new TeleportError(
      "berth",
      `${here} could not make the Berth for ${input.task}: ${problem(e)}`,
      "arrived",
    );
  }

  // The Task's record on this Sector: its dispatch as the source made it, now in this Berth.
  await appendEvent(
    root,
    {
      kind: DISPATCH_EVENT,
      data: {
        ...input.dispatch,
        task: input.task,
        berth,
        branch,
        terminal: "",
        machine: here,
        teleported_from: input.from,
        teleport: input.id,
      },
    },
    lo,
  );
  await appendEvent(
    root,
    {
      kind: SESSION_EVENT,
      data: {
        task: input.task,
        class: input.session.class,
        session: input.session.session,
        berth,
        sector: here,
        ...(input.session.model === undefined
          ? {}
          : { model: input.session.model }),
      },
    },
    lo,
  );

  const r = await (deps.resume ?? resumeTask)(
    client,
    {
      task: input.task,
      repo: root,
      by: "teleport",
      ...(deps.handoff === undefined ? {} : { handoff: deps.handoff }),
    },
    { platform, home, machine: here, ...deps.resumeDeps },
  );
  await appendEvent(
    root,
    {
      kind: TELEPORT_EVENT,
      data: {
        task: input.task,
        id: input.id,
        from: input.from,
        to: here,
        stage: "arrived",
        berth,
        terminal: r.address,
        how: r.how,
        ...(r.reason === null ? {} : { reason: r.reason }),
      },
    },
    lo,
  );
  return {
    task: input.task,
    id: input.id,
    already: false,
    berth,
    terminal: r.address,
    how: r.how,
    reason: r.reason,
    warnings: r.warnings,
  };
}

// ---------------------------------------------------------------------------
// The source's half

/** How the source reaches the target's fleetctl. Tests pass a fake. */
export interface TargetLink {
  check(input: TargetCheckInput): Promise<TargetCheck>;
  /** Puts a local file at `remote` on the target, making its folders. */
  putFile(local: string, remote: string): Promise<void>;
  arrive(input: ArriveInput): Promise<Arrived>;
}

export interface TeleportInput {
  task: string;
  repo: string;
  to: string;
}

export interface TeleportDeps {
  platform?: Platform;
  home?: string;
  machine?: string;
  ledger?: LedgerOptions;
  classes?: readonly ShipClass[];
  preflight?: Pick<PreflightDeps, "machine" | "run">;
  link: TargetLink;
  git?: (cwd: string, args: string[]) => GitRun;
  push?: (cwd: string, branches: string[]) => PushResult;
  /** Ends the source Commander's terminal; default `closeAgent`. */
  close?: (client: Pick<HcClient, "call">, address: string) => Promise<void>;
  /** Frees the source Berth; default `returnBerth`. */
  freeBerth?: (root: string, task: string) => void;
  idleTimeoutMs?: number;
  everyMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  makeId?: () => string;
}

export interface Teleported {
  task: string;
  id: string;
  from: string;
  to: string;
  /** `moved`: done now; `already`: a finished teleport, so nothing changed. */
  outcome: "moved" | "already";
  stages: TeleportStage[];
  berth: string | null;
  terminal: string | null;
  how: string | null;
  warnings: string[];
}

/**
 * Why a class cannot be teleported, or null when it can: Claude Code and Codex, and an ACP class
 * whose program keeps each session in a file (task P20.SS1.SH1.T2). An ACP program that keeps its
 * sessions on a server (OpenClaw's gateway, Agent Zero) is refused, since the server does not
 * move with the Berth; one whose store is not known yet is refused too.
 */
export function teleportClassRefusal(cls: ShipClass): string | null {
  if (TELEPORT_CLASSES.includes(cls.name)) return null;
  const store = cls.acp?.sessions;
  if (cls.acp !== undefined) {
    if (store?.kind === "file") return null;
    if (store?.kind === "server")
      return `${cls.name} keeps its sessions on ${store.name}, a server that does not move with the Berth, so its conversation cannot be copied to another Sector`;
    return `where ${cls.name} keeps its sessions is not known yet, so its conversation cannot be copied to another Sector`;
  }
  return `${cls.name}'s native session is not one file that can be copied (teleport takes ${TELEPORT_CLASSES.join(", ")} and ACP programs that keep sessions in files)`;
}

/** The part of an ACP file store's folder under the home folder, or null when it is elsewhere. */
function acpStoreUnderHome(
  store: Extract<AcpSessionStore, { kind: "file" }>,
): string[] | null {
  return store.dir.startsWith("~/")
    ? store.dir
        .slice(2)
        .split(/[\\/]+/)
        .filter((s) => s !== "")
    : null;
}

/** Where the source's native session file is: claude-code by its project folder, codex by id. */
export function sourceSessionFile(
  cls: ShipClass,
  session: string,
  berth: string,
  home: string,
  platform: Platform,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const store = cls.acp?.sessions;
  if (store?.kind === "file") {
    const f = join(acpStoreDir(store, home, env), store.file(session));
    return existsSync(f) ? f : null;
  }
  if (cls.name === "claude-code") {
    const loc = cls.transcripts?.({ home, cwd: berth, platform });
    if (loc === undefined) return null;
    const f = join(loc.dir, `${session}.jsonl`);
    return existsSync(f) ? f : null;
  }
  if (cls.name === "codex") {
    const walk = (dir: string): string | null => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return null;
      }
      for (const n of names) {
        const full = join(dir, n);
        let d = false;
        try {
          d = statSync(full).isDirectory();
        } catch {
          continue;
        }
        if (d) {
          const inner = walk(full);
          if (inner !== null) return inner;
        } else if (n.endsWith(`-${session}.jsonl`)) return full;
      }
      return null;
    };
    return walk(join(home, ".codex", "sessions"));
  }
  return null;
}

/** Where the copy goes on the target, in the target's spelling. */
export function targetSessionFile(
  cls: ShipClass,
  session: string,
  sourceFile: string,
  sourceHome: string,
  target: { home: string; berth: string; platform: Platform },
): string {
  const p = { platform: target.platform };
  const store = cls.acp?.sessions;
  if (store?.kind === "file") {
    // The target's own store: its default folder there (a variable set on this Sector says
    // nothing about the target's).
    const under = acpStoreUnderHome(store);
    return under === null
      ? joinPath(p, store.dir, store.file(session))
      : joinPath(p, target.home, ...under, store.file(session));
  }
  if (cls.name === "claude-code")
    return joinPath(
      p,
      target.home,
      ".claude",
      "projects",
      claudeProjectFolder(target.berth),
      `${session}.jsonl`,
    );
  const rel = relative(join(sourceHome, ".codex", "sessions"), sourceFile)
    .split(/[\\/]+/)
    .filter((s) => s !== "");
  return joinPath(p, target.home, ".codex", "sessions", ...rel);
}

/**
 * Move a Task to another Sector: check, freeze, copy, arrive, tear down. A finished teleport is
 * not run again; a refusal comes before anything moves.
 */
export async function teleportTask(
  client: Pick<HcClient, "call">,
  input: TeleportInput,
  deps: TeleportDeps,
): Promise<Teleported> {
  const platform = deps.platform ?? (process.platform as Platform);
  const home = deps.home ?? homedir();
  const here = deps.machine ?? thisSector();
  const lo = deps.ledger ?? { platform, home };
  const warnings: string[] = [];
  let root: string;
  try {
    root = findRepoRoot(input.repo, { platform, home });
  } catch (e) {
    throw new TeleportError("repo", problem(e));
  }
  if (sameName(platform)(input.to, here))
    throw new TeleportError(
      "same_sector",
      `${input.task} already runs on ${here}; name another Sector with --to`,
    );
  const records = readRecords(root, lo);
  const last = lastDispatch(records, input.task, platform);
  if (last === null)
    throw new TeleportError(
      "not_dispatched",
      `${input.task} was never dispatched on ${here}`,
    );
  const task = String(last.dispatch.data?.task ?? input.task);
  const d = last.dispatch.data ?? {};

  // The ledger guard: a teleport that finished is not run again.
  const gone = teleportedAway(last.after, task, platform);
  if (gone !== null)
    return {
      task,
      id: gone.id,
      from: here,
      to: gone.to,
      outcome: "already",
      stages: [],
      berth: null,
      terminal: null,
      how: null,
      warnings: [
        `${task} was already teleported to ${gone.to}; nothing changed${sameName(platform)(gone.to, input.to) ? "" : `: teleport it from ${gone.to}`}`,
      ],
    };
  if (taskHistory(records, task, platform).tornDown)
    throw new TeleportError("torn_down", `${task} was torn down on ${here}`);

  // A teleport that stopped half way goes on under its id; its stages are not done twice.
  const mine = teleportRecords(last.after, task, platform);
  const open = [...mine]
    .reverse()
    .find(
      (r) =>
        sameName(platform)(r.data?.to, input.to) && r.data?.stage !== "refused",
    );
  const id =
    typeof open?.data?.id === "string"
      ? open.data.id
      : (deps.makeId ?? randomUUID)();
  const doneStages = new Set(
    mine
      .filter((r) => r.data?.id === id)
      .map((r) => String(r.data?.stage ?? "")),
  );
  const stages: TeleportStage[] = [];
  const record = async (
    stage: TeleportStage,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    stages.push(stage);
    try {
      await appendEvent(
        root,
        {
          kind: TELEPORT_EVENT,
          data: { task, id, from: here, to: input.to, stage, ...extra },
        },
        lo,
      );
    } catch (e) {
      warnings.push(`stage ${stage} not recorded in the ledger: ${problem(e)}`);
    }
  };
  const refuse = async (kind: string, why: string): Promise<never> => {
    await record("refused", { reason: why });
    throw new TeleportError(
      kind,
      `${task} was not teleported: ${why}`,
      "refused",
    );
  };

  // ---- checked: everything is refused here, before anything moves
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v !== "" ? v : undefined;
  const className = str(d.class) ?? "claude-code";
  const cls = (deps.classes ?? SHIP_CLASSES).find((c) => c.name === className);
  if (cls === undefined)
    return refuse("class", `this build has no Ship Class ${className}`);
  const why = teleportClassRefusal(cls);
  if (why !== null) return refuse("class", why);
  if (str(d.route) !== undefined)
    return refuse("local_route", "it runs on a local model route");
  const berth = str(d.berth);
  if (berth === undefined || !existsSync(berth))
    return refuse(
      "no_berth",
      `its isolated copy ${berth ?? "(not recorded)"} is gone`,
    );
  const spacedock = str(d.spacedock);
  if (spacedock === undefined)
    return refuse("spacedock", "its dispatch did not record its spacedock");
  // Dispatch writes its session just before its own record (the real-machine proofs, task
  // P16.SS3.SH1.T2: looking only after it, no real dispatch could be teleported).
  const rec = dispatchSession(records, last.index, task, sameName(platform));
  const pre = preflightSession(rec, {
    home,
    machine: here,
    ...deps.preflight,
    ...(deps.classes === undefined ? {} : { classes: deps.classes }),
  });
  if (pre.status !== "ready" || rec === null)
    return refuse(
      "session",
      `its native session is ${pre.status}: ${pre.detail}`,
    );
  const model = rec.model ?? str(d.model);
  const sourceFile = sourceSessionFile(cls, rec.session, berth, home, platform);
  if (sourceFile === null)
    return refuse("session", `no session file for ${rec.session} on ${here}`);
  let target: TargetCheck;
  try {
    target = await deps.link.check({
      task,
      spacedock,
      class: cls.name,
      id,
      ...(model === undefined ? {} : { model }),
    });
  } catch (e) {
    return refuse("target", `${input.to} could not be checked: ${problem(e)}`);
  }
  if (!target.ok) return refuse("target", target.problems.join("; "));
  if (target.berth === null || target.root === null)
    return refuse("target", `${input.to} named no Berth for ${task}`);
  if (!doneStages.has("checked") && !target.arrived)
    await record("checked", { berth: target.berth });

  // From here something moves: a failure is recorded and what was frozen carries on.
  const ops = createTerminalOps(client);
  const listed = await client.call("terminal.list", { all: true });
  const live = listed.terminals.filter(
    (t) =>
      t.labels?.[LABEL_TASK] === task &&
      t.labels?.[LABEL_SPACEDOCK] === spacedock &&
      t.state !== "finished",
  );
  let interrupted: string | null = null;
  const fail = async (
    stage: TeleportStage,
    kind: string,
    why: string,
  ): Promise<never> => {
    await record("failed", { failed_stage: stage, reason: why });
    // An arrival that failed may still have started the Commander on the target (its answer
    // lost on the way back), so the source stays frozen: running teleport again finishes under
    // the same id, or the target says it never took it. Before that, nothing runs there yet.
    if (stage === "arrived")
      throw new TeleportError(
        kind,
        `${task} was not teleported: ${why}. The Commander on ${here} stays stopped so the Task never runs on two Sectors: run fleetctl teleport ${task} --to ${input.to} again to finish`,
        stage,
      );
    if (interrupted !== null)
      await ops
        .send(
          interrupted,
          `The teleport of ${task} to ${input.to} stopped (${why}). Carry on with Task ${task} here, commit your work and report with fleetctl report.`,
        )
        .catch(() => undefined);
    throw new TeleportError(kind, `${task} was not teleported: ${why}`, stage);
  };

  if (!target.arrived) {
    // ---- frozen
    for (const t of live) {
      try {
        await ops.interrupt(t.address, 10);
        interrupted = t.address;
      } catch (e) {
        return fail(
          "frozen",
          "interrupt",
          `${t.address} could not be interrupted: ${problem(e)}`,
        );
      }
      const sleep =
        deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      const now = deps.now ?? Date.now;
      const every = deps.everyMs ?? 1000;
      const end = now() + (deps.idleTimeoutMs ?? 120_000);
      const looks = Math.ceil((deps.idleTimeoutMs ?? 120_000) / every) + 1;
      let idle = false;
      for (let i = 0; i < looks && !idle; i++) {
        const got = await client
          .call("terminal.get", { terminal: t.address })
          .catch(() => undefined);
        const state = got === undefined ? "exited" : agentState(got);
        idle = state === "idle" || state === "exited";
        if (!idle) {
          if (now() >= end) break;
          await sleep(every);
        }
      }
      if (!idle)
        return fail(
          "frozen",
          "not_idle",
          `${t.address} did not go idle after the interrupt`,
        );
    }
    const git = deps.git ?? runGit;
    const branch = `${BERTH_BRANCH_PREFIX}${task}`;
    const status = git(berth, ["status", "--porcelain"]);
    if (status.code !== 0)
      return fail("frozen", "status", `${berth} cannot be read: ${status.err}`);
    if (status.out !== "") {
      const add = git(berth, ["add", "-A"]);
      const commit =
        add.code === 0
          ? git(berth, [
              "commit",
              "--quiet",
              "-m",
              `WIP: teleport ${task} from ${here} to ${input.to}`,
            ])
          : add;
      if (commit.code !== 0)
        return fail(
          "frozen",
          "commit",
          `its work could not be committed: ${commit.err}`,
        );
    }
    const pushed = (deps.push ?? ((c, b) => pushBranches(c, b)))(berth, [
      branch,
    ]);
    if ("error" in pushed)
      return fail(
        "frozen",
        "push",
        `${branch} could not be pushed: ${pushed.error}`,
      );
    if ("skipped" in pushed && pushed.skipped === "no origin")
      return fail(
        "frozen",
        "push",
        `${berth} has no origin to push ${branch} to`,
      );
    await record("frozen", { branch });

    // ---- copied
    const move: BerthMove = {
      from: berth,
      fromPlatform: platform,
      to: target.berth as string,
      toPlatform: target.platform,
    };
    const remote = targetSessionFile(cls, rec.session, sourceFile, home, {
      home: target.home,
      berth: target.berth as string,
      platform: target.platform,
    });
    const tmp = mkdtempSync(join(tmpdir(), "fleet-teleport-"));
    try {
      const out = join(tmp, `${rec.session}.jsonl`);
      writeFileSync(
        out,
        rewriteSessionText(readFileSync(sourceFile, "utf8"), move).text,
      );
      await deps.link.putFile(out, remote);
    } catch (e) {
      return fail(
        "copied",
        "copy",
        `the session file could not be copied: ${problem(e)}`,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    await record("copied", { file: remote });
  }

  // ---- arrived (the target answers an id it already took with what it did then)
  let arrived: Arrived;
  try {
    arrived = await deps.link.arrive({
      task,
      spacedock,
      id,
      from: here,
      dispatch: d,
      session: {
        class: cls.name,
        session: rec.session,
        ...(model === undefined ? {} : { model }),
      },
    });
  } catch (e) {
    return fail(
      "arrived",
      "arrive",
      `${input.to} did not take it: ${problem(e)}`,
    );
  }
  warnings.push(...arrived.warnings.map((w) => `${input.to}: ${w}`));
  if (!doneStages.has("arrived"))
    await record("arrived", {
      berth: arrived.berth,
      terminal: arrived.terminal,
      how: arrived.how,
    });

  // ---- done: the source terminal closes and its Berth is returned; the branch stays
  for (const t of live)
    await (deps.close ?? closeAgent)(client, t.address).catch((e) =>
      warnings.push(`${t.address} was not closed: ${problem(e)}`),
    );
  try {
    (deps.freeBerth ?? ((r, k) => void returnBerth(r, k, { platform, home })))(
      root,
      task,
    );
  } catch (e) {
    warnings.push(`the Berth on ${here} was not returned: ${problem(e)}`);
  }
  await record("done", { berth: arrived.berth, terminal: arrived.terminal });
  return {
    task,
    id,
    from: here,
    to: input.to,
    outcome: "moved",
    stages,
    berth: arrived.berth,
    terminal: arrived.terminal,
    how: arrived.how,
    warnings,
  };
}
