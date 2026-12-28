// Task P29.SS4.SH1.T1: a template steps down to a cheaper route after proven passes. The ledger events written here
// are the ones dispatch, the accept, the reject and a report write; no program or model runs.
import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runTemplateCommand,
  validateTemplateTable,
} from "../src/agent-templates.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath } from "../src/ledger.ts";
import {
  acceptItem,
  findItem,
  importPlan,
  planPath,
  rejectItem,
  requirePlan,
} from "../src/plan-store.ts";
import {
  ladderState,
  markRun,
  routeInForce,
  verdictMark,
} from "../src/route-ladder.ts";
import { parseToml } from "../src/toml.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-ladder-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const HAIKU = "claude-code:haiku";
const LOCAL = "opencode:omniroute/qwen3-coder";
const LADDER = [HAIKU, LOCAL];

const template = (routes: string) => `slug = "runner"
rank = "lieutenant"
role = "Runs tests."
class = "claude-code"
model = "haiku"
effort = "low"
skills = []
${routes}
[tools]
allow = ["Read"]
mcp = []

[done]
steps = "Report."
`;

const TASKS = Array.from({ length: 16 }, (_, i) => `P1.SS1.SH1.T${i + 1}`);
const PLAN = JSON.stringify({
  title: "ladder test",
  project: "T",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    { id: "P1", level: "epic", title: "E", parent: null },
    { id: "P1.SS1", level: "feature", title: "F", parent: "P1" },
    { id: "P1.SS1.SH1", level: "sprint", title: "S", parent: "P1.SS1" },
    ...TASKS.map((id, i) => ({
      id,
      level: "task",
      title: `Task ${i + 1}`,
      parent: "P1.SS1.SH1",
      ref: i + 1,
      after: [],
      priority: "normal",
    })),
  ].map((i) => ({ status: "todo", desc: "", ...i })),
});

let n = 0;
/** A made-up machine's copy of the project, with its own ledger and its own copy of the one plan. */
async function project(
  routes = `routes = ["${HAIKU}", "${LOCAL}"]`,
): Promise<string> {
  const dir = join(base, `p${n++}`);
  mkdirSync(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  commission(dir);
  await importPlan(dir, PLAN);
  mkdirSync(join(dir, ".fleet", "agents"), { recursive: true });
  writeFileSync(join(dir, ".fleet", "agents", "runner.toml"), template(routes));
  return dir;
}

/** The plan travels; the ledgers stay where they are. */
const carry = (from: string, to: string) =>
  copyFileSync(planPath(from), planPath(to));

let next = 0;
const task = () => TASKS[next++ % TASKS.length] as string;
type Verdict = "pass" | "fail" | "report-failed" | "override";

/** A Task dispatched on `b` and judged on `a`, as dispatch, the proof, the accept and the reject do it. */
async function judged(
  b: string,
  verdict: Verdict,
  o: { a?: string; task?: string; counts?: boolean } = {},
): Promise<string> {
  const a = o.a ?? b;
  const id = o.task ?? task();
  if (a !== b) carry(a, b);
  await markRun(b, id, {
    template: "runner",
    route: HAIKU,
    counts: o.counts ?? true,
  });
  if (verdict === "report-failed") {
    await appendEvent(b, {
      kind: "ship.report",
      actor: `cmd-${id}`,
      data: { state: "failed", line: "x" },
    });
    return id;
  }
  if (a !== b) carry(b, a);
  if (verdict === "fail") await rejectItem(a, id);
  else {
    await appendEvent(a, {
      kind: "task.proof_checked",
      data: { task: id, held: verdict === "pass" },
    });
    if (verdict === "override")
      await appendEvent(a, {
        kind: "task.proof_passed_over",
        data: { task: id },
      });
    await acceptItem(a, id, "ok");
  }
  return id;
}

const state = (root: string) => {
  const s = ladderState(requirePlan(root), root, "runner", LADDER);
  if (s === undefined) throw new Error("no state");
  return s;
};
const inForce = (root: string) =>
  routeInForce(state(root), LADDER, "lieutenant")?.route;

async function command(root: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTemplateCommand([...args, "--root", root], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("step-down", () => {
  test("three proven passes step down and one failure steps up and resets", async () => {
    const root = await project();
    await judged(root, "pass");
    await judged(root, "pass");
    expect(inForce(root)).toBe(HAIKU);
    await judged(root, "pass");
    expect(inForce(root)).toBe(LOCAL);
    await judged(root, "fail");
    expect(inForce(root)).toBe(HAIKU);
    await judged(root, "pass");
    await judged(root, "pass");
    await judged(root, "report-failed");
    expect(state(root)).toMatchObject({ step: 0, passes: 0 });
  });

  test("the bottom step stays put and the top step does not go higher", async () => {
    const root = await project();
    await judged(root, "fail");
    expect(state(root).step).toBe(0);
    for (let i = 0; i < 9; i++) await judged(root, "pass");
    expect(state(root)).toMatchObject({ step: 1, passes: 0 });
    expect(inForce(root)).toBe(LOCAL);
  });

  test("an accept whose proof did not hold breaks the row", async () => {
    const root = await project();
    await judged(root, "pass");
    await judged(root, "pass");
    await judged(root, "override");
    await judged(root, "pass");
    expect(state(root)).toMatchObject({ step: 0, passes: 1 });
  });

  test("a Task counts once, and a run that was not on the ladder never", async () => {
    const root = await project();
    const id = await judged(root, "pass");
    await judged(root, "fail", { task: id });
    await judged(root, "pass", { counts: false });
    await judged(root, "fail", { counts: false });
    expect(state(root).record.map((e) => [e.task, e.result])).toEqual([
      [id, "pass"],
    ]);
  });

  test("a template with no routes keeps no record", async () => {
    const root = await project("");
    await judged(root, "pass");
    expect(ladderState(requirePlan(root), root, "runner", [])).toBeUndefined();
    const shown = await command(root, "show", "runner");
    expect(shown.out).not.toContain("route mode");
  });
});

describe("two machines, one plan carried between them", () => {
  test("dispatched on B and accepted on A, three times: B's next dispatch is one step down; a reject on A moves it up", async () => {
    const a = await project();
    const b = await project();
    for (let i = 0; i < 3; i++) await judged(b, "pass", { a });
    carry(a, b);
    expect(inForce(b)).toBe(LOCAL);
    expect(inForce(a)).toBe(LOCAL);
    await judged(b, "fail", { a });
    carry(a, b);
    expect(inForce(b)).toBe(HAIKU);
  });

  test("the owner's route set on A is used on B", async () => {
    const a = await project();
    const b = await project();
    await command(a, "route", "runner", "claude-code:sonnet");
    carry(a, b);
    expect(inForce(b)).toBe("claude-code:sonnet");
  });

  test("a failed report on B reaches A with B's next dispatch, and counts once", async () => {
    const a = await project();
    const b = await project();
    for (let i = 0; i < 3; i++) await judged(b, "pass", { a });
    const failed = await judged(b, "report-failed", { a });
    expect(inForce(b)).toBe(HAIKU);
    await markRun(b, task(), {
      template: "runner",
      route: HAIKU,
      counts: true,
    });
    carry(b, a);
    expect(inForce(a)).toBe(HAIKU);
    // The same Task read on both machines, then judged again on A, is still one verdict.
    await rejectItem(a, failed);
    for (const root of [a, b])
      expect(state(root).record.filter((e) => e.task === failed)).toHaveLength(
        1,
      );
    expect(findItem(requirePlan(a), failed) as object).toMatchObject({
      detail: { route_verdict: expect.arrayContaining(["fail"]) },
    });
  });
});

describe("the verdict mark", () => {
  test("a Task that ran no ladder keeps its plan as it was, but for the accept itself", async () => {
    const root = await project();
    const id = task();
    await acceptItem(root, id, "ok");
    const other = task();
    await rejectItem(root, other);
    for (const t of [id, other]) {
      const item = findItem(requirePlan(root), t);
      expect(item.detail).toBeUndefined();
      expect(item.detail_sources).toBeUndefined();
    }
  });

  test("a ledger that cannot be read never stops an accept or a reject", async () => {
    const root = await project();
    const id = task();
    await markRun(root, id, {
      template: "runner",
      route: HAIKU,
      counts: true,
    });
    writeFileSync(ledgerPath(root), "not json\n");
    expect(() =>
      verdictMark(
        root,
        findItem(requirePlan(root), id),
        "accept",
        new Date().toISOString(),
      ),
    ).not.toThrow();
    await rejectItem(root, id);
    expect(findItem(requirePlan(root), id).status).toBe("doing");
  });
});

describe("fleetctl agent template route", () => {
  test("show prints the mode, the ladder, the step and the record", async () => {
    const root = await project();
    for (let i = 0; i < 3; i++) await judged(root, "pass");
    const shown = await command(root, "show", "runner");
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("# route mode: step-down");
    expect(shown.out).toContain(`# ladder: 1. ${HAIKU}, 2. ${LOCAL}`);
    expect(shown.out).toContain("# current step: 2 of 2");
    expect(shown.out).toContain(`# route in force: ${LOCAL}`);
    expect(shown.out).toContain("# record: 3 passed, 0 failed");
    // What is printed is still the template's TOML.
    expect(parseToml(shown.out).slug).toBe("runner");
    const json = JSON.parse(
      (await command(root, "show", "runner", "--json")).out,
    );
    expect(json.route).toMatchObject({ mode: "step-down", step: 1 });
    expect(json.route.in_force.route).toBe(LOCAL);
  });

  test("an owner route never steps, whatever the record", async () => {
    const root = await project();
    const set = await command(root, "route", "runner", "claude-code:sonnet");
    expect(set.code).toBe(0);
    for (let i = 0; i < 3; i++) await judged(root, "pass");
    await judged(root, "fail");
    expect(state(root)).toMatchObject({ mode: "owner", step: 0, passes: 0 });
    expect(state(root).record.length).toBe(4);
    expect(inForce(root)).toBe("claude-code:sonnet");
    const shown = await command(root, "show", "runner");
    expect(shown.out).toContain("# route mode: owner");
    expect(shown.out).toContain("# route in force: claude-code:sonnet");
  });

  test("a fixed template takes its rank's row and never steps", async () => {
    const root = await project();
    for (let i = 0; i < 3; i++) await judged(root, "pass");
    // What was passed before the switch is counted under step-down.
    expect(
      (await command(root, "route", "runner", "--mode", "fixed")).code,
    ).toBe(0);
    for (let i = 0; i < 3; i++) await judged(root, "fail");
    expect(state(root)).toMatchObject({ mode: "fixed", step: 1 });
    expect(inForce(root)).toBe(HAIKU);
    await command(root, "route", "runner", "--mode", "step-down");
    expect(inForce(root)).toBe(LOCAL);
  });

  // Task P30.SS2.SH5.T1: with one time on both, the switch was sorted before the verdict, about 1 run in 10.
  test("a verdict given in the same millisecond as a switch counts before it", async () => {
    const root = await project();
    try {
      setSystemTime(new Date("2026-12-28T10:00:00.000Z"));
      for (let i = 0; i < 3; i++) await judged(root, "pass");
      await command(root, "route", "runner", "--mode", "fixed");
    } finally {
      setSystemTime();
    }
    expect(state(root)).toMatchObject({ mode: "fixed", step: 1 });
  });

  test("a bad route or mode is refused and nothing is written", async () => {
    const root = await project();
    for (const args of [
      ["route", "runner", "haiku"],
      ["route", "runner", "claude-code:gpt-5"],
      ["route", "runner", "--mode", "owner"],
      ["route", "runner"],
      ["route", "nobody", HAIKU],
    ])
      expect((await command(root, ...args)).code).toBe(1);
    expect(readFileSync(planPath(root), "utf8")).not.toContain("route_modes");
  });

  test("a routes list is checked", () => {
    const bad = (routes: string) =>
      validateTemplateTable(parseToml(template(routes)), "runner");
    expect(bad(`routes = ["${HAIKU}", "${LOCAL}"]`)).toEqual([]);
    expect(bad("routes = []")[0]).toContain("routes");
    expect(bad('routes = ["claude-code"]')[0]).toContain("class:model");
    expect(bad('routes = ["nope:haiku"]')[0]).toContain("Ship Class");
    expect(bad('routes = ["claude-code:gpt-5"]')[0]).toContain("not a model");
  });
});
