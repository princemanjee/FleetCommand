// The docs publish an owner's "Publish the docs update" starts (task P2.SS1.SH1.T42, mirror of PC task
// P10.SS1.SH1.T37). On 3 Dec the answer was recorded and nothing was published: the publish ran on the
// machine that took the answer, where Docker Desktop was not running, and nobody was told. Now the
// publish runs where Docker answers and its outcome goes back on the decision, which the Decisions page
// shows under the answer.
//
// Where it runs: this machine when `docker info` answers here; otherwise each other paired Sector named in
// the repository's `.verify-sectors.json` (the file `bun run verify:sectors` reads; the Mac first, since
// Docker work belongs there), reached with `hc exec --on <machine>`. The machine that builds also pushes
// to gh-pages, so it needs GitHub credentials; a push it cannot make is reported as the failure.
//
// The commit published is the default branch's tip when the owner answered, passed to
// `pages:publish --commit`, so the build never depends on the working tree of the machine that builds.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { setPublishStatus, writePublished } from "./docs-publish.ts";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import { PAGES_BRANCH } from "./pages-source.ts";
import type { Hold, PlanOptions } from "./plan-store.ts";
import { tryLock } from "./publish-lock.ts";
import {
  localSectorName,
  pairedSectors,
  type SectorSettings,
  sectorOsOf,
} from "./sector-names.ts";
import {
  type Config,
  configFor,
  DEFAULT_CONFIG_FILE,
  loadConfigSource,
  remoteArgv,
} from "./verify-sectors.ts";

/**
 * The publish's outcome, kept on the docs decision's hold and shown on the Decisions page: one `line` for
 * the owner, the `commit` being published and `where` it was built and pushed.
 */
export type PublishStatus = NonNullable<Hold["publish"]>;

/** Run a program to completion; never rejects (a spawn failure is code 127, a timeout 124). */
export type Run = (
  cmd: string,
  args: string[],
  opts?: { cwd?: string; timeoutMs?: number },
) => Promise<{ code: number; output: string }>;

export const realRun: Run = (cmd, args, opts) =>
  new Promise((done) => {
    let output = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const p = spawn(cmd, args, {
      cwd: opts?.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const add = (d: Buffer) => {
      output += d;
      process.stdout.write(d);
    };
    p.stdout?.on("data", add);
    p.stderr?.on("data", add);
    if (opts?.timeoutMs !== undefined)
      timer = setTimeout(() => {
        p.kill();
        done({ code: 124, output: `${output}timed out\n` });
      }, opts.timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      done({ code: 127, output: `${output}${e.message}\n` });
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, output });
    });
  });

/** How long `docker info` may take to answer before the machine counts as having no Docker. */
export const DOCKER_PROBE_MS = 30_000;

export interface PublishPlace {
  /** What the owner reads: "this machine (<host>)" or "Sector <name>". */
  where: string;
  /** Whether Docker answers there. */
  docker: () => Promise<{ ok: boolean; why: string }>;
  /** Build `commit` there and push it to gh-pages. */
  publish: (commit: string) => Promise<{ code: number; output: string }>;
  /** Another machine: hand it `commit` before the build (best effort; it may have no GitHub access). */
  send?: (commit: string) => Promise<{ code: number; output: string }>;
  /** Another machine: the git URL of its publish copy, where a build it could not push stays staged. */
  staged?: string;
}

/** What pages:publish prints when it built and staged but could not push (scripts/pages-publish.ts). */
export const PUSH_FAILED_MARK = "[pages] push failed:";

/** The gh-pages commit a build machine staged, pushed from the machine that took the answer. */
export type PushHere = (
  stagedUrl: string,
) => Promise<{ code: number; output: string }>;

/**
 * Bring the gh-pages commit staged at `stagedUrl` (the build machine's publish copy, over ssh) to this
 * machine and push it, in `.fleet/pages/bring-back`. Its tree goes on top of origin's gh-pages as it is now,
 * so a build machine that could not read origin (and staged on a new branch) still pushes as a fast-forward.
 * One at a time: a second one waits, then finds gh-pages already matching (task P30.SS1.SH1.T29).
 */
export function pushStagedHere(root: string, run: Run = realRun): PushHere {
  return async (stagedUrl) => {
    const dir = join(root, ".fleet", "pages", "bring-back");
    let release = tryLock(`${dir}.lock`);
    while (release === undefined) {
      await new Promise((r) => setTimeout(r, 250));
      release = tryLock(`${dir}.lock`);
    }
    let output = "";
    const g = async (...args: string[]) => {
      const r = await run("git", args, { cwd: dir });
      output += r.output;
      if (r.code !== 0)
        throw new Error(`git ${args[0]} failed: ${failureLine(r.output)}`);
      return r.output.trim();
    };
    try {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const origin = await run("git", ["remote", "get-url", "origin"], {
        cwd: root,
      });
      if (origin.code !== 0) throw new Error("this repository has no origin");
      await g("init", "--quiet");
      await g("remote", "add", "origin", origin.output.trim());
      await g("fetch", "--quiet", stagedUrl, `${PAGES_BRANCH}:refs/staged`);
      const tree = await g("rev-parse", "refs/staged^{tree}");
      const message = await g("log", "-1", "--format=%B", "refs/staged");
      // The new commit is made as the staged commit's author, so the machine that pushes needs
      // no git identity of its own (a fresh Linux machine has none and commit-tree would refuse).
      await g(
        "config",
        "user.name",
        await g("log", "-1", "--format=%an", "refs/staged"),
      );
      await g(
        "config",
        "user.email",
        await g("log", "-1", "--format=%ae", "refs/staged"),
      );
      const heads = await g("ls-remote", "--heads", "origin", PAGES_BRANCH);
      let parent: string[] = [];
      if (heads !== "") {
        await g("fetch", "--quiet", "--depth", "1", "origin", PAGES_BRANCH);
        if ((await g("rev-parse", "FETCH_HEAD^{tree}")) === tree)
          return {
            code: 0,
            output: `${output}${PAGES_BRANCH} already matches\n`,
          };
        parent = ["-p", await g("rev-parse", "FETCH_HEAD")];
      }
      const made = await g("commit-tree", tree, ...parent, "-m", message);
      await g(
        "push",
        "--quiet",
        "origin",
        `${made}:refs/heads/${PAGES_BRANCH}`,
      );
      return { code: 0, output };
    } catch (e) {
      return { code: 1, output: `${output}${(e as Error).message}\n` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
      release();
    }
  };
}

/** The last lines that say what went wrong, for the Decisions page (at most 300 characters). */
export function failureLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const told = lines.filter(
    (l) =>
      l.startsWith("[pages]") || l.startsWith("PROBLEM:") || /error/i.test(l),
  );
  const pick = (told.length > 0 ? told : lines).slice(-2).join(" ");
  const text = pick === "" ? "no output" : pick;
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function firstLine(output: string): string {
  return (
    output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "no answer"
  );
}

/** `bun run pages:publish -- --commit <commit>`: the arguments the build runs with everywhere. */
export function publishSteps(
  commit: string,
  posix = true,
  dryRun = false,
): string[] {
  // A machine with no GitHub access goes on with the commit it was sent.
  const fetch = "git fetch --quiet origin || echo could not fetch origin";
  const flags = `--commit ${commit}${dryRun ? " --dry-run" : ""}`;
  // A Windows shell runs the checkout's own script (Docker is on the Mac only, so none builds today).
  if (!posix) return [fetch, `bun run pages:publish -- ${flags} --here`];
  // Each publish unpacks in a folder of its own ($$ is the shell's process): two at once used to empty each
  // other's before either reached the lock its script takes (task P30.SS1.SH1.T29).
  const tool = ".fleet/pages/remote-tool-$$";
  // Whatever branch that checkout is on, the commit is unpacked beside it and its own script publishes it;
  // nothing of the checkout's code runs and none of its tracked files are written.
  return [
    fetch,
    // The build never hands itself on again, and publishes for this repository though it runs from a copy.
    'export FC_PAGES_REPO="$PWD" FC_PAGES_HERE=1',
    // The copy holds a second biome.json, which would stop the checkout's lint: it goes however this ends.
    `trap 'rm -rf "$FC_PAGES_REPO/${tool}" "$FC_PAGES_REPO/${tool}.tar"' EXIT`,
    `rm -rf ${tool}`,
    `mkdir -p ${tool}`,
    `git archive --format=tar -o ${tool}.tar ${commit}`,
    `tar -xf ${tool}.tar -C ${tool}`,
    `cd ${tool}`,
    `{ grep -q FC_PAGES_REPO scripts/pages-publish.ts || { echo "[pages] ${commit.slice(0, 7)} cannot publish from a copy: it predates P10.SS1.SH1.T228"; false; }; }`,
    "bun install --frozen-lockfile",
    `bun scripts/pages-publish.ts ${flags}`,
  ];
}

/** The scp-style git URL of `path` (`~/` for home) under the ssh host `host`. */
export function sshGitUrl(host: string, path: string): string {
  const rel = path === "~" ? "." : path.startsWith("~/") ? path.slice(2) : path;
  return `${host}:${rel}`;
}

/** This machine: Docker through `docker info`, the publish in the repository itself. */
export function localPlace(root: string, run: Run = realRun): PublishPlace {
  return {
    where: `this machine (${hostname()})`,
    docker: async () => {
      const r = await run(
        "docker",
        ["info", "--format", "{{.ServerVersion}}"],
        {
          timeoutMs: DOCKER_PROBE_MS,
        },
      );
      return { ok: r.code === 0, why: firstLine(r.output) };
    },
    publish: (commit) =>
      run("bun", ["run", "pages:publish", "--", "--commit", commit], {
        cwd: root,
      }),
  };
}

/** Another paired Sector, through `hc exec --on <machine>` in its copy of the repository. */
export function sectorPlace(
  sector: string,
  cfg: Config,
  run: Run = realRun,
  o: { root?: string; ssh?: string } = {},
): PublishPlace {
  // The ssh host that reaches it: its `ssh` entry in .verify-sectors.json, else its machine name.
  const host = o.ssh ?? cfg.machine;
  const repoUrl = sshGitUrl(host, cfg.remotePath);
  const root = o.root;
  return {
    staged: `${repoUrl.replace(/\/$/, "")}/.fleet/pages/publish`,
    ...(root === undefined
      ? {}
      : {
          send: (commit: string) =>
            run(
              "git",
              [
                "push",
                "--quiet",
                repoUrl,
                // A holding ref, not a branch: the `+` lets this publish replace the last one, which
                // need not be its ancestor (a rewrite, or an older commit published again).
                `+${commit}:refs/fleet/pages-publish`,
              ],
              { cwd: root },
            ),
        }),
    where: `Sector ${sector} (${cfg.machine})`,
    docker: async () => {
      const { cmd, args } = remoteArgv(sector, cfg, ["docker info"]);
      const r = await run(cmd, args, { timeoutMs: DOCKER_PROBE_MS * 2 });
      return { ok: r.code === 0, why: firstLine(r.output) };
    },
    publish: (commit) => {
      const { cmd, args } = remoteArgv(
        sector,
        cfg,
        publishSteps(commit, sectorOsOf(sector, cfg.os) !== "windows"),
      );
      return run(cmd, args);
    },
  };
}

function fleetSettings(): SectorSettings | null {
  try {
    return readFleetSettings(getFleetHome());
  } catch {
    return null;
  }
}

/**
 * Where the publish may run, in order: this machine, then each other paired Sector the repository's
 * `.verify-sectors.json` names (the Mac first). Sectors with no entry there are listed in `skipped`.
 */
export function publishPlaces(
  root: string,
  o: {
    run?: Run;
    settings?: SectorSettings | null;
    platform?: string;
  } = {},
): { places: PublishPlace[]; skipped: string[] } {
  const run = o.run ?? realRun;
  const settings = o.settings === undefined ? fleetSettings() : o.settings;
  const local = localSectorName({
    platform: o.platform ?? process.platform,
    settings,
  });
  const places = [localPlace(root, run)];
  const skipped: string[] = [];
  const file = join(root, DEFAULT_CONFIG_FILE);
  const source = loadConfigSource([], () =>
    existsSync(file) ? readFileSync(file, "utf8") : null,
  );
  const remotes = pairedSectors(settings)
    .filter((s) => s !== local)
    .sort((a, b) => Number(b === "macos") - Number(a === "macos"));
  for (const s of remotes) {
    try {
      const ssh = (source.sectors?.[s] as { ssh?: unknown } | undefined)?.ssh;
      places.push(
        sectorPlace(s, configFor(source, s, remotes), run, {
          root,
          ...(typeof ssh === "string" && ssh !== "" ? { ssh } : {}),
        }),
      );
    } catch {
      skipped.push(s);
    }
  }
  return { places, skipped };
}

export interface PublishOutcome {
  ok: boolean;
  status: PublishStatus;
}

/**
 * Publish `commit` from the first place where Docker answers, saying each step through `note`.
 * Returns the outcome to keep on the decision; on success the caller records the commit as published.
 */
export async function publishWhereDockerAnswers(
  places: PublishPlace[],
  commit: string,
  o: {
    skipped?: string[];
    now?: () => Date;
    note?: (l: string) => void;
    /** Pushes a commit another machine staged but could not push; with `here`, this machine's name. */
    pushHere?: PushHere;
    here?: string;
  } = {},
): Promise<PublishOutcome> {
  const at = () => (o.now?.() ?? new Date()).toISOString();
  const note = o.note ?? (() => {});
  const short = commit.slice(0, 7);
  const tried: string[] = [];
  for (const p of places) {
    const d = await p.docker();
    if (!d.ok) {
      tried.push(`${p.where}: ${d.why}`);
      note(`Docker does not answer on ${p.where}: ${d.why}`);
      continue;
    }
    if (p.send !== undefined) {
      const sent = await p.send(commit);
      note(
        sent.code === 0
          ? `sent ${short} to ${p.where}`
          : `could not send ${short} to ${p.where} (${failureLine(sent.output)}); it builds from its own copy`,
      );
    }
    note(`building ${short} on ${p.where}`);
    const r = await p.publish(commit);
    // Built and staged there, but that machine cannot push (no GitHub credentials, as on the Mac): bring
    // the staged commit here and push it from this machine, which took the owner's answer.
    if (
      r.code !== 0 &&
      r.output.includes(PUSH_FAILED_MARK) &&
      p.staged !== undefined &&
      o.pushHere !== undefined
    ) {
      const here = o.here ?? `this machine (${hostname()})`;
      note(`${p.where} cannot push; pushing its staged commit from ${here}`);
      const pushed = await o.pushHere(p.staged);
      if (pushed.code === 0)
        return {
          ok: true,
          status: {
            state: "published",
            line: `Published ${short} to gh-pages: built on ${p.where}, pushed from ${here} (${p.where} cannot push).`,
            at: at(),
            commit,
            where: p.where,
            pushed: here,
          },
        };
      return {
        ok: false,
        status: {
          state: "failed",
          line: `The publish of ${short} was built on ${p.where}, which cannot push, and the push from ${here} failed: ${failureLine(pushed.output)}`,
          at: at(),
          commit,
          where: p.where,
        },
      };
    }
    if (r.code === 0)
      return {
        ok: true,
        status: {
          state: "published",
          line: `Published ${short} to gh-pages from ${p.where}.`,
          at: at(),
          commit,
          where: p.where,
          pushed: p.where,
        },
      };
    return {
      ok: false,
      status: {
        state: "failed",
        line: `The publish of ${short} failed on ${p.where} (exit ${r.code}): ${failureLine(r.output)}`,
        at: at(),
        commit,
        where: p.where,
      },
    };
  }
  const none = o.skipped?.length
    ? ` Sector${o.skipped.length === 1 ? "" : "s"} ${o.skipped.join(", ")} not tried: no entry in ${DEFAULT_CONFIG_FILE}.`
    : "";
  return {
    ok: false,
    status: {
      state: "failed",
      line: `Not published: Docker answered on no machine (${tried.join("; ")}).${none} Start Docker Desktop on the Mac, then run fleetctl hold publish-docs again.`,
      at: at(),
      commit,
    },
  };
}

export interface PublishJobDeps extends PlanOptions {
  places?: { places: PublishPlace[]; skipped: string[] };
  /** Pushes a staged commit brought back from the build machine (tests); git over ssh by default. */
  pushHere?: PushHere;
  note?: (l: string) => void;
  now?: () => Date;
}

/**
 * `fleetctl hold publish-docs <id>`: publish `commit` (the default branch's tip when omitted) for docs
 * decision `id`, keeping "running" and then the outcome on the decision. On success the commit is recorded
 * as published here, so the next docs decision counts from it.
 */
export async function runPublishJob(
  root: string,
  id: string,
  commit: string,
  o: PublishJobDeps = {},
): Promise<PublishOutcome> {
  const now = () => o.now?.() ?? new Date();
  const { places, skipped } = o.places ?? publishPlaces(root);
  await setPublishStatus(
    root,
    id,
    {
      state: "running",
      line: `Publishing ${commit.slice(0, 7)}: building where Docker answers.`,
      at: now().toISOString(),
      commit,
    },
    o,
  );
  const r = await publishWhereDockerAnswers(places, commit, {
    skipped,
    now,
    pushHere: o.pushHere ?? pushStagedHere(root),
    ...(o.note === undefined ? {} : { note: o.note }),
  });
  if (r.ok) writePublished(root, commit, now());
  await setPublishStatus(root, id, r.status, o);
  return r;
}
