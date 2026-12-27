// Task P30.SS1.SH1.T22: a landing stuck on every retry because its merge-check folder could not be
// removed (EBUSY on Windows), after a killed landing left its test stand-ins running in it. Each
// check now has a folder of its own, and a cancel ends everything a check started. Throwaway
// repositories in a temporary folder; every process started here is ended here.
// The same command on macOS and Windows: bun test test/merge-check-leftover.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cancelChecks } from "../src/check-procs.ts";
import { runRepoCheck } from "../src/merge-guard.ts";
import { processEnd } from "../src/proc.ts";
import { type Noted, noteProcess, stillRuns } from "./same-process.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-leftover-")));
const started: Noted[] = [];
afterAll(async () => {
  for (const p of started) if (stillRuns(p)) processEnd(p.pid);
  await Bun.sleep(500);
  rmSync(base, { recursive: true, force: true, maxRetries: 10 });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repository whose check is `bun check.js`, with `files` committed. */
function repo(
  name: string,
  files: Record<string, string>,
): { dir: string; head: string } {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, scripts: { check: "bun check.js" } }),
  );
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(dir, f), text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return { dir, head: git(dir, "rev-parse", "HEAD") };
}

/** A check that starts a stand-in of its own, writes both pids to `pids` and never ends. */
function hanging(pids: string): Record<string, string> {
  return {
    "stand-in.js": "setInterval(() => {}, 1000);\n",
    "check.js": [
      'const { spawn } = require("node:child_process");',
      'const c = spawn(process.execPath, ["stand-in.js"], { detached: true, stdio: "ignore" });',
      `require("node:fs").writeFileSync(${JSON.stringify(pids)}, process.pid + " " + c.pid);`,
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  };
}

async function until(what: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("waited too long");
    await Bun.sleep(100);
  }
}

async function pidsIn(file: string, dir: string): Promise<Noted[]> {
  await until(
    () => existsSync(file) && readFileSync(file, "utf8").includes(" "),
  );
  const pids = readFileSync(file, "utf8")
    .split(" ")
    .map((x) => noteProcess(Number(x)));
  started.push(...pids);
  // Until the check has noted what its step started, in the record it keeps beside its folder.
  const noted = () =>
    checkFolders(dir)
      .filter((f) => f.endsWith(".procs.json"))
      .map((f) => readFileSync(join(dir, ".fleet", "merge-check", f), "utf8"));
  await until(() =>
    pids.every((p) =>
      noted().some((text) => new RegExp(`"pid":\\s*${p.pid}\\b`).test(text)),
    ),
  );
  return pids;
}

const alive = (pids: Noted[]) => pids.filter(stillRuns);
const checkFolders = (dir: string) =>
  readdirSync(join(dir, ".fleet", "merge-check"));

describe("merge check leftovers (P30.SS1.SH1.T22)", () => {
  test("a leftover folder that a process holds does not fail the check", async () => {
    const { dir, head } = repo("locked", { "check.js": "process.exit(0);\n" });
    const left = join(dir, ".fleet", "merge-check", "t1");
    mkdirSync(left, { recursive: true });
    // On Windows a process's working folder cannot be removed (EBUSY).
    const holder = spawn(
      process.execPath,
      ["-e", "console.log('up'); setInterval(() => {}, 1000)"],
      { cwd: left, stdio: ["ignore", "pipe", "ignore"] },
    );
    started.push(noteProcess(holder.pid as number));
    await new Promise((up) => holder.stdout?.once("data", up));
    try {
      const r = await runRepoCheck(dir, head, "t1");
      expect(r).toEqual({ ran: true, ok: true, steps: ["bun check.js"] });
      if (process.platform === "win32") expect(existsSync(left)).toBe(true);
    } finally {
      const gone = new Promise((done) => holder.once("close", done));
      holder.kill();
      await gone;
    }
    // Free again: the next check removes it.
    await runRepoCheck(dir, head, "t1");
    expect(checkFolders(dir)).toEqual([]);
  });

  test("the check's folder reads the same in a file URL, and older folders of the task are removed (P30.SS1.SH1.T49)", async () => {
    const { dir, head } = repo("names", {
      "check.js":
        'const at = import.meta.url; if (at.includes("%") || !at.includes("/t1+")) { console.error(at); process.exit(5); }\n',
    });
    const home = join(dir, ".fleet", "merge-check");
    for (const old of ["t1", "t1~abc", "t1+abc", "t10~abc", "t10+abc"])
      mkdirSync(join(home, old), { recursive: true });
    const r = await runRepoCheck(dir, head, "t1");
    expect(r).toEqual({ ran: true, ok: true, steps: ["bun check.js"] });
    // Another task's are left to that task.
    expect(checkFolders(dir).sort()).toEqual(["t10+abc", "t10~abc"]);
  });

  test("a cancel stops a running check and everything it started", async () => {
    const file = join(base, "live-pids");
    const { dir, head } = repo("live", hanging(file));
    const run = runRepoCheck(dir, head, "t1");
    const pids = await pidsIn(file, dir);
    expect(alive(pids)).toEqual(pids);
    expect(cancelChecks(dir, "t1")).toBe(true);
    const r = await run;
    expect(r).toMatchObject({ ran: true, ok: false, step: "cancelled" });
    expect(alive(pids)).toEqual([]);
    expect(checkFolders(dir)).toEqual([]);
  });

  test("a cancel ends what a killed check left running", async () => {
    const file = join(base, "dead-pids");
    const { dir, head } = repo("dead", hanging(file));
    const guard = pathToFileURL(
      join(import.meta.dir, "..", "src", "merge-guard.ts"),
    ).href;
    const script = join(base, "runner.ts");
    writeFileSync(
      script,
      `import { runRepoCheck } from ${JSON.stringify(guard)};\nawait runRepoCheck(${JSON.stringify(dir)}, ${JSON.stringify(head)}, "t1");\n`,
    );
    const runner = spawn(process.execPath, [script], { stdio: "ignore" });
    started.push(noteProcess(runner.pid as number));
    const pids = await pidsIn(file, dir);
    // Only the runner, as a killed landing: what it started stays.
    const gone = new Promise((done) => runner.once("close", done));
    runner.kill("SIGKILL");
    await gone;
    expect(alive(pids).length).toBeGreaterThan(0);
    expect(cancelChecks(dir, "t1")).toBe(false);
    await until(() => alive(pids).length === 0, 15_000);
  });
});
