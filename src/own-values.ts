// `fleetctl screen own`: this machine's own live values, worked out from its own records (task P30.SS1.SH1.T32).
//
// On 24 Dec 2026 the Mac, which holds the live store, was off the network from 09:17. FleetView on the PC then drew the
// PC's own decisions, tasks and agents as they were at 04:36, though every one of them is on the PC's own disk. While the
// store does not answer, the window runs this program every few seconds and puts what it prints over its values.
//
// The values are the ones the watcher's feed puts (src/livestore-keys.ts), made the way `livestore rebuild` makes them: from
// the ledgers and plans, with the terminals the core lists now. No other machine, no store and no network is asked.
//
// Only what changed since the window's last answer is printed. What it was given is kept as hashes in
// `<fleet home>/live/own/<window>.json`; `--after` names the answer the window holds, and any other number gets everything
// again. A long answer comes in several (`more`), the decisions and lists first and the tasks last.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { cachedStraysFor, readStrayCache } from "./clones.ts";
import { decisionsDir, fileOnlyDecisions } from "./decision-files.ts";
import { directorView } from "./director-set-cli.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import { landingRows } from "./land.ts";
import { ledgerPath } from "./ledger.ts";
import { type CoreLook, coreLook } from "./livestore-agents.ts";
import { readJson, writeJson } from "./livestore-feed.ts";
import { readJoin } from "./livestore-health.ts";
import {
  agentPassChanges,
  applyChange,
  type Bucket,
  holdValue,
  idToken,
  type LogLine,
  nameToken,
  type PlanItem,
} from "./livestore-keys.ts";
import { desiredState } from "./livestore-rebuild.ts";
import { Summaries } from "./livestore-summary.ts";
import { type Plan, planPath } from "./plan-store.ts";
import { getVersion } from "./version.ts";

/** The first line of an answer; the second is its head, then one line per value: `[bucket, key, value]` or `[bucket, key]`. */
export const OWN_MAGIC = "FVOWN1";
/** About how long one answer may be; the rest comes with the next. */
export const OWN_CHARS = 900_000;
/** The newest log lines of the project in view that are given. */
const LOG_LINES = 400;
/** What a window was given is forgotten after a day without a question. */
const KEEP_MS = 24 * 60 * 60_000;

export interface OwnHead {
  /** Names this answer: the next question gives it as `--after`. */
  rev: string;
  /** Everything is given, from the first line on: what the window holds and does not get is not there any more. */
  full: boolean;
  /** The rest comes with the next answer. */
  more: boolean;
  machine: string;
  at: string;
  /** The spacedock whose tasks, agents and log are in it. */
  view: string | null;
  /** Whether the terminals could be read: when not, nothing is said of which agents run. */
  terminals: boolean;
  /** The machines the core knows and whether each is connected now; null when the core did not answer. */
  machines: { name: string; host: string; connected: boolean }[] | null;
}

export interface OwnAsk {
  fleetHome: string;
  /** The window, as a file name. */
  id: string;
  after?: string | null;
  view?: string | null;
}

export interface OwnSeams {
  connect?: ConnectOptions | null;
  look?: (spacedocks: string[]) => Promise<CoreLook>;
  spacedocks?: () => { name: string; path: string; portable?: string }[];
  now?: () => number;
  chars?: number;
}

interface Given {
  rev: string;
  sig: string;
  more: boolean;
  /** A run of answers that began with everything, not ended yet. */
  full: boolean;
  /** A hash of each value given, by `<bucket>/<key>`. */
  keys: Record<string, string>;
  /** Since when each running agent has its status. */
  live: Record<string, { status: string; at: string }>;
}

const hashOf = (text: string): string =>
  createHash("sha1").update(text).digest("base64").slice(0, 16);

const stamp = (file: string): string => {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "-";
  }
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};

/** The files of windows that asked nothing for a day. */
function forgetOld(dir: string, now: number): void {
  try {
    for (const n of readdirSync(dir))
      if (now - statSync(join(dir, n)).mtimeMs > KEEP_MS)
        rmSync(join(dir, n), { force: true });
  } catch {
    // another program took it, or there is no folder yet
  }
}

/** The answer's text. Throws a plain sentence when it cannot be given. */
export async function ownAnswer(
  ask: OwnAsk,
  s: OwnSeams = {},
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(ask.id))
    throw new Error("--id takes letters, digits, - and _ (at most 64)");
  const joined = readJoin(ask.fleetHome);
  if (joined === null)
    throw new Error(
      "this machine has not joined the live store (fleetctl livestore join)",
    );
  const now = (s.now ?? Date.now)();
  const at = new Date(now).toISOString();
  const machine = nameToken(joined.machine);
  const view = ask.view ? nameToken(ask.view) : null;
  const docks = (
    s.spacedocks ?? (() => listSpacedocks({ fleetHome: ask.fleetHome }))
  )();
  const names = docks.map((d) => d.name);
  const look = await (s.look ?? ((n: string[]) => coreLook(s.connect, n)))(
    names,
  );

  const dir = join(ask.fleetHome, "live", "own");
  const file = join(dir, `${ask.id}.json`);
  const kept = readJson<Partial<Given>>(file, {});
  const known = Boolean(ask.after) && kept.rev === ask.after;
  const given: Given = {
    rev: known ? String(kept.rev) : "",
    sig: known ? String(kept.sig) : "",
    more: known && kept.more === true,
    full: known ? kept.full === true : true,
    keys: known ? (kept.keys ?? {}) : {},
    live: kept.live ?? {},
  };
  const head = (rev: string, full: boolean, more: boolean): string =>
    `${OWN_MAGIC}\n${JSON.stringify({
      rev,
      full,
      more,
      machine,
      at,
      view,
      terminals: look.agents !== null,
      machines: look.machines,
    } satisfies OwnHead)}`;

  // Nothing it is made of moved: the records are not read. The day is in it, for a summary drops what is a week old.
  const sig = hashOf(
    JSON.stringify([
      view,
      at.slice(0, 10),
      look.agents,
      docks.map((d) => [
        d.name,
        d.path,
        stamp(ledgerPath(d.path)),
        stamp(planPath(d.path)),
        stamp(decisionsDir(d.path)), // each file is renamed into it, which moves its time
        landingRows(d.path),
      ]),
    ]),
  );
  if (known && !given.more && given.sig === sig)
    return head(given.rev, false, false);

  const want = desiredState(machine, docks);
  const values = want.values;
  // A decision with its file here and no place in the plan (it came with git from a machine whose plan has it): `hold list`
  // shows it, so the page does.
  for (const d of docks) {
    const where = `${machine}.${nameToken(d.name)}.`;
    const items = [...values.keys()]
      .filter((k) => k.startsWith(`tasks/${where}`))
      .map((k) => ({ id: k.slice(`tasks/${where}`.length) }));
    for (const r of fileOnlyDecisions(d.path, { items } as unknown as Plan)) {
      const { id, title, origin_title: _t, held_on: _h, ...hold } = r;
      const status = r.state === "answered" ? "done" : "blocked";
      values.set(
        `decisions/${where}${idToken(id)}`,
        holdValue({ id, title, status, hold } as unknown as PlanItem),
      );
    }
  }
  const live: Given["live"] = {};
  const current = (b: Bucket, k: string) => values.get(`${b}/${k}`);
  for (const p of look.agents ?? [])
    for (const a of p.agents) {
      const where = { machine, spacedock: nameToken(p.spacedock) };
      for (const c of agentPassChanges(where, [a], at, current)) {
        if (c.op !== "put") continue;
        // Its status is as old as it is, or each answer would give every agent again.
        const id = `${c.bucket}/${c.key}`;
        const was = given.live[id];
        const since = was?.status === a.status ? was.at : at;
        live[id] = { status: a.status, at: since };
        const v = obj(c.value);
        const before = obj(current("agents", c.key)).at;
        applyChange(values, [], {
          ...c,
          value: {
            ...v,
            at: typeof before === "string" && before > since ? before : since,
            live: { ...obj(v.live), at: since },
          },
        });
      }
    }

  let strays: ReturnType<typeof readStrayCache> = {};
  try {
    strays = readStrayCache({ fleetHome: ask.fleetHome });
  } catch {
    // no scan yet
  }
  for (const d of docks) {
    const id = `spacedocks/${machine}.${nameToken(d.name)}.listing`;
    const remote = cachedStraysFor(strays, d.path).remote;
    let director: unknown;
    try {
      const charter = join(d.path, ".fleet", "ops.toml");
      if (stamp(charter) !== "-")
        director = directorView(charter, ask.fleetHome);
    } catch {
      // no charter there, or it cannot be read
    }
    values.set(id, {
      ...obj(values.get(id)),
      ...(d.portable ? { portable: d.portable } : {}),
      ...(remote !== "" ? { remote } : {}),
      ...(director !== undefined ? { director } : {}),
    });
  }
  const summaries = new Summaries(() => now);
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    summaries.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  const named = new Set<string>();
  for (const c of summaries.changes()) {
    if (c.op !== "put") continue;
    applyChange(values, [], c);
    const v = obj(c.value) as { open?: string[]; recent?: string[] };
    const where = c.key.slice(0, c.key.lastIndexOf("."));
    for (const d of [...(v.open ?? []), ...(v.recent ?? [])])
      named.add(`decisions/${where}.${d}`);
  }
  values.set(`fleet/${machine}._.machine`, {
    version: getVersion(),
    os: process.platform,
    reachable: true,
  });

  // What a page needs of it, the short and urgent first.
  const inView = (id: string): boolean =>
    view !== null &&
    id.slice(id.indexOf("/") + 1).startsWith(`${machine}.${view}.`);
  const rank = (id: string): number => {
    if (id.startsWith("fleet/") || id.startsWith("spacedocks/")) return 0;
    if (named.has(id)) return 1;
    if (!inView(id)) return -1;
    return id.startsWith("agents/")
      ? 2
      : id.startsWith("tasks/")
        ? 4
        : id.startsWith("decisions/")
          ? 3
          : -1;
  };
  const list: [number, string, unknown][] = [];
  for (const [id, v] of values) {
    const r = rank(id);
    if (r >= 0) list.push([r, id, v]);
  }
  if (view !== null) {
    const lines: [string, LogLine][] = [];
    for (const [k, line] of want.log)
      if (k.startsWith(`log.${machine}.${view}.`)) lines.push([k, line]);
    for (const [k, line] of lines.slice(-LOG_LINES))
      list.push([2, `log/${k.slice("log.".length)}`, line]);
  }
  list.sort((a, b) => a[0] - b[0]);

  const most = s.chars ?? OWN_CHARS;
  const out: string[] = [];
  const keys = { ...given.keys };
  let chars = 0;
  let more = false;
  // Gone from the records, and not only from what this page needs.
  for (const id of Object.keys(keys))
    if (!id.startsWith("log/") && !values.has(id)) {
      delete keys[id];
      out.push(JSON.stringify(split(id)));
    }
  for (const [, id, v] of list) {
    const text = JSON.stringify([...split(id), v]);
    const h = hashOf(text);
    if (keys[id] === h) continue;
    if (chars > 0 && chars + text.length > most) {
      more = true;
      break;
    }
    keys[id] = h;
    chars += text.length;
    out.push(text);
  }
  const rev = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  mkdirSync(dir, { recursive: true });
  if (!known) forgetOld(dir, now);
  writeJson(file, {
    rev,
    sig,
    more,
    full: given.full && more,
    keys,
    live,
  } satisfies Given);
  return [head(rev, given.full, more), ...out].join("\n");
}

function split(id: string): [string, string] {
  const cut = id.indexOf("/");
  return [id.slice(0, cut), id.slice(cut + 1)];
}

const USAGE =
  "Usage: fleetctl screen own --id <window> [--after <rev>] [--view <spacedock>]";

export async function runScreenOwn(
  args: string[],
  out: (s: string) => void,
  err: (s: string) => void,
  s: OwnSeams = {},
): Promise<number> {
  const ask: OwnAsk = { fleetHome: getFleetHome(), id: "" };
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--id" && v !== undefined) ask.id = v;
    else if (args[i] === "--after" && v !== undefined) ask.after = v;
    else if (args[i] === "--view" && v !== undefined) ask.view = v;
    else {
      err(USAGE);
      return 1;
    }
  }
  try {
    out(await ownAnswer(ask, s));
    return 0;
  } catch (e) {
    err(`fleetctl screen own: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
