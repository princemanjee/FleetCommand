// Task P30.SS1.SH1.T28, two faults of the landing queue seen on DeskCam on 24 Dec 2026:
//   1. main and the branch had both changed .fleet-plan/plan.json, and the plan's merge driver printed
//      its message into git merge-tree's output, where the landing took it for the merged tree.
//   2. a landing whose runner was killed, or whose catch-up worker finished without a report, stood
//      still for ever: nothing noticed and nothing took it up again.
// Real git in throwaway repositories, a real runner process killed with SIGKILL; the terminals, the
// catch-up worker and the machines are stand-ins, so no core, harness or live install is touched.
// The same command on macOS and Windows: bun test test/land-recover.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import {
  CATCHUP_QUIET_MS,
  enqueueLanding,
  LAND_LOCK_FILE,
  type LandOptions,
  landDir,
  landPass,
  landStatus,
  MAX_RUNNER_DEATHS,
  readLandQueue,
  runLandQueue,
  waitingLine,
} from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { readMergeTree } from "../src/merge-tree.ts";
import {
  MERGE_DRIVER,
  SHARED_PLAN_REL,
  serializeShared,
} from "../src/plan-share.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-rec-")));
process.env.FLEET_HOME = join(base, "home");
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const saved = Object.fromEntries(
  Object.keys(IDENTITY).map((k) => [k, process.env[k]]),
);
Object.assign(process.env, IDENTITY);
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

const posix = (p: string) => p.replaceAll("\\", "/");
const src = (f: string) =>
  fileURLToPath(new URL(`../src/${f}`, import.meta.url));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repository with a bare origin and the accepted Task T1 on `fleet/cmd/T1`. */
async function repo(policy = "merge-commit"): Promise<string> {
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "shared.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(base, "init", "-q", "--bare", "-b", "main", `${dir}-origin.git`);
  git(dir, "remote", "add", "origin", `${dir}-origin.git`);
  git(dir, "push", "-q", "origin", "main");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    `schema_version = 1\n\n[merge]\npolicy = "${policy}"\n\n[land]\nauto = true\n`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(dir, { level: "task", id: "T1", parent: "S1", title: "T1" });
  commitOn(dir, { "T1.txt": "T1\n" });
  await acceptItem(dir, "T1", "good work");
  return dir;
}

/** A commit on `fleet/cmd/T1`, made in a worktree that is removed again unless `keep`. */
function commitOn(
  dir: string,
  files: Record<string, string>,
  o: { mergeMain?: boolean; keep?: boolean } = {},
): string {
  const wt = join(base, `w${n++}`, "cmd-T1");
  const branch = "fleet/cmd/T1";
  const has =
    spawnSync("git", ["rev-parse", "--verify", `refs/heads/${branch}`], {
      cwd: dir,
    }).status === 0;
  git(
    dir,
    "worktree",
    "add",
    "-q",
    ...(has ? [wt, branch] : ["-b", branch, wt, "main"]),
  );
  if (o.mergeMain) spawnSync("git", ["merge", "-q", "main"], { cwd: wt });
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(wt, f, ".."), { recursive: true });
    writeFileSync(join(wt, f), text);
  }
  git(wt, "add", ".");
  // git reads the machine's clock: the commit gets the test's time, so it stays beside what the code under
  // test compares it with when the tests' clock is moved (test/shifted-clock.ts).
  const given = process.env.GIT_COMMITTER_DATE;
  process.env.GIT_COMMITTER_DATE = given ?? new Date().toISOString();
  try {
    git(wt, "commit", "-q", "-m", "work on T1");
  } finally {
    if (given === undefined) delete process.env.GIT_COMMITTER_DATE;
  }
  if (!o.keep) git(dir, "worktree", "remove", "--force", wt);
  return wt;
}

function commitOnMain(dir: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-f", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", "main moves on");
}

const stubs = (extra: LandOptions = {}): LandOptions => ({
  teardown: async () => "closed 1 terminal(s)",
  dispatchCatchup: async (root, task) => {
    await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
    return "a stand-in worker";
  },
  onSectors: async () => [],
  icon: false,
  ...extra,
});

const events = (dir: string, kind: string) =>
  readLedger(ledgerPath(dir)).records.filter((r) => r.kind === kind);

/** `fleetctl land status`; the run it starts is the real queue with stand-in steps. */
async function status(dir: string, s: LandOptions = stubs()) {
  const lines: string[] = [];
  let started = 0;
  const code = await runLandCommand(["status", "--root", dir], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    land: s,
    start: async (root) => {
      started++;
      await runLandQueue(root, s);
      return true;
    },
  });
  return { code, text: lines.join("\n"), started };
}

describe("the plan's merge message stays out of the merge", () => {
  test("readMergeTree takes the object id, never a driver's line, and refuses output without one", () => {
    const id = "a".repeat(40);
    expect(readMergeTree(`${id}\n`)).toEqual({ tree: id, rest: [] });
    expect(
      readMergeTree(
        `merged the plan: 0 conflicts listed for the First Mate\n${id}\nx.txt`,
      ),
    ).toEqual({ tree: id, rest: ["x.txt"] });
    expect(() => readMergeTree("merged the plan: 0 conflicts")).toThrow(
      "git merge-tree printed no tree: merged the plan",
    );
  });

  // "installed": a fleetctl from before this fix, still named in the checkout's git config.
  for (const driver of ["this", "installed"] as const)
    test(`plan.json changed on main and on the branch lands (${driver} fleetctl's driver)`, async () => {
      const dir = await repo();
      const cli = `"${posix(process.execPath)}" "${posix(src("cli.ts"))}" plan merge-driver %O %A %B`;
      git(
        dir,
        "config",
        `merge.${MERGE_DRIVER}.driver`,
        driver === "this"
          ? cli
          : `echo "merged the plan: 0 conflicts listed for the First Mate"; ${cli}`,
      );
      const plan = requirePlan(dir);
      const withTitle = (id: string, title: string) =>
        serializeShared({
          ...plan,
          items: plan.items.map((i) => (i.id === id ? { ...i, title } : i)),
        });
      const file = SHARED_PLAN_REL;
      commitOnMain(dir, {
        ".fleet-plan/.gitattributes": `plan.json merge=${MERGE_DRIVER}\n`,
        [file]: serializeShared(plan),
      });
      // The branch starts again from here, so both sides change one common plan.
      git(dir, "branch", "-f", "fleet/cmd/T1", "main");
      commitOn(dir, { "T1.txt": "T1\n", [file]: withTitle("F1", "branch F") });
      await acceptItem(dir, "T1", "good work");
      commitOnMain(dir, { [file]: withTitle("P1", "main P") });

      // What git itself hands the landing: only this fleetctl's driver leaves the id first.
      const raw = git(
        dir,
        "merge-tree",
        "--write-tree",
        "--no-messages",
        "main",
        "fleet/cmd/T1",
      );
      if (driver === "this") expect(raw).toMatch(/^[0-9a-f]{40}$/);
      else expect(raw).toStartWith("merged the plan");

      await enqueueLanding(dir, "T1", stubs());
      const r = await runLandQueue(dir, stubs());
      expect(r.stuck).toEqual([]);
      expect(r.landed).toEqual(["T1"]);
      const landed = git(dir, "show", `main:${file}`);
      expect(landed).toContain("branch F");
      expect(landed).toContain("main P");
      expect(git(`${dir}-origin.git`, "rev-parse", "main")).toBe(
        git(dir, "rev-parse", "main"),
      );
    });
});

describe("a landing whose runner died", () => {
  /** A real `land` runner that hangs in its merge, killed there; its pid. */
  async function killedRunner(dir: string): Promise<number> {
    const script = join(base, `runner${n++}.ts`);
    const mark = `${script}.merging`;
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
import { runLandQueue } from ${JSON.stringify(posix(src("land.ts")))};
await runLandQueue(${JSON.stringify(dir)}, {
  icon: false,
  merge: async () => {
    writeFileSync(${JSON.stringify(mark)}, "");
    await new Promise((r) => setTimeout(r, 100_000));
    throw new Error("not reached");
  },
});
`,
    );
    const p = spawn(process.execPath, [script], { stdio: "ignore" });
    children.push(p);
    const until = Date.now() + 60_000;
    while (!existsSync(mark)) {
      if (Date.now() > until) throw new Error("the runner never started");
      await new Promise((r) => setTimeout(r, 50));
    }
    // Alive: nothing is wrong, and nothing is started beside it.
    const live = await status(dir);
    expect(live.text).toMatch(/T1 {2}waited \d+m {2}landing$/);
    expect(live.started).toBe(0);
    const gone = new Promise((r) => p.once("exit", r));
    p.kill("SIGKILL");
    await gone;
    return p.pid as number;
  }

  test("land status says the runner died and the landing goes on", async () => {
    const dir = await repo();
    await enqueueLanding(dir, "T1", stubs());
    const pid = await killedRunner(dir);
    expect(readLandQueue(dir)[0]?.state).toBe("landing");

    const s = await status(dir);
    expect(s.code).toBe(0);
    expect(s.text).toContain(`landing: its runner (process ${pid}) died`);
    expect(s.text).toContain("taken up again");
    expect(s.started).toBe(1);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
    expect(events(dir, "land.queued").at(-1)?.data?.why).toContain(
      "the runner died",
    );
    expect((await status(dir)).text).toBe("nothing waiting to land");
  });

  test("the watcher's pass takes it up too", async () => {
    const dir = await repo();
    await enqueueLanding(dir, "T1", stubs());
    await killedRunner(dir);
    expect(await landPass(dir, "dock", stubs())).toEqual([]);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
  });

  test(`after ${MAX_RUNNER_DEATHS} dead runners it is stuck, not taken up for ever; a retry starts afresh`, async () => {
    const dir = await repo();
    await enqueueLanding(dir, "T1", stubs());
    const file = join(landDir(dir), "queue.json");
    const die = () => {
      const q = JSON.parse(readFileSync(file, "utf8"));
      Object.assign(q.entries[0], {
        state: "landing",
        runner_deaths: MAX_RUNNER_DEATHS,
      });
      writeFileSync(file, JSON.stringify(q));
      rmSync(join(landDir(dir), LAND_LOCK_FILE), { force: true });
    };
    die();
    const r = await runLandQueue(dir, stubs());
    expect(r.landed).toEqual([]);
    expect(r.stuck[0]?.reason).toContain("runner died");
    expect((await status(dir)).started).toBe(0);
    await enqueueLanding(dir, "T1", stubs());
    expect((await runLandQueue(dir, stubs())).landed).toEqual(["T1"]);
  });
});

describe("a catch-up worker that finished unseen", () => {
  const later = (ms: number): LandOptions =>
    stubs({ now: () => new Date(Date.now() + ms) });
  const quiet = CATCHUP_QUIET_MS + 60_000;

  /** T1 conflicts with main and waits on its catch-up worker. */
  async function catchingUp(s = stubs()): Promise<string> {
    const dir = await repo();
    commitOn(dir, { "shared.txt": "branch side\n" });
    await acceptItem(dir, "T1", "good work");
    commitOnMain(dir, { "shared.txt": "main side\n" });
    await enqueueLanding(dir, "T1", s);
    expect((await runLandQueue(dir, s)).catchingUp).toHaveLength(1);
    return dir;
  }

  test("main merged in, committed and quiet, with no report: said, and landed", async () => {
    const dir = await catchingUp();
    commitOn(dir, { "shared.txt": "both\n" }, { mergeMain: true });
    // Just committed: the worker may still be running the check.
    const soon = await status(dir);
    expect(soon.text).toContain("catch-up worker 1 of 3 working");
    expect(soon.started).toBe(0);

    const s = await status(dir, later(quiet));
    expect(s.text).toContain(
      "catch-up worker 1 of 3 finished without a report",
    );
    expect(s.started).toBe(1);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
    expect(git(dir, "show", "main:shared.txt")).toBe("both");
  });

  test("a worker still at it is left alone: nothing merged, uncommitted work, recent turns, or a wait it reported", async () => {
    const dir = await catchingUp();
    const working = async () => {
      const [w] = landStatus(dir, later(quiet));
      return waitingLine(w as never);
    };
    expect(await working()).toContain("working");

    const wt = commitOn(
      dir,
      { "shared.txt": "both\n" },
      { mergeMain: true, keep: true },
    );
    writeFileSync(join(wt, "half.txt"), "not committed\n");
    expect(await working()).toContain("working");
    rmSync(join(wt, "half.txt"));
    expect(await working()).toContain("finished without a report");

    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "paused", line: "waiting for the PC" },
    });
    expect(await working()).toContain("working");
  });

  test("a turn of the worker's within the quiet time counts as at work", async () => {
    // Sent two quiet times ago, committed just after that; the turn is now.
    const dir = await catchingUp(later(-2 * quiet));
    process.env.GIT_COMMITTER_DATE = new Date(
      Date.now() - 1.5 * quiet,
    ).toISOString();
    try {
      commitOn(dir, { "shared.txt": "both\n" }, { mergeMain: true });
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    const line = () => waitingLine(landStatus(dir)[0] as never);
    expect(line()).toContain("finished without a report");
    await appendEvent(dir, { kind: "usage.tokens", data: { task: "T1" } });
    expect(line()).toContain("working");
  });

  test("a worker that reported done with no run left to land it is taken up by land status", async () => {
    const dir = await catchingUp();
    commitOn(dir, { "shared.txt": "both\n" }, { mergeMain: true });
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "done", line: "merged main in" },
    });
    const s = await status(dir);
    expect(s.text).toContain("worker reported done, landing");
    expect(s.started).toBe(1);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
  });
});
