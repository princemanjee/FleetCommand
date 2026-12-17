// `bun run smoke:linux` on the Mac (Issue 09 of .scratch/install-and-linux): the Linux smoke run
// against the Mac's seven Linux containers (containers/linux/, started by `bun run linux:containers`)
// over SSH, in place of WSL. In each container it runs the smoke steps (scripts/linux-smoke.ts,
// the same steps WSL runs) and the test suite (`bun run test`) on this checkout's commit, then
// prints one pass or FAIL line per distribution and the failing tests by name.
//
//   bun run smoke:linux                        every container, smoke steps and test suite
//   bun run smoke:linux -- --only debian       one container (repeatable)
//   bun run smoke:linux -- --no-suite          the smoke steps only
//
// Docker work runs on the Mac only, so this refuses to run anywhere but macOS. It changes nothing
// in a container outside two temporary folders under /tmp, both removed at the end: the smoke
// run's (as on WSL) and the suite's clone of the commit. The suite's clone shares the objects of
// the container's mounted copy of the Mac's repository (`git clone --shared`), so the commit must
// be in the Mac's repository: uncommitted changes are not tested, and the run says so.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTAINERS, type Container, sshOptions } from "./linux-containers.ts";
import {
  type LinuxHost,
  type LinuxResult,
  makeBuilder,
  NOT_TESTED,
  type SmokeResult,
  smokeOn,
} from "./linux-smoke.ts";

/** What the container run still does not test: NOT_TESTED without what the containers now cover. */
export const NOT_TESTED_IN_CONTAINERS = NOT_TESTED.filter(
  (l) => !l.startsWith("The test suite") && !l.startsWith("Linux on the other"),
);

export type ContainerSmokeOptions = { only: string[]; suite: boolean };

export function parseSmokeArgs(argv: string[]): ContainerSmokeOptions {
  const o: ContainerSmokeOptions = { only: [], suite: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-suite") o.suite = false;
    else if (a === "--only") {
      const name = argv[++i];
      if (!name || !CONTAINERS.some((c) => c.name === name))
        throw new Error(
          `smoke:linux: --only takes one of ${CONTAINERS.map((c) => c.name).join(", ")}`,
        );
      o.only.push(name);
    } else throw new Error(`smoke:linux: unknown option ${a}`);
  }
  return o;
}

/** One argument for a POSIX shell, in single quotes. */
export function shq(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** The shell command SSH runs for `argv` in `cwd` with `env` (NAME=value entries). */
export function remoteCommand(
  argv: string[],
  opts: { cwd?: string; env?: string[] } = {},
): string {
  const cmd = [...(opts.env?.length ? ["env", ...opts.env] : []), ...argv]
    .map(shq)
    .join(" ");
  return opts.cwd === undefined ? cmd : `cd ${shq(opts.cwd)} && ${cmd}`;
}

/**
 * The suite run in a container: a throwaway clone of `sha` that shares the objects of the
 * container's mounted repository, `bun install` from the lockfile, `bun run test`; the clone is
 * removed whatever happens.
 */
export function suiteScript(sha: string): string {
  if (!/^[0-9a-f]{7,40}$/.test(sha))
    throw new Error(`smoke:linux: not a commit id: ${sha}`);
  return [
    "set -e",
    "d=$(mktemp -d /tmp/fleetsuite-XXXXXX)",
    `trap 'rm -rf "$d"' EXIT`,
    'git clone -q --shared --no-checkout /srv/fleetcommand.git "$d"',
    'cd "$d"',
    `git checkout -q --detach ${sha}`,
    "bun install --frozen-lockfile >/dev/null",
    "bun run test",
  ].join("; ");
}

export type SuiteResult = {
  ok: boolean;
  /** `TOTAL: ...` from scripts/test-all.ts, or undefined when the suite never got that far. */
  pass?: number;
  skip?: number;
  fail?: number;
  /** Failing tests by name, as Bun prints them after `(fail)`, each once. */
  failures: string[];
  /** The last line printed, for a suite that printed no totals. */
  last: string;
};

export function parseSuite(code: number, text: string): SuiteResult {
  const failures: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/.exec(line.trim());
    if (m?.[1] && !failures.includes(m[1])) failures.push(m[1]);
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  const t = /TOTAL: (\d+) pass, (\d+) skip, (\d+) fail/.exec(text);
  if (!t) return { ok: false, failures, last };
  return {
    ok: code === 0,
    pass: Number(t[1]),
    skip: Number(t[2]),
    fail: Number(t[3]),
    failures,
    last,
  };
}

export type ContainerSmokeDeps = {
  platform: string;
  out: (line: string) => void;
  /** Run a short command in a container over SSH (the reach check). */
  ssh: (c: Container, command: string) => LinuxResult;
  /** Run the suite's command in a container over SSH; all containers run theirs at once. */
  sshLong: (c: Container, command: string) => Promise<LinuxResult>;
  /** The smoke steps in one container (they print their own lines). */
  smoke: (c: Container) => Promise<SmokeResult>;
  /** The commit the suite runs, and whether the working tree has changes not in it. */
  commit: () => { sha: string; dirty: boolean } | undefined;
  /** Keep a container's suite output; returns where. */
  writeLog: (c: Container, text: string) => string;
};

type Row = {
  c: Container;
  arch: string;
  reached: boolean;
  smoke?: SmokeResult;
  suite?: SuiteResult;
  log?: string;
};

/** The most failing tests listed per container; the rest are in its log. */
export const MAX_LISTED = 40;

/** Run it all; returns the exit code (0 only when every chosen container passed everything). */
export async function runContainerSmoke(
  o: ContainerSmokeOptions,
  d: ContainerSmokeDeps,
): Promise<number> {
  if (d.platform !== "darwin") {
    d.out(
      "smoke:linux: REFUSED. The Linux containers run on the Mac only; on Windows smoke:linux runs through WSL with no options.",
    );
    return 1;
  }
  const chosen = o.only.length
    ? CONTAINERS.filter((c) => o.only.includes(c.name))
    : CONTAINERS;
  const commit = o.suite ? d.commit() : undefined;
  if (o.suite && commit === undefined) {
    d.out("smoke:linux: PROBLEM: this folder is not a git checkout");
    return 1;
  }
  d.out(
    `linux smoke on the Mac's containers: ${chosen.map((c) => `fc-${c.name}`).join(", ")}`,
  );
  if (commit)
    d.out(
      `test suite: commit ${commit.sha.slice(0, 12)}${commit.dirty ? " (uncommitted changes here are not in it)" : ""}`,
    );

  const rows: Row[] = [];
  for (const c of chosen) {
    d.out("");
    d.out(`== fc-${c.name} (${c.distro}) ==`);
    const probe = d.ssh(c, "uname -m");
    const row: Row = {
      c,
      arch: probe.code === 0 ? probe.out.trim() : "?",
      reached: probe.code === 0,
    };
    rows.push(row);
    if (!row.reached) {
      d.out(
        `FAIL reach: ssh -p ${c.port} fleet@127.0.0.1 did not answer (start the containers with bun run linux:containers)`,
      );
      continue;
    }
    row.smoke = await d.smoke(c);
  }

  if (commit) {
    const reached = rows.filter((r) => r.reached);
    d.out("");
    d.out(
      `== test suite: bun run test in ${reached.length} container(s) at once ==`,
    );
    const script = suiteScript(commit.sha);
    await Promise.all(
      reached.map(async (r) => {
        const res = await d.sshLong(r.c, script);
        const text = `${res.out}\n${res.err}`;
        r.suite = parseSuite(res.code, text);
        r.log = d.writeLog(r.c, text);
        d.out(`fc-${r.c.name}: test suite finished (log: ${r.log})`);
      }),
    );
  }

  d.out("");
  d.out("Result per distribution:");
  let failed = 0;
  for (const r of rows) {
    const smoke = !r.reached
      ? "not reached over SSH"
      : r.smoke?.ok
        ? `smoke PASS (${r.smoke.passed} of ${r.smoke.total})`
        : `smoke FAIL (${r.smoke?.passed ?? 0} of ${r.smoke?.total ?? 0})`;
    const s = r.suite;
    const suite = !commit
      ? ""
      : !r.reached
        ? ""
        : s?.pass === undefined
          ? `  suite FAIL (no totals: ${s?.last || "no output"})`
          : `  suite ${s.ok ? "PASS" : "FAIL"} (${s.pass} pass, ${s.skip} skip, ${s.fail} fail)`;
    const ok = r.reached && r.smoke?.ok && (!commit || r.suite?.ok);
    if (!ok) failed++;
    d.out(
      `${`fc-${r.c.name}`.padEnd(15)} ${ok ? "pass" : "FAIL"}  ${r.c.distro.padEnd(20)} ${r.arch.padEnd(8)} ${smoke}${suite}`,
    );
  }
  for (const r of rows) {
    const f = r.suite?.failures ?? [];
    if (f.length === 0) continue;
    d.out("");
    d.out(`Failing tests in fc-${r.c.name} (log: ${r.log}):`);
    for (const name of f.slice(0, MAX_LISTED)) d.out(`- ${name}`);
    if (f.length > MAX_LISTED)
      d.out(`- and ${f.length - MAX_LISTED} more in the log`);
  }
  d.out("");
  d.out(
    failed
      ? `linux smoke: FAIL (${failed} of ${rows.length} distributions failed)`
      : `linux smoke: PASS (all ${rows.length} distributions)`,
  );
  d.out("Not tested on Linux:");
  for (const line of NOT_TESTED_IN_CONTAINERS) d.out(`- ${line}`);
  return failed ? 1 : 0;
}

/** The Linux host inside one container, reached over SSH from the Mac. */
export function sshHost(c: Container): LinuxHost {
  const base = sshOptions(c);
  return {
    how: `in fc-${c.name} over SSH`,
    exec: (argv, opts) =>
      sync(spawnSync("ssh", [...base, remoteCommand(argv, opts)], SYNC)),
    copy: (from, to) =>
      sync(
        spawnSync("ssh", [...base, `cat > ${shq(to)}`], {
          ...SYNC,
          input: readFileSync(from),
        }),
      ),
    startCore: (script, socket): ChildProcess =>
      spawn("ssh", [...base, `exec bun ${shq(script)} ${shq(socket)}`], {
        stdio: ["pipe", "pipe", "pipe"],
      }),
  };
}

const SYNC = {
  encoding: "utf8" as const,
  input: "",
  timeout: 300_000,
  maxBuffer: 64 * 1024 * 1024,
};

function sync(r: ReturnType<typeof spawnSync>): LinuxResult {
  return {
    code: r.status ?? 1,
    out: String(r.stdout ?? "").trim(),
    err: String(r.stderr ?? "").trim(),
  };
}

/** The suite in one container may take a while under emulation; stop it after an hour. */
export const SUITE_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Run a long command in a container over SSH, collecting its output; it is stopped after
 * `timeoutMs`, and `who` names the command that stopped it. Never rejects.
 */
export function sshLongRun(
  c: Container,
  command: string,
  timeoutMs: number,
  who: string,
): Promise<LinuxResult> {
  return new Promise((done) => {
    const p = spawn("ssh", [...sshOptions(c), command], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (b: Buffer) => {
      out += b.toString();
    });
    p.stderr.on("data", (b: Buffer) => {
      err += b.toString();
    });
    const timer = setTimeout(() => {
      err += `\n${who}: stopped after ${timeoutMs / 60000} minutes`;
      p.kill();
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      done({ code: 1, out, err: `${err}\n${e.message}` });
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, out, err });
    });
  });
}

/** The real dependencies, for `bun run smoke:linux` on the Mac. */
export function realContainerDeps(repo: string): ContainerSmokeDeps & {
  dispose: () => void;
} {
  const builder = makeBuilder();
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  return {
    platform: process.platform,
    out: (l) => console.log(l),
    ssh: (c, command) =>
      sync(spawnSync("ssh", [...sshOptions(c), command], SYNC)),
    sshLong: (c, command) =>
      sshLongRun(c, command, SUITE_TIMEOUT_MS, "smoke:linux"),
    // The emulated amd64 containers have no Landlock syscalls, so there the sandbox is refused.
    smoke: (c) =>
      smokeOn(sshHost(c), (l) => console.log(l), builder, {
        sandbox: c.platform === "linux/amd64" ? "refused" : "pass",
      }),
    commit: () => {
      const head = git("rev-parse", "HEAD");
      if (head.status !== 0) return undefined;
      const status = git("status", "--porcelain");
      return {
        sha: head.stdout.trim(),
        dirty: (status.stdout ?? "").trim() !== "",
      };
    },
    writeLog: (c, text) => {
      const dir = join(repo, ".fleet", "linux", "smoke");
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${c.name}-suite.log`);
      writeFileSync(path, text);
      return path;
    },
    dispose: () => builder.dispose(),
  };
}
