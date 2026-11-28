// Plan task P8.SS1.SH1.T58: Decisions: three-case form test plus a review rule
// Renders the decision form for each of:
// 1. no options (falls back to fixed options)
// 2. recorded options
// 3. model-suggested options
// Fails unless every case shows both the drop-down and the write-my-own text box,
// and that submitting either reaches fleetctl hold answer.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { holdTask } from "../src/hold.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Plan, planPath } from "../src/plan-store.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setHomes,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-dec3cases-")));
const fleetHome = join(base, "home");
const userHome = join(base, "user");
mkdirSync(userHome, { recursive: true });
const repo = join(base, "repo");
mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: repo });
process.env.FLEET_HOME = fleetHome;
process.env.FLEET_ROOT = base;
setHomes({ home: userHome, appHome: userHome });
(globalThis as any).__fvFleetHome = {
  dir: fleetHome,
  p: Promise.resolve(fleetHome),
};
commission(repo, { fleetHome });
registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

afterAll(() => {
  setHomes({ home: null, appHome: null });
  resetReadTextFileHandler();
  delete process.env.FLEET_HOME;
  delete process.env.FLEET_ROOT;
  rmSync(base, { recursive: true, force: true });
});

const lvl = (
  id: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });

const plan: Plan = {
  title: "t",
  project: "p",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    lvl("P1", "epic", null),
    lvl("P1.SS1", "feature", "P1"),
    lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
    {
      id: "P1.SS1.SH1.T1",
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Task 1",
      status: "blocked",
      blocked_reason: "waits on the owner",
      desc: "description 1",
      ref: 1,
      after: [],
      priority: "normal",
    },
    {
      id: "P1.SS1.SH1.T2",
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Task 2",
      status: "blocked",
      blocked_reason: "waits on the owner",
      desc: "description 2",
      ref: 2,
      after: [],
      priority: "normal",
    },
    {
      id: "P1.SS1.SH1.T3",
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Task 3",
      status: "blocked",
      blocked_reason: "waits on the owner",
      desc: "description 3",
      ref: 3,
      after: [],
      priority: "normal",
    },
  ],
};
mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);

const MODEL_OPTS = [
  { text: "Suggested Store A", recommended: true, reason: "High throughput" },
  { text: "Suggested Store B", recommended: false, reason: "Low memory" },
];

const RECORDED_OPTS = [
  { text: "Recorded Opt A", recommended: true, reason: "First option reason" },
  {
    text: "Recorded Opt B",
    recommended: false,
    reason: "Second option reason",
  },
];

const calls: string[][] = [];

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function makeCx() {
  return {
    spawn: (fn: (cx: unknown) => Promise<unknown>) => {
      const t = { done: false, cancel() {}, is_done: () => t.done };
      Promise.resolve()
        .then(() => fn(makeCx()))
        .catch(() => {})
        .finally(() => {
          t.done = true;
        });
      return t;
    },
    notify: () => {},
    focus_handle: () => ({ focus() {}, is_focused: () => false, blur() {} }),
    timer: {
      after: (_ms: number, fn: (cx: unknown) => void) => {
        fn(makeCx());
        return { cancel() {} };
      },
      every: (_ms: number, _fn: (cx: unknown) => void) => {
        return { cancel() {} };
      },
    },
  };
}

// biome-ignore lint/suspicious/noExplicitAny: testing plain JS mods
type Mod = any;
let formMod: Mod;
let decMod: Mod;

function installExecHandler() {
  setExecHandler(async (_c, args = []) => {
    calls.push(args);
    if (args[0] === "fleet" && args[1] === "ls") {
      return {
        code: 0,
        stdout: JSON.stringify({
          fleets: [{ name: "local", local: true, compatible: true }],
          unreachable: [],
        }),
        stderr: "",
      };
    }
    if (args[0] === "hold" && args[1] === "suggest") {
      return {
        code: 0,
        stdout: JSON.stringify({ options: MODEL_OPTS, cached: false }),
        stderr: "",
      };
    }
    const r = await run(...args);
    return { code: r.code, stdout: r.out, stderr: r.err };
  });
}

beforeAll(async () => {
  resetSharedStore();
  installExecHandler();

  const formUrl = pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "form.js"),
  ).href;
  const decUrl = pathToFileURL(
    joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
  ).href;
  formMod = await import(formUrl);
  decMod = await import(decUrl);
});

const itemOf = (id: string) => {
  const allGroups = decMod.build([]);
  const item = allGroups
    .flatMap((g: any) => g.items)
    .find((i: any) => i.key === id);
  const group = allGroups.find((g: any) =>
    g.items.some((i: any) => i.key === id),
  );
  return { item, group };
};

// biome-ignore lint/suspicious/noExplicitAny: Form instance
function verifyFormShape(f: any) {
  // Must have fields
  expect(f.spec).toBeDefined();
  expect(Array.isArray(f.spec.fields)).toBe(true);

  // Must show the drop-down: type choice, dropdown true, 2+ options + custom words option
  const choiceField = f.spec.fields.find(
    (field: any) => field.key === "choice",
  );
  expect(choiceField).toBeDefined();
  expect(choiceField.type).toBe("choice");
  expect(choiceField.dropdown).toBe(true);
  expect(Array.isArray(choiceField.choices)).toBe(true);
  expect(choiceField.choices.length).toBeGreaterThanOrEqual(3);
  expect(
    choiceField.choices.some(([val]: [string]) => val === "__custom"),
  ).toBe(true);

  // Must show the write-my-own text box: key text, type textarea
  const textField = f.spec.fields.find((field: any) => field.key === "text");
  expect(textField).toBeDefined();
  expect(textField.type).toBe("textarea");
  expect(f.inputs.text).toBeDefined();

  // Rendering the form must execute cleanly and return the view tree
  const rendered = f.render();
  expect(rendered).toBeDefined();
}

function newDecisionForm(dec: any) {
  const f = new formMod.Form();
  f.p = { kind: "decision", decision: dec };
  f.values = {};
  f.inputs = {};
  f.error = "";
  f.busy = false;
  f.data = {
    machines: [],
    projects: [
      { slug: "local:repo", name: "repo", path: repo, fleet: "local" },
    ],
    fleets: [{ name: "local", label: "This fleet", local: true }],
    project: null,
    secrets: [],
  };
  f.build(makeCx());
  return f;
}

beforeEach(() => {
  process.env.FLEET_HOME = fleetHome;
  process.env.FLEET_ROOT = base;
  installExecHandler();
  (globalThis as any).__fvStoreReset?.();
  const g = (globalThis as any).__fvDec3;
  if (g) {
    g.at = 0;
    g.busy = 0;
  }
});

async function refreshDecisions() {
  process.env.FLEET_HOME = fleetHome;
  process.env.FLEET_ROOT = base;
  installExecHandler();
  (globalThis as any).__fvStoreReset?.();
  const g = (globalThis as any).__fvDec3;
  if (g) {
    g.at = 0;
    g.busy = 0;
  }
  await decMod.loadDecisions(true);
}

describe("Decisions three-case form test (P8.SS1.SH1.T58)", () => {
  test("Case 1: no options shows drop-down and text box, submitting either reaches fleetctl hold answer", async () => {
    // 1a: Test submitting via drop-down option
    const h1a = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T1",
        prompt: "Proceed without options 1?",
        options: [],
        reasons: "Hold reason 1a",
      },
      {},
    );

    await refreshDecisions();
    const { item: item1a, group: group1a } = itemOf(h1a.id);
    expect(item1a).toBeDefined();
    expect(group1a).toBeDefined();
    // Decisions without options get filled with fallback options (2+ options)
    expect(item1a.options.length).toBeGreaterThanOrEqual(2);

    const dec1a = decMod.rowDecision(group1a, item1a);
    const f1a = newDecisionForm(dec1a);
    verifyFormShape(f1a);

    // Submit via drop-down option (option index 0)
    calls.length = 0;
    f1a.values.choice = "0";
    f1a.values.text = "";
    const err1a = await f1a.save();
    expect(err1a).toBeNull();

    // Verify it reached fleetctl answer / hold answer
    const answerCall1a = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h1a.id),
    );
    expect(answerCall1a).toBeDefined();

    // Verify in bearings that hold 1a is answered
    const b1a = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b1a.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h1a.id),
    ).toBe(true);

    // 1b: Test submitting via write-my-own text box
    const h1b = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T1",
        prompt: "Proceed without options 2?",
        options: [],
        reasons: "Hold reason 1b",
      },
      {},
    );

    await refreshDecisions();
    const { item: item1b, group: group1b } = itemOf(h1b.id);
    expect(item1b).toBeDefined();

    const dec1b = decMod.rowDecision(group1b, item1b);
    const f1b = newDecisionForm(dec1b);
    verifyFormShape(f1b);

    // Submit via write-my-own text box
    calls.length = 0;
    f1b.values.choice = "__custom";
    f1b.values.text = "Decided in my own words for no options";
    const err1b = await f1b.save();
    expect(err1b).toBeNull();

    const answerCall1b = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h1b.id),
    );
    expect(answerCall1b).toBeDefined();
    expect(answerCall1b).toContain("--words");
    expect(answerCall1b).toContain("Decided in my own words for no options");

    const b1b = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b1b.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h1b.id),
    ).toBe(true);
  });

  test("Case 2: recorded options shows drop-down and text box, submitting either reaches fleetctl hold answer", async () => {
    // 2a: Test submitting via drop-down option
    const h2a = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T2",
        prompt: "Choose recorded option 1?",
        options: RECORDED_OPTS,
        reasons: "Hold reason 2a",
      },
      {},
    );

    await refreshDecisions();
    const { item: item2a, group: group2a } = itemOf(h2a.id);
    expect(item2a).toBeDefined();
    expect(item2a.options).toEqual(["Recorded Opt A", "Recorded Opt B"]);

    const dec2a = decMod.rowDecision(group2a, item2a);
    const f2a = newDecisionForm(dec2a);
    verifyFormShape(f2a);

    // The choices must match recorded options
    const choiceField2a = f2a.spec.fields.find((f: any) => f.key === "choice");
    expect(
      choiceField2a.choices.some(([, label]: [string, string]) =>
        label.includes("Recorded Opt A"),
      ),
    ).toBe(true);
    expect(
      choiceField2a.choices.some(([, label]: [string, string]) =>
        label.includes("Recorded Opt B"),
      ),
    ).toBe(true);

    // Submit via drop-down option (option index 0)
    calls.length = 0;
    f2a.values.choice = "0";
    f2a.values.text = "";
    const err2a = await f2a.save();
    expect(err2a).toBeNull();

    // Verify answer reached fleetctl
    const answerCall2a = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h2a.id),
    );
    expect(answerCall2a).toBeDefined();
    expect(answerCall2a).toContain("--option");
    expect(answerCall2a).toContain("1");

    const b2a = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b2a.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h2a.id),
    ).toBe(true);

    // 2b: Test submitting via write-my-own text box
    const h2b = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T2",
        prompt: "Choose recorded option 2?",
        options: RECORDED_OPTS,
        reasons: "Hold reason 2b",
      },
      {},
    );

    await refreshDecisions();
    const { item: item2b, group: group2b } = itemOf(h2b.id);
    expect(item2b).toBeDefined();

    const dec2b = decMod.rowDecision(group2b, item2b);
    const f2b = newDecisionForm(dec2b);
    verifyFormShape(f2b);

    // Submit via write-my-own text box
    calls.length = 0;
    f2b.values.choice = "__custom";
    f2b.values.text = "Custom words overriding recorded options";
    const err2b = await f2b.save();
    expect(err2b).toBeNull();

    const answerCall2b = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h2b.id),
    );
    expect(answerCall2b).toBeDefined();
    expect(answerCall2b).toContain("--words");
    expect(answerCall2b).toContain("Custom words overriding recorded options");

    const b2b = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b2b.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h2b.id),
    ).toBe(true);
  });

  test("Case 3: model-suggested options shows drop-down and text box, submitting either reaches fleetctl hold answer", async () => {
    // 3a: Test submitting via drop-down option
    const h3a = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T3",
        prompt: "Choose model-suggested option 1?",
        options: [],
        reasons: "Hold reason 3a",
      },
      {},
    );

    // Ask model for suggestions
    await refreshDecisions();
    await decMod.ensureSuggestions([]);

    const { item: item3a, group: group3a } = itemOf(h3a.id);
    expect(item3a).toBeDefined();
    // Model suggestions replaced fallback options
    expect(item3a.options).toEqual(["Suggested Store A", "Suggested Store B"]);

    const dec3a = decMod.rowDecision(group3a, item3a);
    const f3a = newDecisionForm(dec3a);
    verifyFormShape(f3a);

    const choiceField3a = f3a.spec.fields.find((f: any) => f.key === "choice");
    expect(
      choiceField3a.choices.some(([, label]: [string, string]) =>
        label.includes("Suggested Store A"),
      ),
    ).toBe(true);
    expect(
      choiceField3a.choices.some(([, label]: [string, string]) =>
        label.includes("Suggested Store B"),
      ),
    ).toBe(true);

    // Submit via drop-down option (option index 0)
    calls.length = 0;
    f3a.values.choice = "0";
    f3a.values.text = "";
    const err3a = await f3a.save();
    expect(err3a).toBeNull();

    const answerCall3a = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h3a.id),
    );
    expect(answerCall3a).toBeDefined();

    const b3a = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b3a.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h3a.id),
    ).toBe(true);

    // 3b: Test submitting via write-my-own text box
    const h3b = await holdTask(
      repo,
      {
        origin: "P1.SS1.SH1.T3",
        prompt: "Choose model-suggested option 2?",
        options: [],
        reasons: "Hold reason 3b",
      },
      {},
    );

    await refreshDecisions();
    await decMod.ensureSuggestions([]);

    const { item: item3b, group: group3b } = itemOf(h3b.id);
    expect(item3b).toBeDefined();

    const dec3b = decMod.rowDecision(group3b, item3b);
    const f3b = newDecisionForm(dec3b);
    verifyFormShape(f3b);

    // Submit via write-my-own text box
    calls.length = 0;
    f3b.values.choice = "__custom";
    f3b.values.text = "Custom words for model-suggested option";
    const err3b = await f3b.save();
    expect(err3b).toBeNull();

    const answerCall3b = calls.find(
      (c) =>
        (c[0] === "answer" || (c[0] === "hold" && c[1] === "answer")) &&
        c.includes(h3b.id),
    );
    expect(answerCall3b).toBeDefined();
    expect(answerCall3b).toContain("--words");
    expect(answerCall3b).toContain("Custom words for model-suggested option");

    const b3b = JSON.parse(
      (await run("bearings", "--json", "--root", repo)).out,
    );
    expect(
      b3b.answered
        ?.flatMap((a: any) => a.holds)
        .some((h: any) => h.id === h3b.id),
    ).toBe(true);
  });
});
