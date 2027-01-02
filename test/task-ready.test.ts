// Task P32.SS1.SH2.T67: `fleetctl task ready` names everything an accept asks, riders included, and a refused accept
// and the First Mate's done wake carry the same lines.
//   bun test test/task-ready.test.ts
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { SHIP_CLASSES, type ShipClass } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { recordStartOverride } from "../src/plan-gate.ts";
import {
  acceptItem,
  addItem,
  findItem,
  moveItem,
  requirePlan,
  setLandsWith,
} from "../src/plan-store.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { REPORT_KIND, report } from "../src/report.ts";
import { settleReviews } from "../src/review-close.ts";
import type { ServicesFleet } from "../src/services-fleet.ts";
import { readyLines, readyText, withMissing } from "../src/task-ready.ts";
import {
  listPending,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { startWholeRun, type WholeRun } from "../src/whole-test-result.ts";
import { otherMachines } from "../src/window-check-fetch.ts";
import { resultsDir } from "../src/window-check-result.ts";
import { runTaskAccept, runTaskReady } from "../src/window-proof-cli.ts";
import { checkBranch } from "./window-check-run.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ready-")));
const home = join(base, "home");
process.env.FLEET_HOME = home;
process.env.FLEETCTL_NO_RETRO = "1";
afterAll(() => rmSync(base, { recursive: true, force: true }));
const real = { ...otherMachines };
// No test reaches the running fleet.
beforeEach(() => pcHolds(() => ({})));
afterEach(() => {
  Object.assign(otherMachines, real);
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const DESC =
  "Try it: (1) Run `cat check.txt && grep -qw ok check.txt`. (2) Look at it.";
let n = 0;

const other = async () => ({
  "fleet.role": "commander",
  "fleet.task": "T9",
});
const builder = async () => ({
  "fleet.role": "commander",
  "fleet.task": "T1",
});

async function proof(args: string[], cwd: string, who = builder) {
  await runProofCommand(args, {
    out: () => {},
    err: () => {},
    cwd,
    env: {},
    callerLabels: who,
  });
}

/** A stand-in for herdr-core, as test/dispatch.test.ts has it: the one terminal dispatch starts, idle at once. */
function fakeCore() {
  let live: Terminal | undefined;
  const call = async (method: string, params: Partial<Terminal>) => {
    if (method === "terminal.list")
      return {
        terminals: live === undefined ? [] : [live],
        hidden_finished: 0,
        machines: [],
      };
    if (method === "terminal.run")
      live = {
        address: "t9",
        argv: [],
        cols: 200,
        rows: 120,
        created_ms: 0,
        screen: "exact",
        state: "live",
        name: params.name,
        cwd: params.cwd as string,
        labels: params.labels as Record<string, string>,
        status: { state: "idle" } as Terminal["status"],
      };
    if (method === "terminal.run" || method === "terminal.get") return live;
    if (method === "terminal.read") return { text: "" };
    if (method === "terminal.send") return { started: true, turn: 0 };
    return {};
  };
  return { call: call as never };
}

/** A build Task dispatched with the rules and reported done, in a repository whose whole test is asked. */
async function reported(extra?: string, say = true) {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  writeFileSync(
    join(repo, "package.json"),
    '{"scripts":{"test":"bun scripts/test-all.ts"}}\n',
  );
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  for (const id of ["T1", "T2"])
    await addItem(repo, {
      level: "task",
      id,
      parent: "S1",
      title: id,
      desc: DESC,
    });
  await recordStartOverride(repo, "T1", "go", "", { mirrorDir: null });
  const sent = await dispatchTask(
    fakeCore(),
    {
      task: "T1",
      repo,
      kind: "build",
      shipClass: SHIP_CLASSES[0] as ShipClass,
    },
    {
      ledger: { mirrorDir: null },
      ruleCard: () => null,
      sleep: async () => {},
      now: () => 0,
    },
  );
  const berth = sent.berth.path;
  const files = ["check.txt", ...(extra === undefined ? [] : [extra])];
  for (const f of files) {
    mkdirSync(dirname(join(berth, f)), { recursive: true });
    writeFileSync(join(berth, f), "all ok\n");
  }
  git(berth, "add", ...files);
  git(berth, "commit", "-qm", "check");
  await proof(["run"], berth);
  if (say) await reportDone(berth);
  return { repo, berth };
}
type Sample = Awaited<ReturnType<typeof reported>>;

async function reportDone(berth: string) {
  await report(
    { state: "done", line: "finished", proof: ".fleet/proof/T1.json" },
    {
      cwd: berth,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: home,
    },
  );
}

/** The other machines of the fleet, as this one reaches them: a PC that holds these results. */
function pcHolds(
  given: (commit: string) => { runs?: WholeRun[]; whole?: WholeRun[] },
) {
  otherMachines.open = async (): Promise<ServicesFleet> => ({
    here: "mac",
    machines: [
      { name: "mac", here: true },
      { name: "pc", here: false },
    ],
    run: async () => ({ code: 1, out: "", err: "not used" }),
    fleetctl: async (_machine, args) => {
      const commit = args[2] as string;
      return {
        code: 0,
        out: JSON.stringify({
          commit,
          dir: "/pc",
          runs: [],
          whole: [],
          ...given(commit),
        }),
        err: "",
      };
    },
    close: () => {},
  });
}

const run = (name: string, result: object): WholeRun => {
  const text = `${JSON.stringify(result)}\n`;
  return {
    name,
    text,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
};

async function tryAll(s: Sample, task = "T1") {
  for (const step of ["1", "2"])
    await proof(
      ["tried", task, "--step", step, "--result", "pass", "--on", "mac", "ran"],
      s.repo,
      other,
    );
}

async function ready(s: Sample, task = "T1") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskReady([task], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: s.repo,
  });
  return { code, out, err: err.join("\n") };
}

const missing = (lines: string[]) =>
  lines.filter((l) => l.startsWith("missing"));

describe("fleetctl task ready", () => {
  test("with all but the whole test: five there, one missing with its command; none once it is run", async () => {
    const s = await reported();
    await tryAll(s);
    const r = await ready(s);
    expect(r.code).toBe(1);
    expect(r.out.filter((l) => l.startsWith("there"))).toHaveLength(5);
    expect(missing(r.out)).toHaveLength(1);
    expect(missing(r.out)[0]).toContain("3. a clean whole test");
    expect(missing(r.out)[0]).toContain("bun run test");

    await startWholeRun(s.berth)?.({ failures: [], unnamed: [] });
    const after = await ready(s);
    expect(after.code).toBe(0);
    expect(missing(after.out)).toEqual([]);
  });

  test("a commit after the done report: the report is missing, and the tries", async () => {
    const s = await reported();
    await tryAll(s);
    writeFileSync(join(s.berth, "more.txt"), "x\n");
    git(s.berth, "add", "more.txt");
    git(s.berth, "commit", "-qm", "more");
    const lines = missing((await ready(s)).out).join("\n");
    expect(lines).toContain("1. done report on");
    expect(lines).toContain("the proof is of commit");
    expect(lines).toContain("5. every new test");
    expect(lines).toContain("6. try-it steps 1, 2 of T1");
  });

  test("names the rider and the step nobody tried", async () => {
    const s = await reported();
    await setLandsWith(s.repo, "T2", "T1");
    await tryAll(s);
    await proof(
      ["tried", "T2", "--step", "1", "--result", "pass", "--on", "mac", "ran"],
      s.repo,
      other,
    );
    const { out } = await ready(s);
    const at = out.findIndex((l) => l.startsWith("T2 (lands with T1)"));
    expect(at).toBe(7);
    const rider = out.slice(at + 1);
    expect(rider).toHaveLength(6);
    expect(rider[0]).toStartWith("there");
    expect(rider[5]).toStartWith("missing  6. try-it step 2 of T2");
    expect(rider[5]).toContain("fleetctl proof tried T2 --step 2");
  });

  test("a retro not yet made is missing, with the command", async () => {
    const s = await reported();
    delete process.env.FLEETCTL_NO_RETRO;
    const t = await reported().finally(() => {
      process.env.FLEETCTL_NO_RETRO = "1";
    });
    expect((await ready(s)).out[4]).toStartWith("there    4.");
    const line = (await ready(t)).out[4];
    expect(line).toStartWith("missing  4.");
    expect(line).toContain("fleetctl retro run T1");
  });

  test("the command itself, as it is typed, and a Task that is not in the plan", async () => {
    const s = await reported();
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const r = spawnSync("bun", [cli, "task", "ready", "T1"], {
      cwd: s.repo,
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("missing  3.");
    expect((await ready(s, "T7")).err).toContain("T7");
    // From the builder's isolated copy it reads the same plan.
    expect((await ready({ ...s, repo: s.berth })).out).toEqual(
      (await ready(s)).out,
    );
  });

  test("runs nothing and changes nothing, in the plan, the ledger or git", async () => {
    // A page is changed and origin has moved, so the accept's window gate would fetch.
    const s = await reported("mods/fleet-view/tasksview.js");
    const origin = join(base, `origin${n}`);
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(s.repo, "remote", "add", "origin", origin);
    git(s.repo, "push", "-q", "origin", "main");
    git(s.repo, "fetch", "-q", "origin");
    const ahead = join(base, `ahead${n}`);
    git(base, "clone", "-q", origin, ahead);
    writeFileSync(join(ahead, "z.txt"), "z\n");
    git(ahead, "add", "z.txt");
    git(ahead, "commit", "-qm", "z");
    git(ahead, "push", "-q", "origin", "main");

    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = join(dir, e.name);
        if (e.isDirectory()) return e.name === ".git" ? [] : files(p);
        return e.isFile() ? [`${p} ${readFileSync(p, "base64")}`] : [];
      });
    const state = () => [
      ...files(s.repo).sort(),
      ...files(home).sort(),
      git(s.repo, "for-each-ref"),
      git(s.berth, "status", "--porcelain"),
    ];
    const before = state();
    const r = await ready(s);
    expect(r.code).toBe(1);
    expect(r.out[2]).toStartWith("missing  2. window check");
    expect(r.out[2]).toContain("window check");
    expect(state()).toEqual(before);
  });
});

describe("what else carries the lines", () => {
  test("an accept refused for two reasons prints both", async () => {
    const s = await reported();
    const err: string[] = [];
    const code = await runTaskAccept(["T1", "seen", "working"], {
      out: () => {},
      err: (l) => err.push(l),
      cwd: s.repo,
      env: { CLAUDECODE: "1" },
      land: false,
      callerRole: async () => undefined,
    });
    expect(code).toBe(1);
    const said = missing(err.map((l) => l.replace("fleetctl task: ", "")));
    expect(said.map((l) => l.slice(9, 11))).toEqual(["3.", "6."]);
  });

  test("the First Mate's done wake names what is missing, and nothing when all is there", async () => {
    const s = await reported();
    const record = readLedger(ledgerPath(s.repo)).records.find(
      (r) => r.kind === REPORT_KIND,
    );
    if (record === undefined) throw new Error("no report");
    const wake = () =>
      withMissing(wakeFromRecord("dock", record), record, () => s.repo)?.line;
    expect(wake()).toContain("finished || before accept: T1: missing  3.");
    expect(wake()).toContain("T1: missing  6.");
    await tryAll(s);
    await startWholeRun(s.berth)?.({ failures: [], unnamed: [] });
    // No retro was marked for this report here (FLEETCTL_NO_RETRO), which the wake reads as not yet made.
    expect(wake()).toContain("missing  4.");
    expect(wake()).not.toContain("missing  3.");
    expect(readyText(readyLines(s.repo, "T1")).join("\n")).not.toContain(
      "missing",
    );
  });
});

describe("task ready and the accept judge alike", () => {
  test("another machine's window check and whole test count, and nothing of them is kept", async () => {
    const s = await reported("mods/fleet-view/bugsview.js");
    await tryAll(s);
    // The check is made, then lives on the PC alone.
    await checkBranch(s.repo, { pages: ["bugs"], machine: "pc" });
    const head = git(s.repo, "rev-parse", "fleet/cmd/T1").trim();
    const dir = resultsDir(s.repo, head);
    const name = readdirSync(dir).find((f) => f.endsWith(".json")) as string;
    const text = readFileSync(join(dir, name), "utf8");
    const checked: WholeRun = {
      name,
      text,
      sha256: createHash("sha256").update(text).digest("hex"),
    };
    rmSync(dir, { recursive: true });
    const here = missing((await ready(s)).out).map((l) => l.slice(9, 11));
    expect(here).toEqual(["2.", "3."]);

    pcHolds((commit) => ({
      runs: [checked],
      whole: [
        run("1.json", {
          at: new Date().toISOString(),
          commit,
          machine: "pc",
          failures: [],
          unnamed: [],
          main: [],
        }),
      ],
    }));
    const ledger = readFileSync(ledgerPath(s.repo), "utf8");
    const r = await ready(s);
    expect(missing(r.out)).toEqual([]);
    expect(r.code).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(s.repo, ".fleet", "whole-test-results", head))).toBe(
      false,
    );
    expect(readFileSync(ledgerPath(s.repo), "utf8")).toBe(ledger);
  });

  test("a proof changed after the done report: the report is missing, in the accept's words", async () => {
    const s = await reported();
    const file = join(s.berth, ".fleet", "proof", "T1.json");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
    const line = (await ready(s)).out[1];
    expect(line).toStartWith("missing  1. done report");
    expect(line).toContain(
      "the proof is not the one it was reported done with",
    );
    expect(line).not.toContain("null");
  });

  test("line 5 is the new-test record's: gone, it is missing though the report stands", async () => {
    const s = await reported();
    git(s.repo, "worktree", "remove", "--force", s.berth);
    rmSync(join(s.repo, ".fleet", "proof", "T1.json"));
    const { out } = await ready(s);
    expect(out[1]).toStartWith("there    1.");
    expect(out[5]).toStartWith("missing  5.");
    expect(out[5]).toContain("the record of the new tests is not here");
  });
});

describe("a rider never reported done", () => {
  test("does not close by itself while a try-it step of it has no pass", async () => {
    const s = await reported();
    await setLandsWith(s.repo, "T2", "T1");
    git(
      s.repo,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge fleet/cmd/T1 into main",
      "fleet/cmd/T1",
    );
    await acceptItem(s.repo, "T1", "ok", {});
    await moveItem(s.repo, "T1", "done", {});
    const status = () => findItem(requirePlan(s.repo), "T2").status;
    // Who is told why: the machine that writes automatic approvals, which the tests otherwise switch off.
    const off = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    onTestFinished(() => {
      process.env.FLEETCTL_NO_AUTO_APPROVE = off;
    });

    const held = await settleReviews(s.repo);
    expect(held.closed).not.toContain("T2");
    expect(status()).not.toBe("done");
    expect(held.looks.map((l) => l.why).join()).toContain("try-it steps 1, 2");

    // Landed, and the branch deleted: the tries are still of the commit that was reported done.
    git(s.repo, "worktree", "remove", "--force", s.berth);
    git(s.repo, "branch", "-q", "-D", "fleet/cmd/T1");
    await tryAll(s, "T2");
    expect((await settleReviews(s.repo)).closed).toContain("T2");
    expect(status()).toBe("done");
  });
});

describe("a running watcher", () => {
  test("its done wake carries what the accept still lacks", async () => {
    const s = await reported(undefined, false);
    const stop = new AbortController();
    const until = Date.now() + 60_000;
    let passes = 0;
    let said: Promise<void> | undefined;
    const wake = () =>
      listPending(wakeQueuePaths(home)).find(
        (w) => w.spacedock === basename(s.repo) && w.state === "done",
      );
    await runWatcher({
      fleetHome: home,
      connect: null,
      pollMs: 50,
      verifyMs: null,
      landMs: null,
      monitorMs: null,
      clonesMs: null,
      rosterMs: null,
      presenceMs: null,
      berthPushMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      kernelMs: null,
      brandMs: null,
      budgetCheckMs: null,
      supervisorMs: null,
      nudgePollMs: null,
      chatPollMs: null,
      unblockMs: null,
      homePullMs: null,
      answerMs: null,
      signal: stop.signal,
      onPass: () => {
        passes++;
        if (passes === 5) said = reportDone(s.berth);
        if (wake() !== undefined || Date.now() > until) stop.abort();
      },
    });
    await said;
    expect(wake()?.line).toContain("before accept: T1: missing  3.");
    expect(wake()?.line).toContain("T1: missing  6.");
  });
});
