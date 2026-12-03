// `bun run linux:test`: FleetCommand's test suite on each of the Mac's six Linux containers
// (containers/linux/, started by `bun run linux:containers`), with one table of pass or FAIL per
// distribution (task P2.SS1.SH1.T66).
//
//   bun run linux:test                   all six at once
//   bun run linux:test -- --only fedora  one container (repeatable)
//
// In each container, over SSH: first `fleet-install` catches FleetCommand up to the Mac's main (the
// Linux installer, scripts/install.sh, as a user runs it; it does nothing when that commit is
// installed already), then the suite (`bun run test`) runs on the installed commit in a throwaway
// worktree of the installed clone under /tmp, removed afterwards, so the install's own files are
// never touched. Lint, format and
// typecheck, the rest of `bun run check`, are the same on every system and are left to the Mac.
//
// Docker work runs on the Mac only, so this refuses to run anywhere but macOS. Each container's
// install and suite output is kept in .fleet/linux/test/, with the table as results.txt.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  CLONE,
  CONTAINERS,
  type Container,
  FLEETCTL,
  parseProbe,
} from "./linux-containers.ts";
import {
  MAX_LISTED,
  parseSuite,
  type SuiteResult,
  sshLongRun,
} from "./linux-smoke-containers.ts";
import type { LinuxResult } from "./linux-smoke.ts";

export type LinuxTestOptions = { only: string[] };

export function parseTestArgs(argv: string[]): LinuxTestOptions {
  const o: LinuxTestOptions = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--only") {
      const name = argv[++i];
      if (!name || !CONTAINERS.some((c) => c.name === name))
        throw new Error(
          `linux:test: --only takes one of ${CONTAINERS.map((c) => c.name).join(", ")}`,
        );
      o.only.push(name);
    } else throw new Error(`linux:test: unknown option ${a}`);
  }
  return o;
}

/** The keeper in each container (containers/linux/fleet-install.sh), by its full path. */
export const CATCH_UP = "/usr/local/bin/fleet-install";

/** What is installed in a container: its architecture, fleetctl's version and the clone's commit. */
export const INSTALLED =
  'echo "arch=$(uname -m)"; ' +
  `echo "fleetctl=$(${FLEETCTL} --version 2>/dev/null)"; ` +
  `echo "commit=$(git -C ${CLONE} rev-parse HEAD 2>/dev/null)"`;

/**
 * The suite in a container: a throwaway worktree of the installed clone at `sha` (as an agent's
 * Berth is a worktree of the registered clone on the Mac and the PC), `bun install` from the
 * lockfile, `bun run test`; the worktree is removed whatever happens.
 */
export function testScript(sha: string): string {
  if (!/^[0-9a-f]{7,40}$/.test(sha))
    throw new Error(`linux:test: not a commit id: ${sha}`);
  return [
    "set -e",
    `c=${CLONE}`,
    "d=$(mktemp -u /tmp/fleetsuite-XXXXXX)",
    `trap 'git -C "$c" worktree remove --force "$d" 2>/dev/null; rm -rf "$d"' EXIT`,
    `git -C "$c" worktree add -q --detach "$d" ${sha}`,
    'cd "$d"',
    "bun install --frozen-lockfile >/dev/null",
    "bun run test",
  ].join("; ");
}

export type LinuxTestDeps = {
  platform: string;
  out: (line: string) => void;
  /** Run a command in a container over SSH; all containers run theirs at once. */
  ssh: (
    c: Container,
    command: string,
    timeoutMs: number,
  ) => Promise<LinuxResult>;
  /** The Mac's main, the commit every container should have installed; undefined when unknown. */
  macMain: () => string | undefined;
  /** Keep a container's output (`kind` is install or suite); returns where. */
  writeLog: (c: Container, kind: string, text: string) => string;
  /** Keep the table; returns where. */
  writeResults: (text: string) => string;
};

export type Row = {
  c: Container;
  arch: string;
  /** Why it failed before the suite ran, or undefined. */
  problem?: string;
  fleetctl?: string;
  commit?: string;
  suite?: SuiteResult;
  logs: string[];
};

/** A catch-up may build fleetctl and fetch the agent programs; far longer under emulation. */
export const CATCH_UP_TIMEOUT_MS = 45 * 60 * 1000;
/** The suite in one container; stopped after an hour (emulation is slow). */
export const TEST_TIMEOUT_MS = 60 * 60 * 1000;

/** SSH answers 255 when it cannot reach the container at all. */
function unreachable(r: LinuxResult): boolean {
  return r.code === 255;
}

async function testOne(
  c: Container,
  want: string,
  d: LinuxTestDeps,
): Promise<Row> {
  const row: Row = { c, arch: "?", logs: [] };
  const up = await d.ssh(c, CATCH_UP, CATCH_UP_TIMEOUT_MS);
  row.logs.push(d.writeLog(c, "install", `${up.out}\n${up.err}`));
  if (unreachable(up)) {
    row.problem = `not reached over SSH (start it: bun run linux:containers --only ${c.name})`;
    return row;
  }
  const info = await d.ssh(c, INSTALLED, 60_000);
  const p = parseProbe(info.out);
  row.arch = p.arch || "?";
  row.fleetctl = p.fleetctl || undefined;
  row.commit = p.commit || undefined;
  if (up.code !== 0) {
    const last = `${up.out}\n${up.err}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    row.problem = `install failed (${last ?? `exit ${up.code}`})`;
    return row;
  }
  if (!row.fleetctl || !row.commit) {
    row.problem = "no fleetctl after the install";
    return row;
  }
  if (row.commit !== want) {
    row.problem = `installed ${row.commit.slice(0, 7)}, not the Mac's main ${want.slice(0, 7)}`;
    return row;
  }
  const s = await d.ssh(c, testScript(row.commit), TEST_TIMEOUT_MS);
  const text = `${s.out}\n${s.err}`;
  row.suite = parseSuite(s.code, text);
  row.logs.push(d.writeLog(c, "suite", text));
  return row;
}

export function rowPassed(r: Row): boolean {
  return r.problem === undefined && r.suite?.ok === true;
}

function testsCell(r: Row): string {
  if (r.problem !== undefined) return r.problem;
  const s = r.suite;
  if (s?.pass === undefined) return `no totals: ${s?.last || "no output"}`;
  return `${s.pass} pass, ${s.skip} skip, ${s.fail} fail`;
}

/** The table: one line per distribution, columns padded to fit. */
export function table(rows: Row[]): string[] {
  const head = [
    "container",
    "distribution",
    "arch",
    "fleetctl installed",
    "tests",
    "result",
  ];
  const cells = rows.map((r) => [
    `fc-${r.c.name}`,
    r.c.distro,
    r.arch,
    r.fleetctl ?? "-",
    testsCell(r),
    rowPassed(r) ? "PASS" : "FAIL",
  ]);
  const width = head.map((h, i) =>
    Math.max(h.length, ...cells.map((c) => (c[i] ?? "").length)),
  );
  const line = (c: string[]) =>
    c
      .map((x, i) => (i === c.length - 1 ? x : x.padEnd(width[i] ?? 0)))
      .join("  ");
  return [
    line(head),
    line(width.map((w) => "-".repeat(w))),
    ...cells.map(line),
  ];
}

/** Run it all; returns the exit code (0 only when every chosen distribution passed). */
export async function runLinuxTest(
  o: LinuxTestOptions,
  d: LinuxTestDeps,
): Promise<number> {
  if (d.platform !== "darwin") {
    d.out(
      "linux:test: REFUSED. The Linux containers run on the Mac only, never on the PC (or anywhere else).",
    );
    return 1;
  }
  const want = d.macMain();
  if (want === undefined) {
    d.out("linux:test: PROBLEM: this checkout's repository has no main branch");
    return 1;
  }
  const chosen = o.only.length
    ? CONTAINERS.filter((c) => o.only.includes(c.name))
    : CONTAINERS;
  d.out(
    `linux:test: the Mac's main ${want.slice(0, 7)} in ${chosen.map((c) => `fc-${c.name}`).join(", ")}`,
  );
  d.out(
    "Each container catches up with the Linux installer, then runs bun run test; all at once. This takes a while.",
  );
  const rows = await Promise.all(
    chosen.map(async (c) => {
      const r = await testOne(c, want, d);
      d.out(
        `fc-${c.name}: ${rowPassed(r) ? "PASS" : "FAIL"} (${testsCell(r)})`,
      );
      return r;
    }),
  );

  const failed = rows.filter((r) => !rowPassed(r)).length;
  const lines = [
    `Linux test run of the Mac's main ${want.slice(0, 7)}:`,
    "",
    ...table(rows),
  ];
  for (const r of rows) {
    const f = r.suite?.failures ?? [];
    if (f.length === 0) continue;
    lines.push("", `Failing tests in fc-${r.c.name}:`);
    for (const name of f.slice(0, MAX_LISTED)) lines.push(`- ${name}`);
    if (f.length > MAX_LISTED)
      lines.push(`- and ${f.length - MAX_LISTED} more in its suite log`);
  }
  lines.push(
    "",
    failed
      ? `linux:test: FAIL (${failed} of ${rows.length} distributions failed)`
      : `linux:test: PASS (all ${rows.length} distributions)`,
  );
  const where = d.writeResults(`${lines.join("\n")}\n`);
  d.out("");
  for (const l of lines) d.out(l);
  d.out(`Logs and this table: ${dirname(where)}`);
  return failed ? 1 : 0;
}

/** The real dependencies, for `bun run linux:test` on the Mac. */
export function realTestDeps(repo: string): LinuxTestDeps {
  const dir = join(repo, ".fleet", "linux", "test");
  return {
    platform: process.platform,
    out: (l) => console.log(l),
    ssh: (c, command, timeoutMs) =>
      sshLongRun(c, command, timeoutMs, "linux:test"),
    macMain: () => {
      const r = spawnSync(
        "git",
        ["-C", repo, "rev-parse", "--verify", "-q", "refs/heads/main"],
        { encoding: "utf8" },
      );
      return r.status === 0 ? r.stdout.trim() : undefined;
    },
    writeLog: (c, kind, text) => {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${c.name}-${kind}.log`);
      writeFileSync(path, text);
      return path;
    },
    writeResults: (text) => {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, "results.txt");
      writeFileSync(path, text);
      return path;
    },
  };
}

if (import.meta.main) {
  let o: LinuxTestOptions;
  try {
    o = parseTestArgs(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  process.exit(
    await runLinuxTest(o, realTestDeps(resolve(dirname(import.meta.dir)))),
  );
}
