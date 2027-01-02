// Task P30.SS1.SH1.T40: a build Task of a new project does not start without a spec the owner approved and a real
// breakdown. The rules are tested on a throwaway repository with a stored plan and a real commit.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeStandinFleet } from "../scripts/director-standin.ts";
import { findShipClass } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { DispatchError, dispatchTask } from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { runDoctorCommand } from "../src/doctor.ts";
import { answerHold, holdTask } from "../src/hold.ts";
import { readLedger } from "../src/ledger.ts";
import { emptyPlan, runPlanCommand } from "../src/plan-command.ts";
import {
  GATE_OVERRIDE_EVENT,
  planGateOf,
  planState,
  setNeedsPlan,
  startRefusal,
} from "../src/plan-gate.ts";
import {
  acceptItem,
  addItem,
  findItem,
  type Plan,
  type PlanItem,
  planPath,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-plan-gate-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const O = { home: base };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repository with a committed spec and one Task made without a parent. */
async function newProject(): Promise<{
  dir: string;
  task: string;
  commit: string;
}> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(join(dir, "docs"), { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "docs", "spec.md"), "# Spec\n");
  writeFileSync(join(dir, "README.md"), "x\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  return {
    dir,
    task: await addTask(dir, "Build the camera"),
    commit: git(dir, "rev-parse", "--short", "HEAD"),
  };
}

async function addTask(dir: string, title: string): Promise<string> {
  const item = await addItem(
    dir,
    { level: "task", title },
    { ...O, defaultSprint: true, newPlan: emptyPlan("throwaway") },
  );
  return item.id;
}

async function nameLevels(dir: string): Promise<void> {
  for (const [level, title] of [
    ["epic", "Camera"],
    ["feature", "Capture"],
    ["sprint", "First picture"],
  ] as const) {
    const i = requirePlan(dir, O).items.find((x) => x.level === level);
    await setItem(dir, (i as PlanItem).id, { title }, O);
  }
}

async function addWorkItem(dir: string, task: string): Promise<void> {
  await addItem(dir, { level: "item", parent: task, title: "Open it" }, O);
}

type Answer = { option?: string; by?: "fleet-admiral" | "first-mate" };

async function approve(
  dir: string,
  task: string,
  prompt: string,
  over: Answer = {},
): Promise<void> {
  const h = await holdTask(
    dir,
    {
      origin: task,
      prompt,
      options: ["Approve the spec", "Change it first"],
      reasons: "The spec is written.",
    },
    O,
  );
  const option = over.option ?? "Approve the spec";
  await answerHold(
    dir,
    { id: h.id, option, words: option, by: over.by ?? "fleet-admiral" },
    O,
  );
}

const refusal = (
  dir: string,
  task: string,
  how: { kind?: "build" | "scout"; readOnly?: boolean } = {},
) => {
  const plan = requirePlan(dir, O);
  return startRefusal(dir, plan, findItem(plan, task), {
    kind: how.kind ?? "build",
    ...(how.readOnly === undefined ? {} : { readOnly: how.readOnly }),
    ...O,
  });
};
const state = (dir: string) => planState(dir, requirePlan(dir, O));

/** An item edited in the plan file, past the commands' own checks, as an older plan may hold it. */
function edit(dir: string, id: string, change: (i: PlanItem) => PlanItem) {
  const f = planPath(dir, O);
  const p = JSON.parse(readFileSync(f, "utf8")) as Plan;
  p.items = p.items.map((i) => (i.id === id ? change(i) : i));
  writeFileSync(f, JSON.stringify(p));
}

test("a new project's build Task is refused in one line with every reason and its command", async () => {
  const { dir, task } = await newProject();
  const said = refusal(dir, task) as string;
  expect(said).not.toContain("\n");
  expect(said).toContain("no spec the owner approved");
  expect(said).toContain(`fleetctl hold ${task} --prompt`);
  expect(said).toContain(
    "P1, P1.SS1 and P1.SS1.SH1 have no names of their own",
  );
  expect(said).toContain('fleetctl plan set P1 --title "<name>"');
  expect(said).toContain("no work item");
  expect(said).toContain(`fleetctl plan add --level item --parent ${task}`);
});

test("a scout Task and a read-only template always start", async () => {
  const { dir, task } = await newProject();
  expect(refusal(dir, task, { kind: "scout" })).toBeUndefined();
  expect(refusal(dir, task, { readOnly: true })).toBeUndefined();
  await setItem(dir, task, { agent: "researcher" }, O);
  expect(refusal(dir, task)).toBeUndefined();
});

test("named levels, a work item and an approved spec start it", async () => {
  const { dir, task, commit } = await newProject();
  await nameLevels(dir);
  expect(refusal(dir, task)).not.toContain("names of their own");
  await addWorkItem(dir, task);
  const half = refusal(dir, task) as string;
  expect(half).not.toContain("work item");
  expect(half).toContain("no spec the owner approved");
  await approve(
    dir,
    task,
    `Approve the spec docs/spec.md at commit ${commit}?`,
  );
  expect(refusal(dir, task)).toBeUndefined();
  expect(state(dir).lacks).toEqual([]);
});

test("a spec path in a leading dot folder (.scratch/x/spec.md) is recognised as approved", async () => {
  const { dir, task } = await newProject();
  mkdirSync(join(dir, ".scratch", "x"), { recursive: true });
  writeFileSync(join(dir, ".scratch", "x", "spec.md"), "# Dot folder spec\n");
  git(dir, "add", ".scratch/x/spec.md");
  git(dir, "commit", "-q", "-m", "add dot folder spec");
  const commit = git(dir, "rev-parse", "--short", "HEAD");
  await approve(
    dir,
    task,
    `Approve the spec .scratch/x/spec.md at commit ${commit}?`,
  );
  expect(state(dir).spec).toMatchObject({
    file: ".scratch/x/spec.md",
    commit,
  });
});

test("a Task that says why it needs no work item passes that part", async () => {
  const { dir, task, commit } = await newProject();
  await nameLevels(dir);
  await approve(
    dir,
    task,
    `Approve the spec docs/spec.md at commit ${commit}?`,
  );
  expect(refusal(dir, task)).toContain("no work item");
  const err: string[] = [];
  const code = await runPlanCommand(
    "task",
    ["set", task, "--no-items", "one small file", "--root", dir],
    { out: () => {}, err: (l) => err.push(l), ...O },
  );
  expect(err).toEqual([]);
  expect(code).toBe(0);
  expect(refusal(dir, task)).toBeUndefined();
});

test("only the owner's yes to a spec file at a real commit approves", async () => {
  const cases: [string, (c: string) => string, Answer][] = [
    [
      "first mate",
      (c) => `Approve the spec docs/spec.md at ${c}?`,
      { by: "first-mate" },
    ],
    [
      "refused",
      (c) => `Approve the spec docs/spec.md at ${c}?`,
      { option: "Change it first" },
    ],
    ["no commit", () => "Approve the spec docs/spec.md?", {}],
    ["no file", (c) => `Approve the spec at ${c}?`, {}],
    ["unknown commit", () => "Approve the spec docs/spec.md at deadbee?", {}],
    [
      "file not in it",
      (c) => `Approve the spec docs/other-spec.md at ${c}?`,
      {},
    ],
    ["not a spec", (c) => `Publish README.md at ${c}?`, {}],
  ];
  const { dir, task, commit } = await newProject();
  for (const [name, prompt, over] of cases) {
    await approve(dir, task, prompt(commit), over);
    expect([name, state(dir).spec]).toEqual([name, undefined]);
  }
  await approve(dir, task, `Approve the spec docs/spec.md at ${commit}?`);
  expect(state(dir).spec?.file).toBe("docs/spec.md");
});

test("accepted build work lets a project go on; accepted research and overridden work do not", async () => {
  const { dir, task } = await newProject();
  const second = await addTask(dir, "Next");
  await acceptItem(dir, task, "works", O);
  expect(refusal(dir, second)).toBeUndefined();
  // Accepted, but it was a scout: knowledge is not a build.
  edit(dir, task, (i) => ({ ...i, detail: { dispatch_kind: "scout" } }));
  expect(refusal(dir, second)).toContain("no spec");
  // Accepted, but it started on the owner's word alone.
  edit(dir, task, (i) => ({ ...i, detail: { start_override: "go" } }));
  expect(refusal(dir, second)).toContain("no spec");
  // Its own landing (the catch-up worker) is never held.
  expect(refusal(dir, task)).toBeUndefined();
  // Done before acceptances were recorded: a running project from then goes on.
  edit(dir, task, (i) => {
    const { accepted: _a, detail: _d, ...rest } = i;
    return { ...rest, status: "done" };
  });
  expect(refusal(dir, second)).toBeUndefined();
});

test("a project marked as needing its plan is held though it has accepted work", async () => {
  const { dir, task } = await newProject();
  const second = await addTask(dir, "Next");
  await acceptItem(dir, task, "works", O);
  await setNeedsPlan(dir, "it had no plan", O);
  expect(refusal(dir, second)).toContain("no spec the owner approved");
  expect(state(dir).marked).toBe("it had no plan");
  await setNeedsPlan(dir, null, O);
  expect(refusal(dir, second)).toBeUndefined();
});

test("a mark needs a plan", async () => {
  const dir = join(base, "empty");
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir);
  await expect(setNeedsPlan(dir, "why", O)).rejects.toThrow("no plan");
});

test("dispatch refuses before anything is made", async () => {
  const { dir, task } = await newProject();
  const calls: string[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (m: string) => {
      calls.push(m);
      return { terminals: [] };
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    }) as any,
  };
  const e = await dispatchTask(
    client,
    { task, repo: dir, kind: "build", shipClass: findShipClass("claude-code") },
    O,
  ).catch((x) => x);
  expect(e).toBeInstanceOf(DispatchError);
  expect(e.kind).toBe("needs_plan");
  expect(calls).toEqual([]);
});

test("--owner-override is the owner's alone, for one Task, recorded with his words", async () => {
  const { dir, task } = await newProject();
  const run = async (env: Record<string, string>) => {
    const err: string[] = [];
    await runDispatchCommand(
      [task, "--root", dir, "--owner-override", "Just build it."],
      {
        ...O,
        out: () => {},
        err: (l) => err.push(l),
        env,
        cwd: dir,
        callerRole: async () => undefined,
        homePull: async () => ({ state: "home", line: "" }) as never,
        installPlugin: false,
        connect: async () => {
          throw new Error("no core here");
        },
      },
    );
    return err.join("\n");
  };
  expect(await run({ CLAUDECODE: "1" })).toContain("only the owner");
  expect(refusal(dir, task)).toContain("no spec");
  // The owner's own terminal gets past the check; with no core nothing starts, so nothing is recorded.
  expect(await run({})).toContain("no core here");
  expect(refusal(dir, task)).toContain("no spec");
  const e = await dispatchTask(
    {
      call: async () => {
        throw new Error("the core went away");
      },
    },
    {
      task,
      repo: dir,
      kind: "build",
      shipClass: findShipClass("claude-code"),
      ownerOverride: "Just build it.",
    },
    {
      ...O,
      sitrep: async () => ({ skipped: "a test", quiet: true }) as never,
    },
  ).catch((x) => x);
  expect(e.message).toContain("the core went away");
  const item = findItem(requirePlan(dir, O), task);
  expect(item.notes?.at(-1)?.text).toContain('"Just build it."');
  expect(refusal(dir, task)).toBeUndefined();
  const rec = readLedger(
    join(dir, ".fleet", "ledger", "events.jsonl"),
  ).records.find((r) => r.kind === GATE_OVERRIDE_EVENT);
  expect(rec?.data).toMatchObject({ task, words: "Just build it." });
  const other = await addTask(dir, "Next");
  expect(refusal(dir, other)).toContain("no spec");
});

test("the Director starts nothing of a new project, and says why once", async () => {
  const fleet = await makeStandinFleet({ tasks: 2, newProject: true });
  try {
    const r = await fleet.pass();
    expect(r.started).toEqual([]);
    expect(fleet.starts).toEqual([]);
    expect(r.skips.map((s) => s.task.id).sort()).toEqual(["T1", "T2"]);
    expect(r.skips[0]?.why).toContain("no spec the owner approved");
    await fleet.pass();
    const notes = readLedger(
      join(fleet.repo, ".fleet", "ledger", "events.jsonl"),
    ).records.filter((x) => x.kind === "supervisor.skipped");
    expect(notes).toHaveLength(2);
  } finally {
    fleet.cleanup();
  }
});

test("the project's page is given the line, and nothing once the project has its plan", async () => {
  const { dir, task, commit } = await newProject();
  const gate = () => planGateOf(dir, requirePlan(dir, O)).planGate;
  expect(gate()?.held).toBe(true);
  expect(gate()?.line).toContain("no spec the owner approved");
  await acceptItem(dir, task, "works", O);
  expect(gate()?.held).toBe(false);
  expect(gate()?.line).toContain("it goes on");
  await nameLevels(dir);
  await addWorkItem(dir, task);
  await approve(dir, task, `Approve the spec docs/spec.md at ${commit}?`);
  expect(gate()).toBeUndefined();
});

test("doctor says what the project lacks and does not fail it for that", async () => {
  const { dir, task, commit } = await newProject();
  const doctor = async () => {
    const out: string[] = [];
    const code = await runDoctorCommand([dir], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      ...O,
      signing: { programs: [], read: () => undefined },
    });
    return { code, text: out.join("\n") };
  };
  const before = await doctor();
  expect(before.text).toContain("plan: no spec the owner approved");
  expect(before.text).toContain("no real breakdown");
  expect(before.text).toContain("build Tasks do not start");
  await nameLevels(dir);
  await addWorkItem(dir, task);
  await approve(dir, task, `Approve the spec docs/spec.md at ${commit}?`);
  const after = await doctor();
  expect(after.text).toContain("plan: approved spec docs/spec.md");
  expect(after.code).toBe(before.code);
});
