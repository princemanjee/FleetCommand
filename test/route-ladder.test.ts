// Task P29.SS4.SH1.T1: a template steps down to a cheaper route after proven passes. The ledger events written here
// are the ones dispatch, the accept, the reject and a report write; no program or model runs.
import { afterAll, describe, expect, test } from "bun:test";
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
import {
  runTemplateCommand,
  validateTemplateTable,
} from "../src/agent-templates.ts";
import { appendEvent } from "../src/ledger.ts";
import { ladderPath, routeInForce, syncLadder } from "../src/route-ladder.ts";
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

let n = 0;
function project(routes = `routes = ["${HAIKU}", "${LOCAL}"]`): string {
  const dir = join(base, `p${n++}`);
  mkdirSync(join(dir, ".fleet", "agents"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, ".fleet", "agents", "runner.toml"), template(routes));
  return dir;
}

let tasks = 0;
type Verdict = "pass" | "fail" | "report-failed" | "override";

/** One Task dispatched on the ladder and judged, as the ledger records it. */
async function judged(
  root: string,
  verdict: Verdict,
  o: { task?: string; onLadder?: boolean } = {},
): Promise<void> {
  const task = o.task ?? `T${++tasks}`;
  const add = (kind: string, data: Record<string, unknown>, actor?: string) =>
    appendEvent(root, {
      kind,
      data,
      ...(actor === undefined ? {} : { actor }),
    });
  await add("ship.dispatch", {
    task,
    template: "runner",
    class: "claude-code",
    model: "haiku",
    ...(o.onLadder === false ? {} : { route_ladder: true }),
  });
  if (verdict === "fail") await add("task.rejected", { task, words: "no" });
  else if (verdict === "report-failed")
    await add("ship.report", { state: "failed", line: "x" }, `cmd-${task}`);
  else {
    await add("task.proof_checked", { task, held: verdict === "pass" });
    if (verdict === "override")
      await add("task.proof_passed_over", {
        task,
        why: "accepted all the same",
      });
    await add("task.accepted", { task, words: "ok" });
  }
}

const state = (root: string) => {
  const s = syncLadder(root, "runner", LADDER);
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
    const root = project();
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
    const root = project();
    await judged(root, "fail");
    expect(state(root).step).toBe(0);
    for (let i = 0; i < 9; i++) await judged(root, "pass");
    expect(state(root)).toMatchObject({ step: 1, passes: 0 });
    expect(inForce(root)).toBe(LOCAL);
  });

  test("an accept whose proof did not hold breaks the row", async () => {
    const root = project();
    await judged(root, "pass");
    await judged(root, "pass");
    await judged(root, "override");
    await judged(root, "pass");
    expect(state(root)).toMatchObject({ step: 0, passes: 1 });
  });

  test("a Task counts once, and a run that was not on the ladder never", async () => {
    const root = project();
    await judged(root, "pass", { task: "A" });
    state(root);
    await judged(root, "pass", { task: "A" });
    await judged(root, "pass", { onLadder: false });
    await judged(root, "fail", { onLadder: false });
    expect(state(root).record.map((e) => e.task)).toEqual(["A"]);
  });

  test("a template with no routes keeps no record", async () => {
    const root = project("");
    await judged(root, "pass");
    expect(syncLadder(root, "runner", [])).toBeUndefined();
    const shown = await command(root, "show", "runner");
    expect(shown.out).not.toContain("route mode");
  });
});

describe("fleetctl agent template route", () => {
  test("show prints the mode, the ladder, the step and the record", async () => {
    const root = project();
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
    const root = project();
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
    const root = project();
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

  test("a bad route or mode is refused and nothing is written", async () => {
    const root = project();
    for (const args of [
      ["route", "runner", "haiku"],
      ["route", "runner", "claude-code:gpt-5"],
      ["route", "runner", "--mode", "owner"],
      ["route", "runner"],
      ["route", "nobody", HAIKU],
    ])
      expect((await command(root, ...args)).code).toBe(1);
    expect(() => readFileSync(ladderPath(root))).toThrow();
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
