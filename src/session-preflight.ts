// Recovery preflight (task P16.SS1.SH1.T2): can a Task's native session be resumed? Read-only.
//
// For a Task that has a recorded `ship.session` (task P16.SS1.SH1.T1) the answer is one of:
//   ready       the session's own file or listing is there and holds a turn
//   empty       it is there but holds nothing to resume (no assistant turn yet)
//   missing     it is not there any more (the file was deleted, the session was removed)
//   unavailable it cannot be checked: nothing recorded, a class that cannot resume, a session
//               recorded on another machine, or the program that lists it did not answer
// Claude Code keeps `<home>/.claude/projects/<folder>/<id>.jsonl`; Codex keeps
// `<home>/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`; OpenCode answers
// `opencode session list --format json`. An ACP class (task P20.SS1.SH1.T2) is checked by its
// program's session store (`acp.sessions`): a file store's file is read; a server store or one not
// known yet goes by the ACP host's record in the Berth (`.fleet/acp-session.json`, its `turns`).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acpStoreDir, type ShipClass, shipClassNamed } from "./adapters.ts";
import { thisSector } from "./fleet-home.ts";
import type { LedgerRecord } from "./ledger.ts";
import { readAcpRecord, SESSION_EVENT } from "./native-session.ts";

export type SessionStatus = "ready" | "empty" | "missing" | "unavailable";

export interface SessionPreflight {
  status: SessionStatus;
  /** The class that recorded it, or null when nothing was recorded. */
  class: string | null;
  /** The recorded session id, or null. */
  id: string | null;
  /** Why, in words. */
  detail: string;
  /** The command that resumes it, as words, when ready. */
  resume: string[] | null;
}

export interface PreflightDeps {
  home?: string;
  /** This machine's name; default `thisSector()`. */
  machine?: string;
  /** Runs `opencode ...`; returns stdout or null. Tests pass a fake. */
  run?: (argv: string[]) => string | null;
  classes?: readonly ShipClass[];
  /** The environment an ACP file store's variable is read from; default `process.env`. */
  env?: Record<string, string | undefined>;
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

function none(
  status: SessionStatus,
  cls: string | null,
  id: string | null,
  detail: string,
): SessionPreflight {
  return { status, class: cls, id, detail, resume: null };
}

/** A transcript's state: any assistant turn makes it worth resuming. */
function transcriptStatus(file: string): "ready" | "empty" {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "empty";
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const l = JSON.parse(line) as {
        type?: unknown;
        payload?: { type?: unknown; role?: unknown };
      };
      if (l.type === "assistant") return "ready";
      if (l.type === "event_msg" && l.payload?.type === "agent_message")
        return "ready";
      // Codex 0.172 writes the answer only as a response item (task P16.SS1.SH1.T4).
      if (
        l.type === "response_item" &&
        l.payload?.type === "message" &&
        l.payload.role === "assistant"
      )
        return "ready";
    } catch {
      // a half-written line
    }
  }
  return "empty";
}

function findFile(dir: string, suffix: string): string | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  for (const n of names) {
    const full = join(dir, n);
    let isDir: boolean;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir) {
      const inner = findFile(full, suffix);
      if (inner !== null) return inner;
    } else if (n.endsWith(suffix)) return full;
  }
  return null;
}

/**
 * The newest `ship.session` that belongs to the dispatch at `index` of `records`. Dispatch writes
 * its `ship.session` just before its own `ship.dispatch` record, and a resume writes a new one after
 * it, so the records after the dispatch are searched first, then the one just before it (found on
 * the real machines by task P16.SS1.SH1.T4: looking only after the dispatch, recover and resume
 * found no session for any real dispatch). A record of the same Task that is not a session, met
 * first going back, means this dispatch wrote none.
 */
export function dispatchSession(
  records: readonly LedgerRecord[],
  index: number,
  task: string,
  same: (a: unknown, b: string) => boolean,
): ReturnType<typeof recordedSession> {
  const after = recordedSession(records.slice(index + 1), task, same);
  if (after !== null) return after;
  for (let i = index - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (!same(r.data?.task, task)) continue;
    return r.kind === SESSION_EVENT ? recordedSession([r], task, same) : null;
  }
  return null;
}

/** The newest `ship.session` record for a Task, from the ledger's records. */
export function recordedSession(
  records: readonly LedgerRecord[],
  task: string,
  same: (a: unknown, b: string) => boolean,
): {
  class: string;
  session: string;
  berth: string;
  sector: string | null;
  /** The model asked for at dispatch (task P16.SS1.SH1.T3), when it was recorded. */
  model?: string;
} | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind !== SESSION_EVENT || !same(r.data?.task, task)) continue;
    const d = r.data ?? {};
    if (
      typeof d.class === "string" &&
      typeof d.session === "string" &&
      typeof d.berth === "string"
    )
      return {
        class: d.class,
        session: d.session,
        berth: d.berth,
        sector: typeof d.sector === "string" ? d.sector : null,
        ...(typeof d.model === "string" ? { model: d.model } : {}),
      };
  }
  return null;
}

/**
 * An ACP class's session (task P20.SS1.SH1.T2), by where its program keeps sessions:
 *   - a file store: the session's file is read as any transcript (missing, empty, ready);
 *   - a server store (OpenClaw's gateway, Agent Zero) or one not known yet: fleetctl cannot read
 *     it, so the ACP host's own record in the Berth says whether a turn ended in that session;
 *     `session/load` checks the session itself when it is resumed, and a load that fails falls
 *     back to a fresh launch.
 */
function acpPreflight(
  cls: ShipClass,
  rec: NonNullable<ReturnType<typeof recordedSession>>,
  deps: PreflightDeps,
): SessionPreflight {
  const { class: name, session: id } = rec;
  const resume = ["fleetctl", "acp-host", "--class", name, "--session", id];
  const ready = (detail: string): SessionPreflight => ({
    status: "ready",
    class: name,
    id,
    detail,
    resume,
  });
  const store = cls.acp?.sessions;
  if (store?.kind === "file") {
    const file = join(
      acpStoreDir(store, deps.home ?? homedir(), deps.env ?? process.env),
      store.file(id),
    );
    if (!existsSync(file))
      return none("missing", name, id, `no session file ${file}`);
    return transcriptStatus(file) === "ready"
      ? ready(`session file ${file}`)
      : none("empty", name, id, `session file ${file} holds no turn yet`);
  }
  const where =
    store === undefined
      ? `${name} keeps its sessions where fleetctl does not read them`
      : `${name} keeps its sessions on ${store.name}`;
  const host = readAcpRecord(rec.berth);
  if (host === null)
    return none(
      "unavailable",
      name,
      id,
      `${where}, and the ACP host's record in ${rec.berth} is gone`,
    );
  if (host.session !== id)
    return none(
      "unavailable",
      name,
      id,
      `${where}, and the ACP host's record in the Berth names session ${host.session}`,
    );
  if (host.turns === 0)
    return none(
      "empty",
      name,
      id,
      `${where}; no turn has ended in it yet (the ACP host's record)`,
    );
  return ready(
    `${where}; the ACP host recorded ${host.turns === null ? "it" : `${host.turns} turn${host.turns === 1 ? "" : "s"}`} in it, and session/load checks it on resume`,
  );
}

/** Checks one recorded session. Reads only. */
export function preflightSession(
  rec: ReturnType<typeof recordedSession>,
  deps: PreflightDeps = {},
): SessionPreflight {
  if (rec === null)
    return none("unavailable", null, null, "no native session was recorded");
  const { class: name, session: id } = rec;
  const here = deps.machine ?? thisSector();
  if (rec.sector !== null && rec.sector !== here)
    return none(
      "unavailable",
      name,
      id,
      `recorded on ${rec.sector}, and this is ${here}`,
    );
  const cls = shipClassNamed(name, deps.classes);
  if (cls?.resume === undefined)
    return none(
      "unavailable",
      name,
      id,
      `${name} has no resume entry, so it cannot be resumed`,
    );
  const home = deps.home ?? homedir();
  const resume = [cls.program, ...cls.resume.resumeArgs(id)];
  const ready = (detail: string): SessionPreflight => ({
    status: "ready",
    class: name,
    id,
    detail,
    resume,
  });

  if (
    cls.resume.fixedFlag !== undefined ||
    cls.resume.find === "codex-rollout"
  ) {
    let file: string | null;
    if (cls.resume.find === "codex-rollout")
      file = findFile(join(home, ".codex", "sessions"), `-${id}.jsonl`);
    else {
      const loc = cls.transcripts?.({ home, cwd: rec.berth });
      if (loc === undefined)
        return none("unavailable", name, id, `${name} has no transcript place`);
      const direct = join(loc.dir, `${id}.jsonl`);
      file = null;
      try {
        statSync(direct);
        file = direct;
      } catch {
        file = null;
      }
    }
    if (file === null)
      return none("missing", name, id, `no session file for ${id}`);
    return transcriptStatus(file) === "ready"
      ? ready(`session file ${file}`)
      : none("empty", name, id, `session file ${file} holds no turn yet`);
  }

  if (cls.resume.find === "acp-host") return acpPreflight(cls, rec, deps);

  if (cls.resume.find === "opencode-session") {
    const out = (deps.run ?? runProgram)([
      "opencode",
      "session",
      "list",
      "--format",
      "json",
    ]);
    if (out === null)
      return none(
        "unavailable",
        name,
        id,
        "opencode did not list its sessions",
      );
    try {
      const list = JSON.parse(out) as { id?: unknown }[];
      return list.some((s) => s.id === id)
        ? ready(`listed by opencode`)
        : none("missing", name, id, `opencode does not list ${id}`);
    } catch {
      return none("unavailable", name, id, "opencode's list was not JSON");
    }
  }
  return none("unavailable", name, id, "no way to check this class");
}
