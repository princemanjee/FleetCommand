// `fleetctl sync` (task P8.SS1.SH1.T59): bring both machines' main level in one command. Every
// merge made on the other Sector used to take five manual steps; this runs them in order and
// stops at the first that fails, saying what was left as it was.
//
//   1. fetch the other Sector's main over ssh (`git fetch <sector target>:<its checkout>`),
//   2. fetch origin's main,
//   3. fast-forward this main to whichever of the three holds the other two,
//   4. push that to origin,
//   5. fast-forward the other Sector's main from origin,
//   6. in fleetctl's own source only, run the upgrade (`bun run upgrade`) here, then on the other
//      Sector; any other project has no upgrade step.
//
// Nothing is merged or rebased: when the three mains are not in one line (any of them holds a
// commit the others lack in both directions) it stops before changing anything and names them.
// The other Sector is reached through herdr-core (src/sector.ts) for its name, system and
// checkout; git's own ssh carries the fetch, to the same ssh host fleetctl's other ssh calls
// use for that Sector (sectorSshHost). Standard library only.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mainCheckoutOf, sameFolder } from "./clones.ts";
import { commitDecisions, SHARED_DIRS } from "./decision-files.ts";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { type HcClient, HcRpcError } from "./herdr/client.ts";
import { type Platform, stripBom } from "./paths.ts";
import {
  homeAmong,
  isPlanHome,
  planHome,
  syncWithHome,
  throwawayHome,
} from "./plan-home.ts";
import { ensureMergeDriver, planTextHash } from "./plan-share.ts";
import {
  clearUnreadable,
  tellFirstMateOfUnreadable,
} from "./plan-unreadable.ts";
import {
  type OtherSide,
  SwapUnavailable,
  shareWithOther,
} from "./private-share.ts";
import {
  hasGitHubOrigin,
  keepOutOfGit,
  letIntoGit,
  publicPushProblem,
  repoVisibility,
} from "./repo-visibility.ts";
import {
  execOnSector,
  listSectors,
  type SectorCommandOptions,
  sectorSshHost,
  withClient,
} from "./sector.ts";
import {
  ONE_WRITE_BYTES,
  readWholeSectorFile,
  removeSentFile,
  writeWholeSectorFile,
} from "./sector-large-file.ts";
import { safeSshDestination } from "./ssh-target.ts";
import { posixQuote } from "./verify-sectors.ts";
import {
  psQuote,
  windowsShellArgv,
  windowsStepsScript,
} from "./windows-path.ts";

export const SYNC_USAGE =
  "Usage: fleetctl sync [--on <sector>] [--remote-path <dir>] [--branch <name>] [--no-upgrade]";

/** The ref the other Sector's main is fetched into; removed again when sync ends. */
export const SYNC_REF = "refs/fleet-sync/other";
/** herdr-core's longest single exec. */
const REMOTE_TIMEOUT = 600;

export interface StepResult {
  code: number;
  output: string;
}

export interface SyncOptions extends SectorCommandOptions {
  env?: Record<string, string | undefined>;
  /** The folder sync starts from (default: the working folder); its main checkout is used. */
  cwd?: string;
  /** The git address of the other Sector's checkout; tests point it at a folder. */
  fetchUrl?: (target: string, path: string) => string;
  /** The ssh config the other Sector's host is looked up in (default: ~/.ssh/config). */
  sshConfig?: string;
  /** The other Sector's checkout for sharing a public repository's plan and decisions; tests pass a folder. */
  otherSide?: (remote: Remote) => OtherSide;
  /** Runs this machine's upgrade in `root`; tests pass a fake. */
  upgradeHere?: (root: string) => StepResult;
}

export class SyncStop extends Error {}

/** How long one fetch or push may take (B42: an ssh that never ends is stopped and said). */
export const GIT_NETWORK_TIMEOUT_MS = 300_000;

function git(root: string, args: string[], timeoutMs?: number): string {
  const r = runGitHidden(root, args, timeoutMs);
  if (r.timedOut)
    throw new SyncStop(
      `git ${args.filter((a, i) => a !== "-c" && args[i - 1] !== "-c").join(" ")} did not finish within ${GIT_NETWORK_TIMEOUT_MS / 60_000} min and was stopped: ${r.err || "no output"}`,
    );
  if (r.code !== 0)
    throw new SyncStop(
      `git ${args.join(" ")} failed: ${r.err || r.out || "no output"}`,
    );
  return r.out;
}

function rev(root: string, ref: string): string | null {
  const r = runGitHidden(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  return r.code === 0 && r.out !== "" ? r.out : null;
}

function isAncestor(root: string, a: string, b: string): boolean {
  return runGitHidden(root, ["merge-base", "--is-ancestor", a, b]).code === 0;
}

/**
 * Whether `side` changed only the shared plan and decision files since it parted from `other` (task P8.SS1.SH1.T90):
 * then the two can be merged by sync with nobody's code in the merge.
 */
export function onlySharedSince(
  root: string,
  other: string,
  side: string,
): boolean {
  const from = forkPoint(root, other, side);
  if (from === undefined) return false;
  const d = runGitHidden(root, ["diff", "--name-only", from, side]);
  if (d.code !== 0) return false;
  return d.out
    .split(/\r?\n/)
    .filter(Boolean)
    .every((f) => SHARED_DIRS.some((s) => f.startsWith(`${s}/`)));
}

/** The scp-like git address of `path` on the ssh host `target`: `host:path`, `~/x` as `x`. */
export function sshFetchUrl(target: string, path: string): string {
  let p = path.replaceAll("\\", "/");
  if (p === "~") p = ".";
  else if (p.startsWith("~/")) p = p.slice(2);
  // Never one git or ssh could read as an option (review of task P30.SS1.SH1.T69).
  return `${safeSshDestination(target)}:${p}`;
}

/** The program and arguments that run `steps` in `dir` in the other Sector's own shell. */
export function remoteShell(
  os: string,
  dir: string,
  steps: string[],
): string[] {
  // Windows PowerShell with the registry PATH loaded first (bug B41): see src/windows-path.ts.
  if (os === "Windows") return windowsShellArgv(windowsStepsScript(dir, steps));
  const shell = os === "macOS" ? "zsh" : "bash";
  return [
    shell,
    "-lc",
    `export PATH="$HOME/.bun/bin:$PATH"; cd ${posixQuote(dir)} && ${steps.join(" && ")}`,
  ];
}

/** A shell step that fails (exit 3) unless the checkout has `branch` checked out. */
export function onBranchGuard(os: string, branch: string): string {
  if (os === "Windows")
    return `if ((git symbolic-ref --quiet --short HEAD) -ne '${branch}') { [Console]::Error.WriteLine('not on ${branch}'); exit 3 }`;
  return `{ [ "$(git symbolic-ref --quiet --short HEAD)" = '${branch}' ] || { echo 'not on ${branch}' >&2; exit 3; }; }`;
}

/** Whether `root` is fleetctl's own source, the only checkout `bun run upgrade` belongs to. */
function isFleetctlSource(root: string): boolean {
  try {
    const pkg = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as {
      name?: unknown;
      scripts?: { upgrade?: unknown };
    } | null;
    return pkg?.name === "fleetctl" && typeof pkg.scripts?.upgrade === "string";
  } catch {
    return false;
  }
}

function defaultUpgrade(root: string): StepResult {
  const r = spawnSync("bun", ["run", "upgrade"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    code: r.error ? 127 : (r.status ?? 1),
    output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}`,
  };
}

export interface Remote {
  name: string;
  target: string;
  os: string;
  path: string;
  /** The Sector's host name, when the core gave one (it names the plan home too). */
  host?: string;
}

export async function remoteRun(
  client: HcClient,
  name: string,
  argv: string[],
): Promise<StepResult> {
  const r = await execOnSector(client, argv, {
    on: name,
    timeout: REMOTE_TIMEOUT,
  });
  const output = `${Buffer.from(r.stdout).toString("utf8")}${Buffer.from(r.stderr).toString("utf8")}`;
  if (r.timedOut)
    return { code: 124, output: `${output}\ntimed out after ${r.ms} ms` };
  return { code: r.code ?? 1, output };
}

/** A path in the other Sector's checkout as herdr-core's file calls take it (relative paths start at its home). */
function remoteFile(dir: string, rel: string): string {
  const d = dir.replaceAll("\\", "/");
  if (d === "~") return rel;
  return `${d.startsWith("~/") ? d.slice(2) : d}/${rel}`;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(stripBom(text));
    return true;
  } catch {
    return false;
  }
}

/** The other Sector's checkout through herdr-core: read, write and list its files (T91). */
export function sectorSide(client: HcClient, remote: Remote): OtherSide {
  // Why a read failed, when it was not "no such file" (task P30.SS1.SH1.T73): a plan that is there but did not
  // come back must not be taken for a machine with no plan.
  const failures = new Map<string, string>();
  return {
    read: async (rel) => {
      failures.delete(rel);
      try {
        // The plan is larger than one file call gives (task P30.SS1.SH1.T108): read whole, or it is a failed read.
        return await readWholeSectorFile(client, remoteFile(remote.path, rel), {
          on: remote.name,
          ...(rel.endsWith(".json") ? { parses: isJson } : {}),
        });
      } catch (e) {
        if (!(e instanceof HcRpcError && e.kind === "not_found"))
          failures.set(rel, e instanceof Error ? e.message : String(e));
        return undefined;
      }
    },
    failed: (rel) => failures.get(rel),
    write: async (rel, text) => {
      await writeWholeSectorFile(client, remoteFile(remote.path, rel), text, {
        on: remote.name,
        os: remote.os,
      });
    },
    // The check and the write are one step under the plan's lock there, by that machine's own fleetctl (task
    // P30.SS1.SH1.T76): herdr-core's file.write has no "only if it is still this", and a check from here is late.
    swap: async (_rel, seen, text) => {
      const program = await fleetctlOn(
        client,
        remote.name,
        remoteProgram(process.env),
      );
      const argv = (...from: string[]) => [
        program,
        "plan",
        "swap",
        "--expect",
        planTextHash(seen),
        ...from,
        "--root",
        remote.path,
      ];
      const bytes = Buffer.from(text, "utf8");
      const o = { on: remote.name, timeout: REMOTE_TIMEOUT };
      let r: Awaited<ReturnType<typeof execOnSector>>;
      if (bytes.length <= ONE_WRITE_BYTES)
        r = await execOnSector(client, argv(), { ...o, input: bytes });
      else {
        // More than one command's input takes: sent as a file of its own first, which the swap there reads.
        const name = `plan.sent-${randomUUID()}.json`;
        const file = remoteFile(remote.path, `.fleet/ledger/${name}`);
        const at = { on: remote.name, os: remote.os };
        await writeWholeSectorFile(client, file, bytes, at);
        try {
          r = await execOnSector(client, argv("--from", name), o);
        } finally {
          await removeSentFile(client, file, at);
        }
      }
      const said = Buffer.from(r.stdout).toString("utf8");
      const m = /^plan-swap: (written|changed)\s*$/m.exec(said);
      if (r.code === 0 && m) return m[1] as "written" | "changed";
      const all = `${said}${Buffer.from(r.stderr).toString("utf8")}`.trim();
      // An older fleetctl does not know the verb and prints its usage; nothing was written.
      if (!r.timedOut && /^Usage: fleetctl plan /m.test(all))
        throw new SwapUnavailable(
          `${remote.name}'s FleetCommand is older than this one and cannot check its plan before it is written: upgrade FleetCommand there (fleetctl upgrade)`,
        );
      throw new Error(
        r.timedOut
          ? `${remote.name} did not finish writing the plan in time; the next sync looks again`
          : `${remote.name} did not write the plan (exit ${r.code}): ${all.split(/\r?\n/).pop() ?? ""}`,
      );
    },
    list: async (rel) => {
      const r = await remoteRun(
        client,
        remote.name,
        remoteShell(remote.os, remote.path, [
          remote.os === "Windows"
            ? `Get-ChildItem -Name -Filter *.json -LiteralPath ${psQuote(rel)} -ErrorAction SilentlyContinue`
            : `{ ls -1 ${posixQuote(rel)} 2>/dev/null || true; }`,
        ]),
      );
      return r.code === 0
        ? r.output
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
        : [];
    },
  };
}

/** Which Sector, its ssh target, its system and where its copy of this repository is. */
const canonHost = (s: string | undefined): string =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/** True when an ssh target (`ssh://user@host:port`, `user@host:port`, `[::1]:22`) is this machine's loopback. */
export function onThisMachine(target: string): boolean {
  let host = target.trim().replace(/^ssh:\/\//i, "");
  host = host.slice(host.lastIndexOf("@") + 1);
  const bracketed = /^\[([^\]]*)\]/.exec(host);
  if (bracketed) host = bracketed[1] as string;
  else if ((host.match(/:/g) ?? []).length === 1)
    host = host.slice(0, host.indexOf(":"));
  host = host.replace(/\/.*$/, "").toLowerCase();
  return (
    host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

export async function findRemote(
  client: HcClient,
  o: SyncOptions,
  want: { on?: string; remotePath?: string; dock: string },
): Promise<Remote> {
  const { machines } = await listSectors(client);
  // The other machine is the one to sync with: a Sector reached over this machine's loopback (a
  // Linux container on the Mac, `ssh://fleet@127.0.0.1:2221`) is not another machine, so it never
  // makes the default ambiguous (P2.SS1.SH1.T23). `--on` still names any Sector.
  const connected = machines.filter(
    (m) => m.state === "connected" && !onThisMachine(m.target),
  );
  let m =
    want.on === undefined
      ? undefined
      : // A Sector named by its host also counts (task P10.SS1.SH1.T92): the plan home is spread to every
        // machine under the one name they all know it by, which can be the home's host name.
        (machines.find((x) => x.name === want.on) ??
        machines.find(
          (x) =>
            canonHost((x as { host?: string }).host) === canonHost(want.on) &&
            canonHost(want.on) !== "",
        ));
  if (want.on !== undefined && m === undefined)
    throw new SyncStop(
      `no sector named ${want.on} (fleetctl sector ls lists them)`,
    );
  if (m === undefined && connected.length > 1) {
    // Several machines: the plan home is the one this machine syncs with (task P10.SS1.SH1.T97).
    const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
    const home = planHome(fo);
    m = homeAmong(
      connected as { name: string; host?: string | null }[],
      home,
      isPlanHome(home, {}, fo),
    ) as typeof m;
  }
  if (m === undefined) {
    if (connected.length !== 1)
      throw new SyncStop(
        connected.length === 0
          ? "no other sector is connected (fleetctl sector ls lists them)"
          : `more than one sector is connected (${connected.map((x) => x.name).join(", ")}): name one with --on`,
      );
    m = connected[0];
  }
  const name = (m as { name: string }).name;
  const target = sectorSshHost(
    m as { name: string; target: string },
    ...(o.sshConfig === undefined ? [] : [o.sshConfig]),
  );
  const program = await fleetctlOn(
    client,
    name,
    remoteProgram(o.env ?? process.env),
  );
  const here = await remoteRun(client, name, [
    program,
    "sector",
    "here",
    "--json",
  ]);
  if (here.code !== 0)
    throw new SyncStop(
      `${name}: fleetctl sector here did not answer (exit ${here.code}): ${here.output.trim()}`,
    );
  let os = "";
  try {
    os = String(
      (
        JSON.parse(here.output.trim().split(/\r?\n/)[0] ?? "") as {
          os?: string;
        }
      ).os ?? "",
    );
  } catch {
    throw new SyncStop(
      `${name}: fleetctl sector here gave no answer sync can read`,
    );
  }
  let path = want.remotePath;
  if (path === undefined) {
    const ls = await remoteRun(client, name, [
      program,
      "spacedock",
      "ls",
      "--json",
    ]);
    if (ls.code !== 0)
      throw new SyncStop(
        `${name}: fleetctl spacedock ls did not answer (exit ${ls.code})`,
      );
    let list: { name?: string; path?: string }[] = [];
    try {
      list = JSON.parse(ls.output) as typeof list;
    } catch {
      throw new SyncStop(
        `${name}: fleetctl spacedock ls gave no list sync can read`,
      );
    }
    path = list.find((s) => s.name === want.dock)?.path;
    if (path === undefined || path === "")
      throw new SyncStop(
        `${name} has no spacedock named ${want.dock}: pass its folder there with --remote-path`,
      );
  }
  const host = (m as { host?: string | null }).host;
  return { name, target, os, path, ...(host ? { host } : {}) };
}

/**
 * `fleetctl sync [--on <sector>] [--remote-path <dir>] [--branch <name>] [--no-upgrade]`. Run it
 * from this repository (any berth of it works: its main checkout is used). Exits 0 when both
 * machines' main and origin's are the same commit and both upgrades ran; 1 at the first step
 * that failed, with what it did and did not change.
 */
export async function runSyncCommand(
  args: string[],
  o: SyncOptions,
): Promise<number> {
  let on: string | undefined;
  let remotePath: string | undefined;
  let branch = "main";
  let upgrade = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (name: string): string | undefined =>
      a === name ? args[++i] : a.slice(name.length + 1);
    if (a === "--no-upgrade") upgrade = false;
    else if (a === "--on" || a.startsWith("--on=")) on = value("--on");
    else if (a === "--remote-path" || a.startsWith("--remote-path="))
      remotePath = value("--remote-path");
    else if (a === "--branch" || a.startsWith("--branch="))
      branch = value("--branch") ?? "";
    else {
      o.err(`unknown option ${a}`);
      o.err(SYNC_USAGE);
      return 1;
    }
  }
  if (on === "" || remotePath === "" || !/^[A-Za-z0-9._/-]+$/.test(branch)) {
    o.err(SYNC_USAGE);
    return 1;
  }
  const platform = process.platform as Platform;
  const root = mainCheckoutOf(o.cwd ?? process.cwd());
  const stop = (msg: string): number => {
    o.err(`fleetctl sync: ${msg}`);
    return 1;
  };
  if (root === null) return stop("not inside a git repository");
  const dock =
    listSpacedocks(
      o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome },
    ).find((s) => sameFolder(s.path, root, platform))?.name ??
    (root.split(/[\\/]/).filter(Boolean).pop() as string);

  const current = runGitHidden(root, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]);
  if (current.code !== 0 || current.out !== branch)
    return stop(
      `${root} has ${current.out || "a detached HEAD"} checked out, not ${branch}; nothing was changed`,
    );
  // A plan or decision change waiting for its background commit is committed now, not counted as unfinished work
  // (task P8.SS1.SH1.T90).
  // A private repository may still carry fleetctl's ignore lines, which hide its waiting changes (T92).
  if (repoVisibility(root) === "private") letIntoGit(root);
  const pending = runGitHidden(root, [
    "status",
    "--porcelain",
    "--",
    ...SHARED_DIRS,
  ]);
  if (pending.code === 0 && pending.out !== "") {
    const c = commitDecisions(root);
    if (c.committed) o.out(c.line);
    // A plan or decision file in conflict or unreadable is never added (task P30.SS1.SH1.T73): said, and to the
    // First Mate once.
    else if (c.blocked === true) {
      o.out(c.line);
      await tellFirstMateOfUnreadable(root);
    }
  }
  const dirty = runGitHidden(root, [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  if (dirty.code !== 0 || dirty.out !== "")
    return stop(
      `${root} has uncommitted changes; commit or set them aside first (nothing was changed)`,
    );

  return withClient(
    o,
    false,
    async (client) => {
      try {
        const remote = await findRemote(client, o, { on, remotePath, dock });
        o.out(`other sector: ${remote.name} (${remote.os}) ${remote.path}`);
        // A repository that is not private: the plan and decisions go over ssh, never through origin (T91).
        const visibility = repoVisibility(root);
        if (visibility === "unknown" && hasGitHubOrigin(root))
          o.out(
            "plan and decisions not shared: GitHub did not say whether this repository is private",
          );
        else if (
          visibility !== "private" &&
          o.otherSide === undefined &&
          throwawayHome(
            o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome },
          ) !== undefined
        )
          o.out(
            "plan and decisions not shared: this is a throwaway fleet home, whose plan is never synced to a real machine",
          );
        else if (visibility !== "private") {
          keepOutOfGit(root, { untrack: visibility === "public" });
          const side = o.otherSide?.(remote) ?? sectorSide(client, remote);
          // The other side is the plan home: merge as `fleetctl plan sync --home` does, against the text the two
          // last agreed (task P10.SS1.SH1.T105), so a Task made here and not yet at the home is sent, never dropped.
          const fo =
            o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
          const home = planHome(fo);
          const toHome =
            home !== undefined &&
            !isPlanHome(home, {}, fo) &&
            homeAmong([remote], home, false) !== undefined;
          if (toHome) {
            const r = await syncWithHome(root, side, {
              machine: thisSector(fo),
              homeName: home,
            });
            o.out(`plan: ${r.line}`);
            // The home's copy reads: a record an earlier share made of this same machine goes too.
            if (r.plan !== "unreadable")
              clearUnreadable(root, `sector:${remote.name}`);
          }
          const shared = await shareWithOther(root, side, {
            otherName: remote.name,
            ...(toHome ? { plan: false } : {}),
          });
          o.out(shared.line);
          // A copy that could not be read and was left alone: the First Mate is told, once (task P30.SS1.SH1.T73).
          await tellFirstMateOfUnreadable(root);
        }
        const url = (o.fetchUrl ?? sshFetchUrl)(remote.target, remote.path);

        // 1-2. Fetch the other Sector's main and origin's main.
        // BatchMode as fleetctl's other ssh calls: a key that is refused fails, never prompts.
        const sshCommand =
          (o.env ?? process.env).GIT_SSH_COMMAND === undefined
            ? ["-c", "core.sshCommand=ssh -o BatchMode=yes"]
            : [];
        git(
          root,
          [
            ...sshCommand,
            "fetch",
            "--quiet",
            "--no-tags",
            "--",
            url,
            `+refs/heads/${branch}:${SYNC_REF}`,
          ],
          GIT_NETWORK_TIMEOUT_MS,
        );
        o.out(`fetched ${remote.name}'s ${branch}`);
        git(
          root,
          ["fetch", "--quiet", "--no-tags", "origin", branch],
          GIT_NETWORK_TIMEOUT_MS,
        );
        const originRef = `refs/remotes/origin/${branch}`;
        // `git fetch origin <branch>` updates the remote-tracking ref when origin has a fetch refspec.
        const heads = {
          here: rev(root, `refs/heads/${branch}`) as string,
          [remote.name]: rev(root, SYNC_REF),
          origin: rev(root, originRef) ?? rev(root, "FETCH_HEAD"),
        };
        for (const [who, sha] of Object.entries(heads))
          if (sha === null)
            throw new SyncStop(`could not read ${who}'s ${branch}`);
        const shas = heads as Record<string, string>;

        // 3a. Mains that parted only over the shared plan and decisions (each machine commits its own plan
        // changes, task P8.SS1.SH1.T90) are merged here first, with the plan's merge driver: nobody's code is in it.
        for (const [who, sha] of Object.entries(shas)) {
          if (who === "here" || isAncestor(root, sha, shas.here as string))
            continue;
          const here = shas.here as string;
          if (isAncestor(root, here, sha)) continue; // a fast-forward: step 3 takes it
          if (
            !onlySharedSince(root, here, sha) &&
            !onlySharedSince(root, sha, here)
          )
            continue;
          ensureMergeDriver(root);
          const m = runGitHidden(root, [
            "merge",
            "--no-edit",
            "--quiet",
            "-m",
            `Merge the plan and decisions from ${who}`,
            sha,
          ]);
          if (m.code !== 0) {
            runGitHidden(root, ["merge", "--abort"]);
            throw new SyncStop(
              `this ${branch} and ${who} parted only over the plan and decisions, but merging them failed (nothing was changed): ${(m.err || m.out).split(/\r?\n/).slice(-2).join(" ")}`,
            );
          }
          shas.here = rev(root, "HEAD") as string;
          o.out(`this ${branch}: merged ${who}'s plan and decisions`);
        }

        // 3. The one main that holds the other two, or stop.
        const names = Object.keys(shas);
        const top = names.find((n) =>
          names.every((m) =>
            isAncestor(root, shas[m] as string, shas[n] as string),
          ),
        );
        if (top === undefined) {
          const pairs: string[] = [];
          for (let i = 0; i < names.length; i++)
            for (let j = i + 1; j < names.length; j++) {
              const a = names[i] as string;
              const b = names[j] as string;
              const sa = shas[a] as string;
              const sb = shas[b] as string;
              if (!isAncestor(root, sa, sb) && !isAncestor(root, sb, sa))
                pairs.push(
                  `${a} (${sa.slice(0, 7)}) and ${b} (${sb.slice(0, 7)})`,
                );
            }
          throw new SyncStop(
            `not a fast-forward: ${pairs.join("; ")} have each moved on; merge or rebase them by hand, then run sync again (nothing was changed)`,
          );
        }
        const goal = shas[top] as string;
        const short = goal.slice(0, 7);
        if (shas.here !== goal) {
          git(root, ["merge", "--ff-only", "--quiet", goal]);
          o.out(`this ${branch}: fast-forwarded to ${short}`);
        } else o.out(`this ${branch}: already at ${short}`);

        // 4. Push origin: never with the plan or decisions in it when origin is not private (task P8.SS1.SH1.T91).
        if (shas.origin !== goal) {
          const refused = publicPushProblem(root, [goal], "origin");
          if (refused !== undefined)
            throw new SyncStop(
              `${refused}; this ${branch} is at ${short}, origin was not changed`,
            );
          git(
            root,
            ["push", "--quiet", "origin", `${goal}:refs/heads/${branch}`],
            GIT_NETWORK_TIMEOUT_MS,
          );
          o.out(`origin ${branch}: pushed ${short}`);
        } else o.out(`origin ${branch}: already at ${short}`);

        // 5. The other Sector's main from origin.
        if (shas[remote.name] !== goal) {
          const r = await remoteRun(
            client,
            remote.name,
            remoteShell(remote.os, remote.path, [
              onBranchGuard(remote.os, branch),
              `git pull --ff-only --quiet origin ${branch}`,
            ]),
          );
          if (r.code !== 0)
            throw new SyncStop(
              `${remote.name}: could not fast-forward its ${branch} (exit ${r.code}); this ${branch} and origin are at ${short}: ${r.output.trim()}`,
            );
          o.out(`${remote.name} ${branch}: fast-forwarded to ${short}`);
        } else o.out(`${remote.name} ${branch}: already at ${short}`);

        // 6. The upgrade on both machines, in fleetctl's own source only.
        if (!isFleetctlSource(root)) {
          o.out(`in sync at ${short}`);
          return 0;
        }
        if (!upgrade) {
          o.out("upgrade skipped (--no-upgrade)");
          return 0;
        }
        const mine = (o.upgradeHere ?? defaultUpgrade)(root);
        if (mine.code !== 0)
          throw new SyncStop(
            `the upgrade here failed (exit ${mine.code}); both mains are at ${short}, ${remote.name} was not upgraded: ${mine.output.trim().split(/\r?\n/).slice(-5).join(" | ")}`,
          );
        o.out("upgraded here");
        const theirs = await remoteRun(
          client,
          remote.name,
          remoteShell(remote.os, remote.path, ["bun run upgrade"]),
        );
        if (theirs.code !== 0)
          throw new SyncStop(
            `the upgrade on ${remote.name} failed (exit ${theirs.code}); both mains are at ${short} and this machine is upgraded: ${theirs.output.trim().split(/\r?\n/).slice(-5).join(" | ")}`,
          );
        o.out(`upgraded ${remote.name}`);
        o.out(`in sync at ${short}`);
        return 0;
      } catch (e) {
        if (e instanceof SyncStop) return stop(e.message);
        throw e;
      } finally {
        runGitHidden(root, ["update-ref", "-d", SYNC_REF]);
      }
    },
    "sync",
  );
}
