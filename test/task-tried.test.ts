// Task P32.SS1.SH2.T53: a build Task is accepted only when every try-it step has a pass on the head commit by an agent
// other than its builder (`fleetctl proof tried`).
//   bun test test/task-tried.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_CLASSES, type ShipClass } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { recordStartOverride } from "../src/plan-gate.ts";
import { addItem, setLandsWith } from "../src/plan-store.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { report } from "../src/report.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-tried-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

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

const agent = (role: string, task?: string) => async () => ({
  "fleet.role": role,
  ...(task === undefined ? {} : { "fleet.task": task }),
});
const builder = agent("commander", "T1");
const other = agent("commander", "T9");
const mate = agent("first-mate");
type Who = () => Promise<Record<string, string> | undefined>;

async function proof(args: string[], cwd: string, who: Who = builder) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
    callerLabels: who,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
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

/** A build Task dispatched with the rules and reported done; T2 beside it for the rider. */
async function reported() {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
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
  // The test project has no approved plan: T1 starts on the words an owner would give.
  await recordStartOverride(repo, "T1", "go", "", { mirrorDir: null });
  // The real dispatch writes the record the rules go by.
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
  writeFileSync(join(berth, "check.txt"), "all ok\n");
  git(berth, "add", "check.txt");
  git(berth, "commit", "-qm", "check");
  const s = { repo, berth };
  await done(s);
  return s;
}
type Sample = { repo: string; berth: string };

async function done(s: Sample) {
  await proof(["run"], s.berth);
  await report(
    { state: "done", line: "finished", proof: ".fleet/proof/T1.json" },
    {
      cwd: s.berth,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
    },
  );
}

const tried = (
  s: Sample,
  step: number,
  result: string,
  who: Who,
  seen = "ran it on real data",
) =>
  proof(
    [
      "tried",
      "T1",
      "--step",
      String(step),
      "--result",
      result,
      "--on",
      "mac",
      seen,
    ],
    s.repo,
    who,
  );

async function accept(s: Sample, flags: string[] = [], task = "T1") {
  const err: string[] = [];
  const code = await runTaskAccept([task, "seen", "working", ...flags], {
    out: () => {},
    err: (l) => err.push(l),
    cwd: s.repo,
    env: flags.includes("--owner-override") ? {} : { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, err: err.join("\n") };
}

describe("an accept under the rules", () => {
  test("the real dispatch writes that the Task is held to them", async () => {
    const s = await reported();
    const sent = readLedger(ledgerPath(s.repo)).records.filter(
      (r) => r.kind === "ship.dispatch",
    );
    expect(sent.map((r) => r.data?.proof_rules)).toEqual([1]);
  });

  test("is refused with no try, refused with the builder's own, and passes with another agent's", async () => {
    const s = await reported();
    const none = await accept(s);
    expect(none.code).toBe(1);
    expect(none.err).toContain("step 1 of");
    expect(none.err).toContain("step 2 of");
    expect(none.err).toContain("fleetctl proof tried T1");

    for (const step of [1, 2])
      expect((await tried(s, step, "pass", builder)).code).toBe(0);
    const own = await accept(s);
    expect(own.code).toBe(1);
    expect(own.err).toContain("step 1 of");

    for (const step of [1, 2])
      expect((await tried(s, step, "pass", other)).code).toBe(0);
    const ok = await accept(s);
    expect(ok.err).toBe("");
    expect(ok.code).toBe(0);
  });

  test("names only the step that lacks a pass; a later fail takes a pass away; the First Mate counts", async () => {
    const s = await reported();
    await tried(s, 1, "pass", mate);
    const one = await accept(s);
    expect(one.code).toBe(1);
    expect(one.err).not.toContain("step 1 of");
    expect(one.err).toContain("step 2 of");
    await tried(s, 2, "pass", mate);
    await tried(s, 1, "fail", other);
    const failed = await accept(s);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("step 1 of");
    await tried(s, 1, "pass", other);
    expect((await accept(s)).code).toBe(0);
  });

  test("a pass on an older commit does not count", async () => {
    const s = await reported();
    for (const step of [1, 2]) await tried(s, step, "pass", other);
    writeFileSync(join(s.berth, "more.txt"), "x\n");
    git(s.berth, "add", "more.txt");
    git(s.berth, "commit", "-qm", "more");
    await done(s);
    const r = await accept(s);
    expect(r.code).toBe(1);
    expect(r.err).toContain("step 1 of");
  });

  test("no flag passes it over, the owner's own override does", async () => {
    const s = await reported();
    expect((await accept(s, ["--proof-override", "x"])).code).toBe(1);
    expect((await accept(s, ["--owner-override", "go"])).code).toBe(0);
  });

  test("a step that cannot be tried is recorded with its reason by the other agent, and the accept shows it", async () => {
    const s = await reported();
    await tried(s, 1, "pass", other);
    await tried(s, 2, "cannot", builder, "no real data here");
    expect((await accept(s)).code).toBe(1);
    await tried(s, 2, "cannot", other, "there is no second machine");
    const r = await accept(s);
    expect(r.code).toBe(0);
    expect(r.err).toContain("there is no second machine");
  });

  test("a Task that rides in another's merge needs its own", async () => {
    const s = await reported();
    await setLandsWith(s.repo, "T2", "T1");
    for (const step of [1, 2]) await tried(s, step, "pass", other);
    const r = await accept(s, [], "T2");
    expect(r.code).toBe(1);
    expect(r.err).toContain("step 1 of the try-it steps of T2");
  });
});

describe("fleetctl proof tried", () => {
  test("refuses a step the Task has not, a caller it cannot name and a name given on the command line", async () => {
    const s = await reported();
    expect((await tried(s, 7, "pass", other)).err).toContain("step 7");
    const nobody = await tried(s, 1, "pass", async () => undefined);
    expect(nobody.code).toBe(1);
    expect(nobody.err).toContain("does not name one");
    const r = await proof(
      [
        "tried",
        "T1",
        "--step",
        "1",
        "--result",
        "pass",
        "--on",
        "mac",
        "--by",
        "x",
        "seen",
      ],
      s.repo,
      other,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage");
  });
});
