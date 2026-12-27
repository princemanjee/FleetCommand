// Plan task 46: fleetctl teardown and recover. The unit tests run against a scripted fake
// client and throwaway repositories (git, a commissioned silo, a stored plan, real berths).
// The integration tests start a private herdr-core (test/private-core.ts), dispatch the fake
// harness (test/fixtures/fake-harness.mjs) into it, and tear it down; they never touch the
// default session, and they skip where there is no `hc` program. The core restart in the
// recovery test is of the private core the test started itself.
// The same command on macOS and Windows: bun test --timeout 120000 test/teardown.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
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
import { listAgents, type ShipClass } from "../src/adapters.ts";
import { getBerth, listBerths, listWorktrees } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT, dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { type LedgerRecord, readLedger } from "../src/ledger.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import {
  lastStatus,
  rebuildTaskMap,
  refusalsFor,
  TEARDOWN_EVENT,
  TeardownError,
  taskHistory,
  teardownTask,
} from "../src/teardown.ts";
import { runTeardownCommand } from "../src/teardown-cli.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";
import { commitGateWork } from "../dev/gate-work.ts";
import { proveBerth } from "./berth-work.ts";

// git, the ledger lock and a private core are all slow on a loaded machine.
setDefaultTimeout(120_000);

const FAKE = join(import.meta.dir, "fixtures", "fake-harness.mjs");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-teardown-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const BRANCH = `fleet/cmd/${TASK}`;
const LEDGER = { home: base, mirrorDir: null };
const OPTS = { home: base, ledger: LEDGER };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repository with one commit and the sample plan stored. */
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

const records = (repo: string): LedgerRecord[] =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records;
const kinds = (repo: string) => records(repo).map((r) => r.kind);

let standIns = 0;
/** The Commander reports from inside its berth, as the brief tells it to. */
async function reportFrom(
  berth: string,
  state: string,
  line: string,
): Promise<void> {
  // A build Task's done is refused while its branch changes no file (task P10.SS1.SH1.T189): the stand-in
  // build commits one file, kept on a branch of its own so it never counts as work teardown would lose.
  if (state === "done") commitGateWork(berth, `stand-in-${++standIns}`);
  await report(
    {
      state,
      line,
      ...(state === "done" ? { proof: await proveBerth(berth) } : {}),
    },
    { cwd: berth, ...LEDGER },
  );
}

function branchExists(repo: string, name: string): boolean {
  return git(repo, "branch", "--list", name) !== "";
}

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { "fleet.task": TASK },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

/** A fake core that holds the given terminals; kill finishes them and rm removes them. */
function fakeCore(initial: Terminal[] = []) {
  const calls: string[] = [];
  let terminals = [...initial];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push(method);
      switch (method) {
        case "terminal.list":
          return {
            terminals: terminals.filter(
              (t) =>
                (params?.all === true || t.state === "live") &&
                Object.entries(params?.labels ?? {}).every(
                  ([k, v]) => t.labels[k] === v,
                ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.kill": {
          const t = terminals.find((x) => x.address === params.terminal);
          if (t) t.state = "finished";
          return t ?? term({ state: "finished" });
        }
        case "terminal.rm":
          terminals = terminals.filter((x) => x.address !== params.terminal);
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return { client, calls, left: () => terminals };
}

describe("what the ledger says about a Task", () => {
  const rec = (
    kind: string,
    data: Record<string, unknown>,
    actor?: string,
  ): LedgerRecord => ({
    v: 1,
    id: `${kind}-${Math.random()}`,
    ts: new Date().toISOString(),
    kind,
    ...(actor === undefined ? {} : { actor }),
    data,
  });

  test("only the reports since the latest dispatch count, and `done` has to be the last word", () => {
    const rs = [
      rec("ship.report", { state: "done", line: "old" }, `cmd-${TASK}`),
      rec(DISPATCH_EVENT, { task: TASK }),
      rec("ship.report", { state: "working", line: "again" }, `cmd-${TASK}`),
      rec("ship.report", { state: "done", line: "other" }, "cmd-other"),
      rec(
        "ship.report",
        { state: "blocked", line: "stuck", key: "k" },
        `cmd-${TASK}`,
      ),
      rec(
        "ship.report",
        { state: "resolved", line: "ok", key: "k" },
        `cmd-${TASK}`,
      ),
    ];
    const h = taskHistory(rs, TASK, "linux");
    expect(h.reports.map((r) => r.line)).toEqual(["again", "stuck", "ok"]);
    expect(h.tornDown).toBe(false);
    // `resolved` closes a record; it does not say how the Task stands.
    expect(lastStatus(h.reports)?.state).toBe("blocked");
    rs.push(rec("ship.report", { state: "done", line: "fin" }, `cmd-${TASK}`));
    expect(lastStatus(taskHistory(rs, TASK, "linux").reports)?.state).toBe(
      "done",
    );
  });

  test("a teardown after the dispatch closes it; a new dispatch opens it again", () => {
    const rs = [
      rec(DISPATCH_EVENT, { task: TASK }),
      rec(TEARDOWN_EVENT, { task: TASK }),
    ];
    expect(taskHistory(rs, TASK, "linux").tornDown).toBe(true);
    rs.push(rec(DISPATCH_EVENT, { task: TASK }));
    expect(taskHistory(rs, TASK, "linux").tornDown).toBe(false);
  });

  test("a Task name is matched without regard to case where paths are", () => {
    const rs = [rec(DISPATCH_EVENT, { task: TASK })];
    expect(
      taskHistory(rs, TASK.toLowerCase(), "win32").dispatch,
    ).not.toBeNull();
    expect(taskHistory(rs, TASK.toLowerCase(), "linux").dispatch).toBeNull();
  });
});

describe("teardown against a fake core and real berths", () => {
  test("a Task with no terminal and no berth is a no-op and writes nothing", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(r.action).toBe("nothing");
    expect(r.event).toBeNull();
    expect(kinds(repo)).toEqual([]);
    expect(existsSync(join(repo, ".fleet", "reports"))).toBe(false);
    expect(core.calls.filter((c) => c !== "terminal.list")).toEqual([]);
  });

  test("a Commander that never reported done is refused, and nothing is touched", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    const core = fakeCore([term()]);
    const e = await teardownTask(core.client, { task: TASK, repo }, OPTS).catch(
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(TeardownError);
    expect((e as TeardownError).kind).toBe("unsafe");
    expect((e as TeardownError).message).toContain("never reported done");
    expect((e as TeardownError).message).toContain("--force");
    expect(core.calls).not.toContain("terminal.kill");
    expect(listBerths(repo).map((b) => b.task)).toEqual([TASK]);
    expect(existsSync(berth.path)).toBe(true);
    expect(kinds(repo)).toEqual([]);
  });

  test("uncommitted changes are named, then unmerged commits, and only a merged, reported Task goes", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "done", "built it");
    const core = fakeCore([term({ cwd: berth.path })]);
    const attempt = () =>
      teardownTask(core.client, { task: TASK, repo }, OPTS).catch(
        (x: unknown) => x as TeardownError,
      ) as Promise<TeardownError>;

    // 1. an uncommitted file
    writeFileSync(join(berth.path, "work.txt"), "w\n");
    let e = await attempt();
    expect(e.kind).toBe("unsafe");
    expect(e.refusals).toHaveLength(1);
    expect(e.message).toContain("1 uncommitted change");
    expect(e.message).toContain("work.txt");
    expect(existsSync(join(berth.path, "work.txt"))).toBe(true);

    // 2. committed, but on no other branch
    git(berth.path, "add", "work.txt");
    git(
      berth.path,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "-m",
      "add work",
    );
    e = await attempt();
    expect(e.kind).toBe("unsafe");
    expect(e.refusals).toHaveLength(1);
    expect(e.message).toContain(`1 commit on ${BRANCH}`);
    expect(e.message).toContain("add work");
    expect(core.calls).not.toContain("terminal.kill");

    // 3. merged into the default branch: nothing is lost, so it goes
    git(repo, "merge", "-q", "--ff-only", BRANCH);
    const r = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(r.action).toBe("torn_down");
    expect(r.forced).toBe(false);
    expect(r.closed).toEqual(["t1"]);
    expect(core.left()).toEqual([]);
    expect(listBerths(repo)).toEqual([]);
    expect(existsSync(berth.path)).toBe(false);
    expect(listWorktrees(repo).map((w) => w.path)).toHaveLength(1);
    expect(r.report).toEqual({ state: "done", line: "built it" });
    expect(branchExists(repo, BRANCH)).toBe(true);
    expect(kinds(repo)).toEqual([
      "task.proof_run",
      "ship.report",
      TEARDOWN_EVENT,
    ]);
  });

  test("the report is kept in the spacedock's reports folder", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "working", "starting");
    await reportFrom(berth.path, "done", "all finished");
    const r = await teardownTask(
      fakeCore([term({ cwd: berth.path })]).client,
      { task: TASK, repo },
      OPTS,
    );
    expect(r.reportFile).toBe(".fleet/reports/P1.SS1.SH2.T1.json");
    const kept = JSON.parse(
      readFileSync(join(repo, ".fleet", "reports", `${TASK}.json`), "utf8"),
    );
    expect(kept.task).toBe(TASK);
    expect(kept.final).toMatchObject({ state: "done", line: "all finished" });
    expect(kept.reports.map((x: { state: string }) => x.state)).toEqual([
      "working",
      "done",
    ]);
    const ev = records(repo).find((x) => x.kind === TEARDOWN_EVENT);
    expect(ev?.data).toMatchObject({
      task: TASK,
      closed: ["t1"],
      branch: BRANCH,
      report_file: r.reportFile,
      report: { state: "done", line: "all finished" },
      forced: false,
    });
  });

  test("a second run is a no-op", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "done", "ok");
    const core = fakeCore([term()]);
    expect(
      (await teardownTask(core.client, { task: TASK, repo }, OPTS)).action,
    ).toBe("torn_down");
    const before = kinds(repo);
    const again = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(again.action).toBe("nothing");
    expect(kinds(repo)).toEqual(before);
  });

  test("--force goes ahead, throws the uncommitted change away, says so, and keeps the branch", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    writeFileSync(join(berth.path, "scrap.txt"), "s\n");
    git(berth.path, "add", "scrap.txt");
    git(
      berth.path,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "-m",
      "scrap",
    );
    writeFileSync(join(berth.path, "loose.txt"), "l\n");
    const core = fakeCore([term()]);
    const r = await teardownTask(
      core.client,
      { task: TASK, repo, force: true },
      OPTS,
    );
    expect(r.action).toBe("torn_down");
    expect(r.forced).toBe(true);
    expect(r.overridden.join("\n")).toContain("loose.txt");
    expect(r.overridden.join("\n")).toContain("never reported done");
    expect(r.overridden.join("\n")).toContain("scrap");
    expect(existsSync(berth.path)).toBe(false);
    // the commit is still on its branch
    expect(git(repo, "log", "--format=%s", BRANCH)).toContain("scrap");
    const ev = records(repo).find((x) => x.kind === TEARDOWN_EVENT);
    expect(ev?.data).toMatchObject({ forced: true });
    expect((ev?.data?.overridden as string[]).length).toBe(3);
  });

  test("commits on a detached HEAD are named as lost, not as merely unmerged", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "done", "ok");
    git(berth.path, "checkout", "-q", "--detach");
    writeFileSync(join(berth.path, "d.txt"), "d\n");
    git(berth.path, "add", "d.txt");
    git(
      berth.path,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "-m",
      "on nothing",
    );
    const e = (await teardownTask(
      fakeCore([term()]).client,
      { task: TASK, repo },
      OPTS,
    ).catch((x: unknown) => x)) as TeardownError;
    expect(e.kind).toBe("unsafe");
    expect(e.message).toContain("detached HEAD");
    expect(e.message).toContain("would be lost");
    expect(e.message).toContain("on nothing");
    expect(existsSync(berth.path)).toBe(true);
  });

  test("a finished terminal left by a core restart is removed, a berth alone is enough, and a repeat is a no-op", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "done", "ok");
    const core = fakeCore([
      term({
        cwd: berth.path,
        state: "finished",
        reason: "server_stop",
        exit_code: 1,
      }),
    ]);
    const r = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(r.closed).toEqual(["t1"]);
    expect(core.left()).toEqual([]);
    // a berth with no terminal at all
    const { berth: again } = getBerth(repo, TASK, { home: base });
    await reportFrom(again.path, "done", "ok");
    const r2 = await teardownTask(
      fakeCore().client,
      { task: TASK, repo },
      OPTS,
    );
    expect(r2.action).toBe("torn_down");
    expect(r2.closed).toEqual([]);
    expect(listBerths(repo)).toEqual([]);
  });

  test("a bad task name and an uncommissioned repository are reported as such", async () => {
    const repo = await sampleRepo();
    const e1 = (await teardownTask(
      fakeCore().client,
      { task: "a b", repo },
      OPTS,
    ).catch((x: unknown) => x)) as TeardownError;
    expect(e1.kind).toBe("usage");
    const bare = join(base, "bare");
    mkdirSync(bare);
    git(bare, "init", "-q");
    const e2 = (await teardownTask(
      fakeCore().client,
      { task: TASK, repo: bare },
      OPTS,
    ).catch((x: unknown) => x)) as TeardownError;
    expect(e2.kind).toBe("not_commissioned");
  });

  test("refusalsFor lists nothing for a berth that is clean, merged and reported", () => {
    const h = taskHistory([], TASK, "linux");
    expect(refusalsFor(null, h)).toEqual([
      "the Commander never reported done (it made no report since it was dispatched)",
    ]);
  });
});

describe("the task map rebuilt from labels, the ledger and the berths", () => {
  test("running, stopped-responding and left-over Tasks show, each with a next command, and a torn-down Task does not", async () => {
    const repo = await sampleRepo();
    // dispatched earlier: its terminal came back finished after a restart, berth still there
    const { berth } = getBerth(repo, TASK, { home: base });
    await reportFrom(berth.path, "working", "midway");
    const { appendEvent } = await import("../src/ledger.ts");
    await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: { task: TASK, ship: "P1.SS1.SH2", terminal: "t1" },
      },
      LEDGER,
    );
    await reportFrom(berth.path, "working", "midway");
    const core = fakeCore([
      term({ cwd: berth.path, state: "finished", reason: "server_stop" }),
      term({
        address: "t2",
        cwd: join(berth.path, "..", "cmd-X9"),
        state: "finished",
        labels: { "fleet.task": "X9" },
      }),
    ]);
    const rows = await rebuildTaskMap(core.client, repo, {
      home: base,
      ledger: LEDGER,
    });
    expect(rows.map((r) => [r.task, r.state])).toEqual([
      [TASK, "stopped responding"],
      ["X9", "left over"],
    ]);
    const lost = rows[0];
    expect(lost?.ship).toBe("P1.SS1.SH2");
    expect(lost?.terminals[0]).toMatchObject({
      address: "t1",
      state: "finished",
      reason: "server_stop",
    });
    expect(lost?.berth?.state).toBe("in-use");
    expect(lost?.report).toMatchObject({ state: "working", line: "midway" });
    for (const r of rows)
      expect(r.next).toContain(`fleetctl teardown ${r.task}`);

    const live = fakeCore([term({ cwd: berth.path })]);
    const rows2 = await rebuildTaskMap(live.client, repo, {
      home: base,
      ledger: LEDGER,
    });
    const running = rows2.find((r) => r.task === TASK);
    expect(running?.state).toBe("running");
    expect(running?.next).toContain("fleetctl");

    // torn down: gone from the map
    await teardownTask(core.client, { task: TASK, repo, force: true }, OPTS);
    await teardownTask(core.client, { task: "X9", repo, force: true }, OPTS);
    expect(
      await rebuildTaskMap(core.client, repo, { home: base, ledger: LEDGER }),
    ).toEqual([]);
  });
});

describe("recover lists only this repo's tasks (ticket 24)", () => {
  test("a same-numbered task in another repo or on another machine is not listed", async () => {
    const repo = await sampleRepo();
    const other = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    const { berth: theirs } = getBerth(other, TASK, { home: base });
    const { appendEvent } = await import("../src/ledger.ts");
    await appendEvent(
      repo,
      { kind: DISPATCH_EVENT, data: { task: TASK, terminal: "t1" } },
      LEDGER,
    );
    const core = fakeCore([
      term({ address: "t1", cwd: berth.path, state: "finished" }),
      // the same task number in another repo on this machine, still running
      term({ address: "t2", cwd: theirs.path }),
      // a task only the other repo has
      term({
        address: "t3",
        cwd: join(theirs.path, "..", "cmd-Y1"),
        labels: { "fleet.task": "Y1" },
      }),
      // the same task number on another machine, at the very same path
      term({ address: "mac/t1", cwd: berth.path }),
    ]);
    const rows = await rebuildTaskMap(core.client, repo, OPTS);
    expect(rows.map((r) => r.task)).toEqual([TASK]);
    expect(rows[0]?.terminals.map((t) => t.address)).toEqual(["t1"]);
    // only the other repo's live terminal made it look running
    expect(rows[0]?.state).toBe("stopped responding");
    // and the other repo sees its own two, not this one's
    const theirsRows = await rebuildTaskMap(core.client, other, OPTS);
    expect(
      theirsRows.map((r) => [r.task, r.terminals.map((t) => t.address)]),
    ).toEqual([
      [TASK, ["t2"]],
      ["Y1", ["t3"]],
    ]);
  });
});

describe("teardown closes only this repo's agent (ticket 30)", () => {
  test("a same-numbered task's agent in another repo, or on another machine, is left running and not mentioned", async () => {
    const repo = await sampleRepo();
    const other = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    const { berth: theirs } = getBerth(other, TASK, { home: base });
    await reportFrom(berth.path, "done", "ok");
    await reportFrom(theirs.path, "working", "still going");
    const core = fakeCore([
      term({ address: "t1", cwd: berth.path }),
      term({ address: "t2", cwd: theirs.path }),
      term({ address: "mac/t1", cwd: berth.path }),
    ]);
    const r = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(r.closed).toEqual(["t1"]);
    // Not mentioned: a terminal is named in `closed` and `warnings` only. The whole result also holds
    // the berth's path, and a random temp folder's name can hold the letters "t2".
    expect(r.warnings).toEqual([]);
    expect(core.left().map((t) => [t.address, t.state])).toEqual([
      ["t2", "live"],
      ["mac/t1", "live"],
    ]);
    // the other repo's berth is untouched too
    expect(listBerths(other)).toHaveLength(1);
  });

  test("with only another repo's agent for the number, teardown here is a no-op", async () => {
    const repo = await sampleRepo();
    const other = await sampleRepo();
    const { berth: theirs } = getBerth(other, TASK, { home: base });
    const core = fakeCore([term({ address: "t2", cwd: theirs.path })]);
    const r = await teardownTask(core.client, { task: TASK, repo }, OPTS);
    expect(r.action).toBe("nothing");
    expect(core.left()[0]?.state).toBe("live");
  });
});

describe("fleetctl teardown and recover (fake session)", () => {
  function session(core: ReturnType<typeof fakeCore>): HcSession {
    return {
      request: (method: string, params?: object) =>
        method === "hello"
          ? Promise.resolve({
              generation: 1,
              core: {},
              features: [],
              methods: [],
            })
          : (
              core.client.call as unknown as (
                m: string,
                p?: object,
              ) => Promise<unknown>
            )(method, params),
      close: () => {},
    } as unknown as HcSession;
  }
  async function run(
    verb: "teardown" | "recover",
    args: string[],
    core = fakeCore(),
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runTeardownCommand(verb, args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
      connect: async () => session(core),
    });
    return { code, out, err };
  }

  test("bad usage exits 1 with the usage line", async () => {
    for (const [verb, args] of [
      ["teardown", []],
      ["teardown", ["a", "b"]],
      ["teardown", ["x", "--nope"]],
      ["teardown", ["x", "--repo"]],
      ["recover", ["x"]],
      ["recover", ["--force"]],
    ] as const) {
      const r = await run(verb, [...args]);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain("Usage: fleetctl teardown");
    }
  });

  test("a refusal exits 1 naming the kind and what would be lost; a clean run prints one line", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    const refused = await run(
      "teardown",
      [TASK, "--repo", repo],
      fakeCore([term()]),
    );
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("fleetctl teardown: unsafe:");
    expect(refused.err.join("\n")).toContain("never reported done");
    const json = await run(
      "teardown",
      [TASK, "--repo", repo, "--json"],
      fakeCore([term()]),
    );
    expect(JSON.parse(json.err.join("\n")).error.kind).toBe("unsafe");

    await reportFrom(berth.path, "done", "ok");
    const done = await run(
      "teardown",
      [TASK, "--repo", repo],
      fakeCore([term()]),
    );
    expect(done.code).toBe(0);
    expect(done.out.join("\n")).toContain(`tore down ${TASK}`);
    expect(done.out.join("\n")).toContain("report kept in .fleet/reports/");
    const repeat = await run("teardown", [TASK, "--repo", repo]);
    expect(repeat.code).toBe(0);
    expect(repeat.out.join("\n")).toContain("nothing to tear down");
  });

  test("recover prints the map, as a table and as JSON", async () => {
    const repo = await sampleRepo();
    getBerth(repo, TASK, { home: base });
    const empty = await run("recover", ["--repo", join(base, "repo0")]);
    expect(empty.code).toBe(0);
    expect(empty.out).toEqual(["nothing to recover"]);
    const table = await run("recover", ["--repo", repo], fakeCore([term()]));
    expect(table.out[0]).toMatch(
      /^TASK\s+STATE\s+SESSION\s+TERMINAL\s+BERTH\s+LAST REPORT/,
    );
    expect(table.out.join("\n")).toContain(TASK);
    expect(table.out.join("\n")).toContain("left over");
    const json = await run(
      "recover",
      ["--repo", repo, "--json"],
      fakeCore([term()]),
    );
    expect(JSON.parse(json.out.join("\n"))[0]).toMatchObject({ task: TASK });
  });

  test("recover leaves out tasks with neither a terminal nor an isolated copy (ticket 31)", async () => {
    const repo = await sampleRepo();
    const { appendEvent } = await import("../src/ledger.ts");
    await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: { task: TASK, ship: "P1.SS1.SH2", terminal: "t1" },
      },
      LEDGER,
    );
    // Task has an open dispatch in the ledger, but no terminal and no berth.
    const core = fakeCore([]);
    const rows = await rebuildTaskMap(core.client, repo, OPTS);
    expect(rows).toEqual([]);

    // Also a task whose berth is returned (free) and has no terminal.
    getBerth(repo, "X1", { home: base });
    await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: { task: "X1", terminal: "t2" },
      },
      LEDGER,
    );
    const { returnBerth } = await import("../src/berth.ts");
    returnBerth(repo, "X1", { home: base });
    const rowsWithFree = await rebuildTaskMap(core.client, repo, OPTS);
    expect(rowsWithFree).toEqual([]);

    // In a repo where every agent has been cleaned up, recover says there is nothing to recover.
    const res = await run("recover", ["--repo", repo], core);
    expect(res.code).toBe(0);
    expect(res.out).toEqual(["nothing to recover"]);
  });

  test("recover lists tasks with a running, stopped or left-over agent as before (ticket 31)", async () => {
    const repo = await sampleRepo();
    const { berth } = getBerth(repo, TASK, { home: base });
    const { appendEvent } = await import("../src/ledger.ts");
    await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: { task: TASK, ship: "P1.SS1.SH2", terminal: "t1" },
      },
      LEDGER,
    );
    // 1. Running: live terminal
    const liveCore = fakeCore([term({ cwd: berth.path, state: "live" })]);
    const liveRows = await rebuildTaskMap(liveCore.client, repo, OPTS);
    expect(liveRows.map((r) => [r.task, r.state])).toEqual([[TASK, "running"]]);

    // 2. Stopped: open dispatch with finished terminal or berth
    const stoppedCore = fakeCore([
      term({ cwd: berth.path, state: "finished", reason: "server_stop" }),
    ]);
    const stoppedRows = await rebuildTaskMap(stoppedCore.client, repo, OPTS);
    expect(stoppedRows.map((r) => [r.task, r.state])).toEqual([
      [TASK, "stopped responding"],
    ]);

    // 3. Left-over: terminal or berth left over without open dispatch
    const leftoverCore = fakeCore([
      term({
        address: "t2",
        cwd: join(berth.path, "..", "cmd-X9"),
        labels: { "fleet.task": "X9" },
        state: "finished",
      }),
    ]);
    const leftoverRows = await rebuildTaskMap(leftoverCore.client, repo, OPTS);
    expect(
      leftoverRows.some((r) => r.task === "X9" && r.state === "left over"),
    ).toBe(true);
  });
});

describe.skipIf(findHc() === undefined)(
  "teardown in a private herdr-core with a fake harness",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const fake: ShipClass = {
      name: "claude-code",
      description: "fake harness",
      program: process.execPath,
      args: [FAKE],
      modelFlag: "--model",
      cheapModel: "x",
      trustPrompts: [],
    };
    beforeAll(() => {
      core = startPrivateCore(findHc() as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    function hcLs(): string {
      const r = spawnSync(findHc() as string, ["ls", "--all"], {
        env: core.env,
        encoding: "utf8",
        windowsHide: true,
        timeout: 60_000,
      });
      if (r.status !== 0) throw new Error(`hc ls: ${r.stderr}`);
      return r.stdout;
    }

    test("after teardown neither `git worktree list` nor `hc ls` shows the Task, and a second run is a no-op", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const d = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: fake },
        OPTS,
      );
      expect(hcLs()).toContain("cmd-p1.ss1.sh2.t1");
      expect(git(repo, "worktree", "list")).toContain("cmd-P1.SS1.SH2.T1");

      // refused while the Commander has not reported done
      const refused = (await teardownTask(
        client,
        { task: TASK, repo },
        OPTS,
      ).catch((x: unknown) => x)) as TeardownError;
      expect(refused.kind).toBe("unsafe");
      expect(hcLs()).toContain("cmd-p1.ss1.sh2.t1");

      await reportFrom(d.berth.path, "done", "finished the proof");
      const r = await teardownTask(client, { task: TASK, repo }, OPTS);
      expect(r.action).toBe("torn_down");
      expect(r.closed).toEqual([d.address]);

      expect(git(repo, "worktree", "list")).not.toContain("cmd-P1.SS1.SH2.T1");
      expect(hcLs()).not.toContain("cmd-p1.ss1.sh2.t1");
      expect(hcLs()).not.toContain(TASK.toLowerCase());
      expect(await listAgents(client, { all: true })).toEqual([]);
      expect(listBerths(repo)).toEqual([]);
      expect(branchExists(repo, BRANCH)).toBe(true);
      expect(kinds(repo)).toEqual([
        DISPATCH_EVENT,
        "task.proof_run",
        "ship.report",
        TEARDOWN_EVENT,
      ]);
      const kept = JSON.parse(
        readFileSync(join(repo, ".fleet", "reports", `${TASK}.json`), "utf8"),
      );
      expect(kept.final).toMatchObject({
        state: "done",
        line: "finished the proof",
      });

      const again = await teardownTask(client, { task: TASK, repo }, OPTS);
      expect(again.action).toBe("nothing");
      expect(kinds(repo)).toEqual([
        DISPATCH_EVENT,
        "task.proof_run",
        "ship.report",
        TEARDOWN_EVENT,
      ]);
    });

    test("a Task can be dispatched again after a teardown", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      for (let i = 0; i < 2; i++) {
        const d = await dispatchTask(
          client,
          { task: TASK, repo, kind: "build", shipClass: fake },
          OPTS,
        );
        await reportFrom(d.berth.path, "done", `round ${i}`);
        await teardownTask(client, { task: TASK, repo }, OPTS);
      }
      expect(kinds(repo).filter((k) => k === TEARDOWN_EVENT)).toHaveLength(2);
      expect(listBerths(repo)).toEqual([]);
    });

    test("after a core restart the map is rebuilt from labels and the ledger, and the lost Commander is torn down", async () => {
      // A core of its own: this test restarts it, so it must not be the shared one.
      const own = startPrivateCore(findHc() as string);
      let s: HcSession | undefined;
      try {
        const repo = await sampleRepo();
        s = await own.connect(60_000);
        const d = await dispatchTask(
          createHcClient(s),
          { task: TASK, repo, kind: "build", shipClass: fake },
          OPTS,
        );
        await reportFrom(d.berth.path, "working", "midway");
        // A headless agent is kept, so a restart brings it back (task P10.SS1.SH1.T171): turn that off so this
        // restart loses it, the case being tested.
        await createHcClient(s).call("terminal.keep", {
          terminal: d.address,
          keep: false,
        });
        s.close();
        own.restart();
        s = await own.connect(60_000);
        const client = createHcClient(s);

        // the Commander's program is gone; its terminal and labels are not
        const rows = await rebuildTaskMap(client, repo, {
          home: base,
          ledger: LEDGER,
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          task: TASK,
          ship: "P1.SS1.SH2",
          state: "stopped responding",
          report: { state: "working", line: "midway" },
        });
        expect(rows[0]?.terminals[0]).toMatchObject({
          address: d.address,
          state: "finished",
          reason: "server_stop",
        });
        expect(rows[0]?.berth).toMatchObject({ state: "in-use" });
        expect(rows[0]?.dispatch?.terminal).toBe(d.address);

        // never reported done: refused, then forced
        const refused = (await teardownTask(
          client,
          { task: TASK, repo },
          OPTS,
        ).catch((x: unknown) => x)) as TeardownError;
        expect(refused.kind).toBe("unsafe");
        const r = await teardownTask(
          client,
          { task: TASK, repo, force: true },
          OPTS,
        );
        expect(r.closed).toEqual([d.address]);
        expect(await listAgents(client, { all: true })).toEqual([]);
        expect(listBerths(repo)).toEqual([]);
        expect(
          await rebuildTaskMap(client, repo, { home: base, ledger: LEDGER }),
        ).toEqual([]);
        expect(
          (await teardownTask(client, { task: TASK, repo }, OPTS)).action,
        ).toBe("nothing");
      } finally {
        s?.close();
        own.stop();
      }
    }, 240_000);
  },
);
