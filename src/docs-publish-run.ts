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
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { readFleetSettings, getFleetHome } from "./fleet-home.ts";
import { setPublishStatus, writePublished } from "./docs-publish.ts";
import type { Hold, PlanOptions } from "./plan-store.ts";
import {
  localSectorName,
  pairedSectors,
  type SectorSettings,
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
export function publishSteps(commit: string): string[] {
  return [
    "git fetch --quiet origin",
    `bun run pages:publish -- --commit ${commit}`,
  ];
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
): PublishPlace {
  return {
    where: `Sector ${sector} (${cfg.machine})`,
    docker: async () => {
      const { cmd, args } = remoteArgv(sector, cfg, ["docker info"]);
      const r = await run(cmd, args, { timeoutMs: DOCKER_PROBE_MS * 2 });
      return { ok: r.code === 0, why: firstLine(r.output) };
    },
    publish: (commit) => {
      const { cmd, args } = remoteArgv(sector, cfg, publishSteps(commit));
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
      places.push(sectorPlace(s, configFor(source, s, remotes), run));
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
  o: { skipped?: string[]; now?: () => Date; note?: (l: string) => void } = {},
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
    note(`building ${short} on ${p.where}`);
    const r = await p.publish(commit);
    if (r.code === 0)
      return {
        ok: true,
        status: {
          state: "published",
          line: `Published ${short} to gh-pages from ${p.where}.`,
          at: at(),
          commit,
          where: p.where,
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
    ...(o.note === undefined ? {} : { note: o.note }),
  });
  if (r.ok) writePublished(root, commit, now());
  await setPublishStatus(root, id, r.status, o);
  return r;
}
