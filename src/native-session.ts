// A Commander's native session, recorded at dispatch (task P16.SS1.SH1.T1).
//
// Claude Code is given its session id at launch, so the id is known before the first turn.
// Codex and OpenCode make their own, so dispatch looks for it after the program started:
//   - Codex writes `<home>/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`; its first
//     line is `session_meta` with the id and the folder it runs in.
//   - OpenCode answers `opencode session list --format json` with each session's id,
//     directory and creation time (ms).
// A class without a `resume` entry records nothing, and dispatch says so.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionFind, ShipClass } from "./adapters.ts";

export const SESSION_EVENT = "ship.session";

/** Same folder, whatever the slash, drive-letter case or trailing slash. */
function sameFolder(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "");
  return n(a).toLowerCase() === n(b).toLowerCase();
}

export interface FindOptions {
  /** The folder the program runs in (the Berth). */
  cwd: string;
  /** Epoch ms at which it was launched; older sessions are not its own. */
  since: number;
  home?: string;
  /** Runs `opencode` with these arguments; returns stdout or null. Tests pass a fake. */
  run?: (argv: string[]) => string | null;
  /** Lists rollout files: tests pass a fake. */
  sessionsDir?: string;
}

function runProgram(argv: string[]): string | null {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
    shell: process.platform === "win32",
  });
  return r.error || r.status !== 0 ? null : r.stdout;
}

function* rolloutFiles(dir: string): Generator<string> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const full = join(dir, n);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* rolloutFiles(full);
    else if (/^rollout-.*\.jsonl$/.test(n)) yield full;
  }
}

/** Most of a first line read: Codex's `session_meta` holds its instructions (19 KB in 0.172). */
const FIRST_LINE_MAX = 4 * 1024 * 1024;

/** The file's first line, read in pieces until its newline (or `FIRST_LINE_MAX`, or the end). */
function firstLine(file: string): string {
  const fd = openSync(file, "r");
  try {
    const parts: Buffer[] = [];
    let at = 0;
    while (at < FIRST_LINE_MAX) {
      const buf = Buffer.alloc(65536);
      const n = readSync(fd, buf, 0, buf.length, at);
      if (n <= 0) break;
      const nl = buf.subarray(0, n).indexOf(10);
      if (nl >= 0) {
        parts.push(buf.subarray(0, nl));
        break;
      }
      parts.push(buf.subarray(0, n));
      at += n;
    }
    return Buffer.concat(parts).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The id of the newest Codex rollout started in `cwd` since the launch, else null. */
export function findCodexRollout(o: FindOptions): string | null {
  const dir = o.sessionsDir ?? join(o.home ?? homedir(), ".codex", "sessions");
  let best: { id: string; mtime: number } | null = null;
  for (const file of rolloutFiles(dir)) {
    let mtime: number;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (mtime < o.since) continue;
    try {
      const meta = JSON.parse(firstLine(file)) as {
        type?: string;
        payload?: { id?: unknown; cwd?: unknown };
      };
      const p = meta.payload;
      if (
        meta.type === "session_meta" &&
        typeof p?.id === "string" &&
        typeof p.cwd === "string" &&
        sameFolder(p.cwd, o.cwd) &&
        (best === null || mtime > best.mtime)
      )
        best = { id: p.id, mtime };
    } catch {
      // a file still being written: not this one yet
    }
  }
  return best?.id ?? null;
}

/** The id of the newest OpenCode session in `cwd` created since the launch, else null. */
export function findOpencodeSession(o: FindOptions): string | null {
  const out = (o.run ?? runProgram)([
    "opencode",
    "session",
    "list",
    "--format",
    "json",
  ]);
  if (out === null) return null;
  try {
    const list = JSON.parse(out) as {
      id?: unknown;
      directory?: unknown;
      created?: unknown;
    }[];
    let best: { id: string; created: number } | null = null;
    for (const s of list) {
      if (
        typeof s.id === "string" &&
        typeof s.directory === "string" &&
        typeof s.created === "number" &&
        s.created >= o.since &&
        sameFolder(s.directory, o.cwd) &&
        (best === null || s.created > best.created)
      )
        best = { id: s.id, created: s.created };
    }
    return best?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Where the ACP host (src/acp-host.ts) writes the session its program made or loaded, inside
 * the Berth (`/.fleet/` is ignored there): `{ class, session, at }`, `at` in epoch ms.
 */
export const ACP_SESSION_FILE = [".fleet", "acp-session.json"] as const;

/** The ACP session the host in `cwd` wrote since the launch, else null. */
export function findAcpSession(o: FindOptions): string | null {
  try {
    const raw = JSON.parse(
      readFileSync(join(o.cwd, ...ACP_SESSION_FILE), "utf8"),
    ) as { session?: unknown; at?: unknown };
    if (typeof raw.session !== "string" || raw.session === "") return null;
    if (typeof raw.at === "number" && raw.at < o.since) return null;
    return raw.session;
  } catch {
    return null;
  }
}

/**
 * The ACP host's record in a Berth: the session it holds and the turns ended in it (a loaded
 * history counts as one), or null when there is none. `turns` is absent in a record from a host
 * older than task P20.SS1.SH1.T2.
 */
export function readAcpRecord(
  berth: string,
): { session: string; turns: number | null } | null {
  try {
    const raw = JSON.parse(
      readFileSync(join(berth, ...ACP_SESSION_FILE), "utf8"),
    ) as { session?: unknown; turns?: unknown };
    if (typeof raw.session !== "string" || raw.session === "") return null;
    return {
      session: raw.session,
      turns: typeof raw.turns === "number" ? raw.turns : null,
    };
  } catch {
    return null;
  }
}

function findSession(find: SessionFind, o: FindOptions): string | null {
  if (find === "codex-rollout") return findCodexRollout(o);
  if (find === "acp-host") return findAcpSession(o);
  return findOpencodeSession(o);
}

/** What dispatch does about the session before launch: the id to fix, or how to find it later. */
export type SessionPlan =
  | { kind: "none"; say: string }
  | { kind: "fixed"; session: string; extraArgs: string[] }
  | { kind: "find"; find: SessionFind };

export function planSession(
  cls: ShipClass,
  make: () => string = randomUUID,
): SessionPlan {
  const r = cls.resume;
  if (r === undefined)
    return {
      kind: "none",
      say: `${cls.name} has no resume entry: its native session is not recorded`,
    };
  if (r.fixedFlag !== undefined) {
    const session = make();
    return { kind: "fixed", session, extraArgs: [r.fixedFlag, session] };
  }
  if (r.find !== undefined) return { kind: "find", find: r.find };
  return {
    kind: "none",
    say: `${cls.name}'s resume entry says neither how to fix nor how to find the session`,
  };
}

/** Looks for the session until `waitMs` has passed; null when it never showed. */
export async function waitForSession(
  find: SessionFind,
  o: FindOptions,
  opts: {
    waitMs?: number;
    everyMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<string | null> {
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const end = now() + (opts.waitMs ?? 15_000);
  // A clock that does not move (a test's) must not hold dispatch for ever: count the looks too.
  const everyMs = opts.everyMs ?? 1000;
  const looks = Math.ceil((opts.waitMs ?? 15_000) / everyMs) + 1;
  for (let i = 0; i < looks; i++) {
    const id = findSession(find, o);
    if (id !== null) return id;
    if (now() >= end) return null;
    await sleep(everyMs);
  }
  return null;
}
