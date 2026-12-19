// Workflow script runner in a deterministic sandbox (task P21.SS4.SH1.T1).
// Every run here uses the fake agent: nothing is dispatched, nothing leaves the machine.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeFakeAgent } from "../src/workflow-fake-agent";
import { checkSchema } from "../src/workflow-schema";
import {
  type AgentCall,
  type CallRecord,
  callKey,
  FIRST_KEY,
  readWorkflowMeta,
  runWorkflow,
} from "../src/workflow-sandbox";

const META = `export const meta = { name: "t", description: "test", phases: [{ title: "A" }, { title: "B" }] };\n`;
const sample = readFileSync(
  join(import.meta.dir, "..", "examples", "workflows", "sample.js"),
  "utf8",
);

describe("order", () => {
  test("parallel then pipeline run against the fake agent in the right order", async () => {
    const agent = makeFakeAgent();
    const r = await runWorkflow(
      `${META}
phase("A");
const a = await parallel([
  () => agent("slow delay:30", { label: "p1" }),
  () => agent("fast delay:1", { label: "p2" }),
]);
phase("B");
const b = await pipeline(
  ["x", "y"],
  (item) => agent("first " + item + (item === "x" ? " delay:40" : " delay:1"), { label: "s1:" + item }),
  (prev, item) => agent("second " + item, { label: "s2:" + item }),
);
return { a, b };`,
      { agent },
    );
    expect(r.error).toBeUndefined();
    expect(r.status).toBe("done");
    // Both parallel branches start before either finishes; the fast one finishes first.
    expect(agent.started.slice(0, 2)).toEqual(["p1", "p2"]);
    expect(agent.finished.slice(0, 2)).toEqual(["p2", "p1"]);
    // The pipeline starts only after parallel resolved.
    expect(agent.started.indexOf("s1:x")).toBeGreaterThan(
      agent.finished.indexOf("p1"),
    );
    // Each item's second stage starts after its own first stage finished.
    expect(agent.started.indexOf("s2:x")).toBeGreaterThan(
      agent.finished.indexOf("s1:x"),
    );
    expect(agent.started.indexOf("s2:y")).toBeGreaterThan(
      agent.finished.indexOf("s1:y"),
    );
    // Results keep the order of the inputs, not the order of finishing.
    expect(r.result).toEqual({
      a: ["done: slow", "done: fast"],
      b: ["done: second x", "done: second y"],
    });
    expect(r.calls.map((c) => [c.index, c.label, c.phase])).toEqual([
      [0, "p1", "A"],
      [1, "p2", "A"],
      [2, "s1:x", "B"],
      [3, "s1:y", "B"],
      [4, "s2:x", "B"],
      [5, "s2:y", "B"],
    ]);
  });

  test("call order does not depend on which agent finishes first", async () => {
    const script = `${META}
return await pipeline(["x", "y"], (i) => agent("a " + i + " delay:" + args[i]), (p, i) => agent("b " + i));`;
    const one = await runWorkflow(script, {
      agent: makeFakeAgent(),
      args: { x: 1, y: 30 },
    });
    const two = await runWorkflow(script, {
      agent: makeFakeAgent(),
      args: { x: 30, y: 1 },
    });
    expect(one.status).toBe("done");
    // The prompts differ only in their delay, so compare the order of the second stage.
    const order = (r: typeof one) =>
      r.calls.filter((c) => c.index >= 2).map((c) => c.result);
    expect(order(one)).toEqual(["done: b x", "done: b y"]);
    expect(order(two)).toEqual(["done: b x", "done: b y"]);
  });

  test("the sample script runs to the end", async () => {
    const agent = makeFakeAgent();
    const r = await runWorkflow(sample, { agent });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe("done");
    expect(r.meta?.name).toBe("sample-review");
    expect(r.ran).toBe(10);
    expect(r.logs).toEqual(["reviewed 3 of 3"]);
    expect((r.result as { calls: number }).calls).toBe(10);
  });
});

describe("replay", () => {
  test("a second run of the sample replays every call", async () => {
    const first = await runWorkflow(sample, { agent: makeFakeAgent() });
    const agent = makeFakeAgent();
    const second = await runWorkflow(sample, { agent, previous: first.calls });
    expect(second.status).toBe("done");
    expect(second.replayed).toBe(10);
    expect(second.ran).toBe(0);
    expect(agent.calls).toHaveLength(0);
    expect(second.result).toEqual(first.result);
    expect(second.calls.every((c) => c.replayed)).toBe(true);
  });

  test("a rerun after a stop replays the finished calls and runs only the rest", async () => {
    const script = `${META}
const out = [];
for (const n of [1, 2, 3, 4, 5]) out.push(await agent("step " + n, { label: "step" + n }));
return out;`;
    // The owner stops the run while the third call is still out.
    const stop = new AbortController();
    const firstAgent = makeFakeAgent();
    const stopping = async (call: AgentCall) => {
      if (call.index === 2) stop.abort();
      return firstAgent(call);
    };
    const first = await runWorkflow(script, {
      agent: stopping,
      signal: stop.signal,
    });
    expect(first.status).toBe("stopped");
    expect(first.calls.map((c) => [c.label, c.status])).toEqual([
      ["step1", "done"],
      ["step2", "done"],
    ]);

    const agent = makeFakeAgent();
    const second = await runWorkflow(script, { agent, previous: first.calls });
    expect(second.status).toBe("done");
    expect(second.replayed).toBe(2);
    expect(second.ran).toBe(3);
    expect(agent.started).toEqual(["step3", "step4", "step5"]);
    expect(second.result).toEqual([
      "done: step 1",
      "done: step 2",
      "done: step 3",
      "done: step 4",
      "done: step 5",
    ]);
  });

  test("onCall reports finished calls, so a stop keeps them for the rerun", async () => {
    const script = `${META}
const out = [];
for (const n of [1, 2, 3, 4]) out.push(await agent("step " + n));
return out;`;
    const stop = new AbortController();
    const records: CallRecord[] = [];
    const inner = makeFakeAgent();
    const agent = async (call: AgentCall) => {
      const a = await inner(call);
      if (call.index === 1) stop.abort();
      return a;
    };
    const first = await runWorkflow(script, {
      agent,
      signal: stop.signal,
      onCall: (c) => records.push(c),
    });
    expect(first.status).toBe("stopped");
    await new Promise((r) => setTimeout(r, 5));
    expect(records.map((c) => c.index)).toEqual([0, 1]);
    const again = makeFakeAgent();
    const second = await runWorkflow(script, {
      agent: again,
      previous: records,
    });
    expect(second.status).toBe("done");
    expect(second.replayed).toBe(2);
    expect(second.ran).toBe(2);
    expect(again.calls.map((c) => c.prompt)).toEqual(["step 3", "step 4"]);
  });

  test("replay stops at the first call whose key does not match", async () => {
    const script = (word: string) => `${META}
const a = await agent("one");
const b = await agent("${word}");
const c = await agent("three");
return [a, b, c];`;
    const first = await runWorkflow(script("two"), { agent: makeFakeAgent() });
    const agent = makeFakeAgent();
    const second = await runWorkflow(script("TWO"), {
      agent,
      previous: first.calls,
    });
    expect(second.replayed).toBe(1);
    // "three" has the same prompt but its key chains the changed call before it.
    expect(agent.calls.map((c) => c.prompt)).toEqual(["TWO", "three"]);
  });

  test("a failed call is not replayed", async () => {
    const script = `${META}
return await parallel([() => agent("ok"), () => agent(args.second)]);`;
    const first = await runWorkflow(script, {
      agent: makeFakeAgent(),
      args: { second: "FAIL" },
    });
    expect(first.calls.map((c) => c.status)).toEqual(["done", "failed"]);
    const agent = makeFakeAgent({ answer: () => "fixed" });
    const second = await runWorkflow(script, {
      agent,
      previous: first.calls,
      args: { second: "FAIL" },
    });
    expect(second.replayed).toBe(1);
    expect(agent.calls.map((c) => c.index)).toEqual([1]);
  });

  test("the key chains the previous key, prompt, class, model and schema", () => {
    const k = callKey(FIRST_KEY, "p", "claude-code", "opus", {
      type: "string",
    });
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(
      callKey(FIRST_KEY, "p", "claude-code", "opus", { type: "string" }),
    ).toBe(k);
    expect(
      callKey("other", "p", "claude-code", "opus", { type: "string" }),
    ).not.toBe(k);
    expect(
      callKey(FIRST_KEY, "q", "claude-code", "opus", { type: "string" }),
    ).not.toBe(k);
    expect(
      callKey(FIRST_KEY, "p", "codex", "opus", { type: "string" }),
    ).not.toBe(k);
    expect(
      callKey(FIRST_KEY, "p", "claude-code", "haiku", { type: "string" }),
    ).not.toBe(k);
    expect(
      callKey(FIRST_KEY, "p", "claude-code", "opus", { type: "number" }),
    ).not.toBe(k);
  });
});

describe("determinism", () => {
  test("Date, Math.random and eval are not available to a script", async () => {
    const r = await runWorkflow(
      `${META}
return {
  date: typeof Date,
  random: typeof Math.random,
  evalFn: typeof eval,
  fn: typeof Function,
  weak: typeof WeakRef,
};`,
      { agent: makeFakeAgent() },
    );
    expect(r.status).toBe("done");
    expect(r.result).toEqual({
      date: "undefined",
      random: "undefined",
      evalFn: "undefined",
      fn: "undefined",
      weak: "undefined",
    });
  });

  const noCode = "making code from text is not allowed";
  for (const [name, code, reason] of [
    ["Date.now()", "Date.now()", "'Date' is not defined"],
    ["new Date()", "new Date()", "'Date' is not defined"],
    ["Math.random()", "Math.random()", "not a function"],
    ["eval", 'eval("1")', "'eval' is not defined"],
    ["indirect eval", '(0, globalThis["ev" + "al"])("1")', "not a function"],
    [
      "the Function constructor",
      '(function () {}).constructor("return 1")()',
      noCode,
    ],
    [
      "the async function constructor",
      '(async function () {}).constructor("return 1")',
      noCode,
    ],
    [
      "the generator constructor",
      '(function* () {}).constructor("yield 1")',
      noCode,
    ],
    [
      "Reflect.construct on the async constructor",
      'Reflect.construct(Object.getPrototypeOf(async function () {}).constructor, ["return 1"])',
      noCode,
    ],
  ] as const) {
    test(`${name} fails`, async () => {
      const r = await runWorkflow(`${META}return ${code};`, {
        agent: makeFakeAgent(),
      });
      expect(r.status).toBe("failed");
      expect(r.error).toContain(reason);
    });
  }

  test("a loop that never ends is stopped by the step deadline", async () => {
    const r = await runWorkflow(`${META}while (true) {}`, {
      agent: makeFakeAgent(),
      stepMs: 50,
    });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("interrupted");
  });

  test("the step deadline is per slice of work, not for the whole run", async () => {
    const r = await runWorkflow(
      `${META}
for (let i = 0; i < 3; i++) await agent("wait delay:80");
return "ok";`,
      { agent: makeFakeAgent(), stepMs: 50 },
    );
    expect(r.status).toBe("done");
  });

  test("memory is capped", async () => {
    const r = await runWorkflow(
      `${META}const a = []; while (true) a.push("x".repeat(1000));`,
      {
        agent: makeFakeAgent(),
        memoryBytes: 4 * 1024 * 1024,
        stepMs: 5000,
      },
    );
    expect(r.status).toBe("failed");
    expect(r.error?.toLowerCase()).toContain("memory");
  });

  test("the source size is capped", async () => {
    const r = await runWorkflow(`${META}// ${"x".repeat(2000)}`, {
      agent: makeFakeAgent(),
      maxSourceBytes: 1000,
    });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("1000 bytes");
  });

  test("a result over the value cap fails the call", async () => {
    const agent = makeFakeAgent({ answer: () => "y".repeat(5000) });
    const r = await runWorkflow(
      `${META}return await parallel([() => agent("big")]);`,
      {
        agent,
        maxValueBytes: 1000,
      },
    );
    expect(r.status).toBe("done");
    expect(r.result).toEqual([null]);
    expect(r.calls[0]?.status).toBe("failed");
  });

  test("a script waiting on nothing fails instead of hanging", async () => {
    const r = await runWorkflow(`${META}await new Promise(() => {});`, {
      agent: makeFakeAgent(),
    });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("never come");
  });
});

describe("failures", () => {
  test("a failed call becomes null in parallel and pipeline", async () => {
    const agent = makeFakeAgent();
    const r = await runWorkflow(
      `${META}
const p = await parallel([() => agent("good"), () => agent("FAIL here"), () => agent("also good")]);
const q = await pipeline(
  ["a", "FAIL", "c"],
  (item) => agent("first " + item),
  (prev, item) => agent("second " + item),
);
return { p, q };`,
      { agent },
    );
    expect(r.status).toBe("done");
    expect(r.result).toEqual({
      p: ["done: good", null, "done: also good"],
      q: ["done: second a", null, "done: second c"],
    });
    // The failed item stops at its failed stage.
    expect(agent.started).not.toContain("second FAIL");
    expect(r.calls.filter((c) => c.status === "failed")).toHaveLength(2);
    expect(r.logs.some((l) => l.startsWith("parallel: branch 1 failed"))).toBe(
      true,
    );
    expect(r.logs.some((l) => l.startsWith("pipeline: item 1 failed"))).toBe(
      true,
    );
  });

  test("a failed call outside parallel or pipeline throws in the script", async () => {
    const r = await runWorkflow(
      `${META}
try { await agent("FAIL"); return "no"; } catch (e) { return "caught: " + e.message; }`,
      { agent: makeFakeAgent() },
    );
    expect(r.result).toBe("caught: fake agent failed on FAIL");
  });

  test("an uncaught error fails the run with its line", async () => {
    const r = await runWorkflow(`${META}\nnull.boom;`, {
      agent: makeFakeAgent(),
    });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("workflow.js:3");
  });

  test("the call cap stops further calls", async () => {
    const r = await runWorkflow(
      `${META}return await parallel([1, 2, 3].map((n) => () => agent("c" + n)));`,
      {
        agent: makeFakeAgent(),
        maxCalls: 2,
      },
    );
    expect(r.result).toEqual(["done: c1", "done: c2", null]);
  });

  test("the budget stops further calls once spent", async () => {
    const r = await runWorkflow(
      `${META}
const a = await agent("one");
const b = budget();
let c = null;
try { c = await agent("two"); } catch (e) { c = e.message; }
return { b, c };`,
      { agent: makeFakeAgent({ costUsd: 2 }), budgetUsd: 1, maxCalls: 9 },
    );
    expect(r.result).toEqual({
      b: { calls: 1, running: 0, cap: 9, spentUsd: 2, budgetUsd: 1 },
      c: "the run spent its budget of $1",
    });
  });
});

describe("script shape", () => {
  test("a script without meta first is refused", async () => {
    const r = await runWorkflow(`return 1;`, { agent: makeFakeAgent() });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("export const meta");
  });

  test("meta needs a name and description", async () => {
    const r = await runWorkflow(
      `export const meta = { name: "" };\nreturn 1;`,
      { agent: makeFakeAgent() },
    );
    expect(r.status).toBe("failed");
    expect(r.error).toContain("meta.name");
  });

  test("phase titles must be among meta.phases", async () => {
    const r = await runWorkflow(`${META}phase("C");`, {
      agent: makeFakeAgent(),
    });
    expect(r.status).toBe("failed");
    expect(r.error).toContain('phase "C"');
  });

  test("meta is read without running the script", async () => {
    const m = await readWorkflowMeta(
      `// a comment first\n${META}throw new Error("ran");`,
    );
    expect(m).toEqual({
      name: "t",
      description: "test",
      phases: [{ title: "A" }, { title: "B" }],
    });
  });

  test("args reach the script", async () => {
    const r = await runWorkflow(`${META}return args.n * 2;`, {
      agent: makeFakeAgent(),
      args: { n: 21 },
    });
    expect(r.result).toBe(42);
  });

  test("agent() options reach the agent function", async () => {
    const agent = makeFakeAgent();
    await runWorkflow(
      `${META}phase("A");\nawait agent("p", { label: "L", class: "claude-code", model: "opus" });`,
      {
        agent,
      },
    );
    expect(agent.calls[0]).toMatchObject({
      index: 0,
      prompt: "p",
      label: "L",
      class: "claude-code",
      model: "opus",
      phase: "A",
    });
  });
});

describe("schema", () => {
  test("checkSchema finds what does not fit", () => {
    const schema = {
      type: "object",
      required: ["ok", "items"],
      properties: {
        ok: { type: "boolean" },
        items: { type: "array", items: { type: "number" } },
      },
      additionalProperties: false,
    };
    expect(checkSchema({ ok: true, items: [1, 2] }, schema)).toEqual([]);
    expect(
      checkSchema({ ok: "yes", items: [1, "2"], extra: 1 }, schema),
    ).toEqual([
      "result.ok should be boolean, got string",
      "result.items[1] should be number, got string",
      "result.extra is not allowed",
    ]);
    expect(checkSchema({}, schema)).toEqual([
      "result.ok is missing",
      "result.items is missing",
    ]);
    expect(checkSchema("a", { enum: ["a", "b"] })).toEqual([]);
    expect(checkSchema(3, { type: "number" })).toEqual([]);
  });

  test("a result that does not fit is repaired by asking again", async () => {
    let tries = 0;
    const agent = makeFakeAgent({
      answer: (call) => {
        tries++;
        return call.repair ? { score: 7 } : { score: "seven" };
      },
    });
    const r = await runWorkflow(
      `${META}return await agent("rate it", { schema: { type: "object", required: ["score"], properties: { score: { type: "number" } } } });`,
      { agent },
    );
    expect(r.status).toBe("done");
    expect(r.result).toEqual({ score: 7 });
    expect(tries).toBe(2);
    expect(agent.calls[1]?.repair).toEqual({
      attempt: 1,
      problems: ["result.score should be number, got string"],
    });
  });

  test("a result that never fits fails the call after the repair attempts", async () => {
    const agent = makeFakeAgent({ answer: () => "words" });
    const r = await runWorkflow(
      `${META}return await parallel([() => agent("n", { schema: { type: "number" } })]);`,
      {
        agent,
        repairAttempts: 2,
      },
    );
    expect(r.result).toEqual([null]);
    expect(agent.calls).toHaveLength(3);
    expect(r.calls[0]?.error).toContain("does not fit the schema");
  });
});
