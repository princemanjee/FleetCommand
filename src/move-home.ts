// Moving the fleet home into the FleetCommand repo (task P8.SS1.SH1.T43). The owner wants
// everything FleetCommand keeps under the repos folder (`W:\Code\Github` on the PC,
// `~/Documents/GitHub` on the Mac), never in the profile: the fleet home becomes
// `<fleet root>/FleetCommand/.fleet/home`, ignored by git.
//
// `fleetctl fleet move-home` copies the old fleet home there (ledger mirror, mailbox, settings,
// secrets, plans, the First Mate's folder, the watcher's files), checks every file by its
// checksum, and deletes nothing. `settings.json` is copied last, after every other file
// checked out, because the fleet home switches by itself once the new one holds it
// (`getFleetHome`). It refuses while a Commander runs, and stops the old watcher first so
// nothing is written mid-copy. On Windows it also copies `C:\fc-work` (old logs and screen
// shots) into `<FleetCommand>/.fleet/fc-work`. `fleetctl fleet leftovers` lists what is left
// outside the repos folder, with sizes, for the owner to approve deleting. Standard library only.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
} from "node:fs";
import {
  FLEET_HOME_ENV,
  legacyFleetHome,
  repoFleetHome,
} from "./fleet-home.ts";
import { homedir } from "node:os";
import { joinPath, type Platform } from "./paths.ts";

export const MOVE_HOME_USAGE =
  "Usage: fleetctl fleet move-home [--dry-run] [--json] | fleet leftovers [--json]";

const P = { platform: process.platform as Platform };

/** What is not copied: the old berths are git worktrees tied to their path, the lock is the old watcher's. */
const SKIP = new Set(["berths", "tmp", "watcher/watch.pid"]);

/** The old scratch folder on the PC; its logs and shots go into the repo too. */
export const OLD_WORK_DIR = "C:\\fc-work";

export interface MoveHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** The old fleet home; default: `legacyFleetHome()`. */
  from?: string;
  /** The new one; default: `repoFleetHome()`. */
  to?: string;
  /** Extra folders copied into `<FleetCommand>/.fleet/<name>`; default: C:\fc-work on Windows when it is there. */
  extra?: { from: string; to: string }[];
  /** The Commanders running now, by task; default: asked of herdr-core. Throws when the core cannot be asked. */
  commanders?: () => Promise<string[]>;
  /** Stop the old watcher; returns whether one was running. */
  stopWatcher?: (fleetHome: string) => Promise<boolean>;
  /** Start the watcher in the new fleet home; returns a problem or undefined. */
  startWatcher?: (fleetHome: string) => Promise<string | undefined>;
  env?: Record<string, string | undefined>;
}

/** Every file under `dir`, as forward-slash paths relative to it, leaving out `skip`. */
export function filesUnder(
  dir: string,
  skip: Set<string> = new Set(),
): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const abs = rel === "" ? dir : joinPath(P, dir, rel);
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (skip.has(r)) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  if (existsSync(dir)) walk("");
  return out.sort();
}

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Bytes under `path` (a file or a folder); 0 when it is not there. */
export function sizeOf(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const e of readdirSync(path, { withFileTypes: true })) {
    try {
      n += sizeOf(joinPath(P, path, e.name));
    } catch {
      // unreadable: not counted
    }
  }
  return n;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export interface CopyResult {
  copied: string[];
  same: string[];
  /** Files already in the destination with other contents: nothing is copied when there are any. */
  conflicts: string[];
  /** Files whose copy does not match the source. */
  mismatched: string[];
}

/**
 * Copy every file of `from` into `to` and check each copy by checksum. A file already there
 * with the same contents is left; one with other contents stops the copy before anything is
 * written. `last` names files copied only after every other one checked out.
 */
export function copyVerified(
  from: string,
  to: string,
  o: { skip?: Set<string>; last?: string[]; dryRun?: boolean } = {},
): CopyResult {
  const files = filesUnder(from, o.skip);
  const r: CopyResult = { copied: [], same: [], conflicts: [], mismatched: [] };
  const todo: string[] = [];
  for (const f of files) {
    const dst = joinPath(P, to, f);
    if (!existsSync(dst)) todo.push(f);
    else if (sha(dst) === sha(joinPath(P, from, f))) r.same.push(f);
    else r.conflicts.push(f);
  }
  if (r.conflicts.length > 0 || o.dryRun) {
    if (o.dryRun) r.copied = todo;
    return r;
  }
  const last = new Set(o.last ?? []);
  const copy = (f: string): void => {
    const src = joinPath(P, from, f);
    const dst = joinPath(P, to, f);
    mkdirSync(joinPath(P, dst, ".."), { recursive: true });
    copyFileSync(src, dst);
    try {
      const st = statSync(src);
      utimesSync(dst, st.atime, st.mtime);
    } catch {
      // the times are a courtesy
    }
    if (sha(dst) === sha(src)) r.copied.push(f);
    else r.mismatched.push(f);
  };
  for (const f of todo) if (!last.has(f)) copy(f);
  if (r.mismatched.length > 0) return r;
  for (const f of todo) if (last.has(f)) copy(f);
  return r;
}

export interface Leftover {
  path: string;
  bytes: number;
  what: string;
}

/** What is left outside the repos folder, with sizes, for the owner to approve deleting. */
export function leftovers(o: { from?: string } = {}): Leftover[] {
  const from = o.from ?? legacyFleetHome();
  const out: Leftover[] = [];
  const add = (path: string, what: string): void => {
    if (existsSync(path)) out.push({ path, bytes: sizeOf(path), what });
  };
  const berths = joinPath(P, from, "berths");
  if (existsSync(from)) {
    const total = sizeOf(from);
    const b = sizeOf(berths);
    out.push({
      path: from,
      bytes: total - b,
      what: "the old fleet home (copied into the repo by fleetctl fleet move-home)",
    });
  }
  add(
    berths,
    "the old berths folder: git worktrees of tasks long done (remove each with git worktree remove in its repo)",
  );
  if (process.platform === "win32")
    add(
      OLD_WORK_DIR,
      "old scripts, test logs and screen shots (copied into the repo)",
    );
  // Backups of the old fleet home made by hand (`FleetCommand.bak-1120`).
  const parent = joinPath(P, from, "..");
  const leaf = from.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (leaf !== "" && existsSync(parent))
    for (const e of readdirSync(parent, { withFileTypes: true }))
      if (e.isDirectory() && e.name.startsWith(`${leaf}.bak`))
        add(joinPath(P, parent, e.name), "a backup copy of the old fleet home");
  // Old copies of the program that `upgrade` left beside the installed one.
  const bin = joinPath(P, homedir(), "bin");
  if (existsSync(bin)) {
    const olds = readdirSync(bin).filter((n) =>
      /^fleetctl(\.exe)?\.(old|bak|pre|t\d)/.test(n),
    );
    if (olds.length > 0)
      out.push({
        path: joinPath(P, bin, "fleetctl.*"),
        bytes: olds.reduce((n, f) => n + sizeOf(joinPath(P, bin, f)), 0),
        what: `${olds.length} old copies of fleetctl left by upgrades (not the installed fleetctl itself)`,
      });
  }
  return out;
}

async function defaultCommanders(): Promise<string[]> {
  const { connectHc } = await import("./herdr/transport.ts");
  const { createHcClient } = await import("./herdr/client.ts");
  const session = await connectHc();
  try {
    const client = createHcClient(session);
    await client.hello();
    const r = await client.call("terminal.list", {
      labels: { "fleet.role": "commander" },
    });
    return r.terminals
      .filter((t) => !t.address.includes("/"))
      .filter((t) => t.exit_code === undefined || t.exit_code === null)
      .filter((t) => t.finished_ms === undefined || t.finished_ms === null)
      .map((t) => t.labels["fleet.task"] ?? t.address);
  } finally {
    session.close?.();
  }
}

async function defaultStartWatcher(home: string): Promise<string | undefined> {
  const { connectHc } = await import("./herdr/transport.ts");
  const { createHcClient } = await import("./herdr/client.ts");
  const { startWatcherTerminal } = await import("./watch-cli.ts");
  const session = await connectHc();
  try {
    const client = createHcClient(session);
    await client.hello();
    const r = await startWatcherTerminal(client, home);
    return r.ok ? undefined : r.problem;
  } finally {
    session.close?.();
  }
}

/** `fleetctl fleet move-home [--dry-run] [--json]`; returns the exit code. */
export async function runMoveHome(
  args: string[],
  o: MoveHomeOptions,
): Promise<number> {
  if (args.some((a) => a !== "--dry-run" && a !== "--json")) {
    o.err(MOVE_HOME_USAGE);
    return 1;
  }
  const dryRun = args.includes("--dry-run");
  const json = args.includes("--json");
  const env = o.env ?? process.env;
  const from = o.from ?? legacyFleetHome();
  const to = o.to ?? repoFleetHome();
  const fail = (line: string): number => {
    o.err(`fleetctl fleet move-home: ${line}`);
    return 1;
  };
  if (to === null)
    return fail(
      "no FleetCommand repo found in W:\\Code\\Github, ~/Documents/GitHub or $FLEET_ROOT; set FLEET_ROOT to the folder that holds it",
    );
  if (o.from === undefined && (env[FLEET_HOME_ENV] ?? "").trim() !== "")
    return fail(
      `${FLEET_HOME_ENV} names a fleet home (${env[FLEET_HOME_ENV]}); unset it first, or it keeps overriding the one in the repo`,
    );
  if (!existsSync(joinPath(P, from, "settings.json"))) {
    o.out(`nothing to move: ${from} holds no fleet; the fleet home is ${to}`);
    return 0;
  }
  let running: string[];
  try {
    running = await (o.commanders ?? defaultCommanders)();
  } catch (e) {
    return fail(
      `could not ask herdr-core which Commanders run (${e instanceof Error ? e.message : String(e)}); start the core and run it again`,
    );
  }
  if (running.length > 0)
    return fail(
      `${running.length} Commander${running.length === 1 ? "" : "s"} running (${running.join(", ")}); move the fleet home when none is`,
    );
  const extra =
    o.extra ??
    (process.platform === "win32" && existsSync(OLD_WORK_DIR)
      ? [{ from: OLD_WORK_DIR, to: joinPath(P, to, "..", "fc-work") }]
      : []);

  const stoppedWatcher =
    !dryRun && (await (o.stopWatcher ?? defaultStopWatcher)(from));
  const home = copyVerified(from, to, {
    skip: SKIP,
    last: ["settings.json"],
    dryRun,
  });
  const extras = extra.map((x) => ({
    ...x,
    result: copyVerified(x.from, x.to, { dryRun }),
  }));
  const problems: string[] = [];
  for (const [where, r] of [
    [to, home] as const,
    ...extras.map((x) => [x.to, x.result] as const),
  ]) {
    if (r.conflicts.length > 0)
      problems.push(
        `${r.conflicts.length} file(s) already in ${where} with other contents, nothing copied there: ${r.conflicts.slice(0, 5).join(", ")}`,
      );
    if (r.mismatched.length > 0)
      problems.push(
        `${r.mismatched.length} copy(ies) in ${where} do not match the original: ${r.mismatched.slice(0, 5).join(", ")}`,
      );
  }
  const switched =
    !dryRun &&
    problems.length === 0 &&
    existsSync(joinPath(P, to, "settings.json"));
  let watcher: string | undefined;
  if (switched && stoppedWatcher)
    watcher = await (o.startWatcher ?? defaultStartWatcher)(to);
  else if (!switched && stoppedWatcher)
    watcher = await (o.startWatcher ?? defaultStartWatcher)(from);
  const left = leftovers({ from });
  const summary = {
    from,
    to,
    dryRun,
    switched,
    copied: home.copied.length,
    unchanged: home.same.length,
    extra: extras.map((x) => ({
      from: x.from,
      to: x.to,
      copied: x.result.copied.length,
      unchanged: x.result.same.length,
    })),
    watcher: stoppedWatcher ? (watcher ?? "restarted") : "was not running",
    problems,
    leftovers: left,
    nextSteps: switched
      ? [
          "Restart the First Mate in its new folder: close its terminal, then run fleetctl hq",
          "Delete nothing on C: until the owner approves the list in leftovers",
        ]
      : [],
  };
  if (json) o.out(JSON.stringify(summary));
  else {
    o.out(
      `${dryRun ? "would copy" : "copied"} ${home.copied.length} file(s) from ${from} to ${to} (${home.same.length} already there and identical)${dryRun ? "" : ", every copy checked by checksum"}`,
    );
    for (const x of summary.extra)
      o.out(
        `${dryRun ? "would copy" : "copied"} ${x.copied} file(s) from ${x.from} to ${x.to} (${x.unchanged} already there)`,
      );
    for (const p of problems) o.err(p);
    if (switched)
      o.out(`the fleet home is now ${to}; ${from} is left as it was`);
    else if (!dryRun) o.out(`the fleet home is still ${from}`);
    if (stoppedWatcher)
      o.out(
        watcher === undefined ? "watcher restarted" : `watcher: ${watcher}`,
      );
    o.out("left outside the repos folder (nothing deleted):");
    for (const l of left)
      o.out(`  ${formatBytes(l.bytes).padStart(10)}  ${l.path}  ${l.what}`);
    for (const s of summary.nextSteps) o.out(`next: ${s}`);
  }
  return problems.length === 0 ? 0 : 1;
}

async function defaultStopWatcher(home: string): Promise<boolean> {
  const { stopWatcher } = await import("./watcher.ts");
  return stopWatcher(home);
}

/** `fleetctl fleet leftovers [--json]`. */
export function runLeftovers(
  args: string[],
  o: { out: (l: string) => void; err: (l: string) => void },
): number {
  if (args.some((a) => a !== "--json")) {
    o.err(MOVE_HOME_USAGE);
    return 1;
  }
  const left = leftovers();
  if (args.includes("--json")) o.out(JSON.stringify(left));
  else if (left.length === 0) o.out("nothing left outside the repos folder");
  else
    for (const l of left)
      o.out(`${formatBytes(l.bytes).padStart(10)}  ${l.path}  ${l.what}`);
  return 0;
}
