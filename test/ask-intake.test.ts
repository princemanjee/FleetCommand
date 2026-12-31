// Task P29.SS1.SH1.T1 (D32): every ask goes through grill, spec and tickets. `fleetctl ask` and `fleetctl bug add` make
// an Intake Ship with one grill Task and never a bare Task; the tickets of that grill become build Tasks that no start
// takes before the owner's go. Everything runs in temporary repositories with a fleet home of their own.
import {
  afterAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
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
import { isApprovalAsk, runAskCommand } from "../src/ask.ts";
import { runBriefCommand } from "../src/brief.ts";
import { runBugCommand } from "../src/bugs-cli.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { startRefusal } from "../src/plan-gate.ts";
import {
  addItem,
  findItem,
  type PlanItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import { report } from "../src/report.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ask-")));
const was = {
  home: process.env.FLEET_HOME,
  task: process.env.FLEET_COMMANDER_TASK,
  agent: process.env.FLEET_AGENT,
};
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
beforeEach(() => {
  process.env.FLEET_HOME = fleetHome;
  delete process.env.FLEET_COMMANDER_TASK;
  delete process.env.FLEET_AGENT;
});
afterAll(() => {
  for (const [k, v] of [
    ["FLEET_HOME", was.home],
    ["FLEET_COMMANDER_TASK", was.task],
    ["FLEET_AGENT", was.agent],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...a: string[]): void {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
}

let n = 0;
function project(): { name: string; root: string } {
  const name = `made-up-${n++}`;
  const root = join(base, name);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  commission(root);
  registerSpacedock({ fleetHome, spacedock: { name, path: root } });
  return { name, root };
}

type Io = { out: (l: string) => void; err: (l: string) => void };
async function lines(run: (io: Io) => Promise<number>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run({ out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}
const ask = (...args: string[]) =>
  lines((io) => runAskCommand(args, { ...io, cwd: base }));
const plan = (root: string, ...args: string[]) =>
  lines((io) => runPlanCommand("plan", args, { ...io, cwd: root }));

const items = (root: string, level: string): PlanItem[] =>
  requirePlan(root).items.filter((i) => i.level === level);
const only = (root: string, level: string): PlanItem => {
  const got = items(root, level);
  expect(got).toHaveLength(1);
  return got[0] as PlanItem;
};
const wakes = (): string[] => {
  const dir = join(fleetHome, "watcher", "wake", "pending");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.startsWith("ask-"))
        .map((f) => readFileSync(join(dir, f), "utf8"))
    : [];
};

const ticket = (title: string, more: Record<string, unknown> = {}) => ({
  title,
  desc: `Make ${title}`,
  files: "src/a.ts",
  try: ["By eye in the window: run it"],
  ...more,
});
function ticketsFile(root: string, stations: unknown[]): string {
  const f = join(root, "tickets.json");
  writeFileSync(f, JSON.stringify({ stations }));
  return f;
}
const station = (title: string, ...tickets: unknown[]) => ({
  title,
  ships: [{ title: `${title} ship`, tickets }],
});

test("a small ask makes a Space Station with an Intake Ship and one grill Task, not a bare Task", async () => {
  const { name, root } = project();
  const r = await ask("fix the typo on the About page", "--project", name);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  expect(only(root, "epic").title).toBe("Ad hoc");
  const st = only(root, "feature");
  expect(st.title).toBe("fix the typo on the About page");
  const ship = only(root, "sprint");
  expect(ship).toMatchObject({ title: "Intake", parent: st.id });
  const task = only(root, "task");
  expect(task).toMatchObject({
    parent: ship.id,
    status: "todo",
    title: "Grill, spec and tickets: fix the typo on the About page",
  });
  expect(r.out.at(-1)).toBe(`added ${task.id}`);
});

test("a new goal makes a Planet with an Intake Ship", async () => {
  const { name, root } = project();
  const r = await ask(
    "build a billing system",
    "--new-planet",
    "--project",
    name,
  );
  expect(r.code).toBe(0);
  expect(only(root, "epic").title).toBe("build a billing system");
  expect(only(root, "sprint").title).toBe("Intake");
  expect(only(root, "task").parent).toBe(only(root, "sprint").id);
});

test("two small asks share the Ad hoc Planet; --under names another by id or title", async () => {
  const { name, root } = project();
  await ask("one", "--project", name);
  await ask("two", "--project", name);
  expect(items(root, "epic")).toHaveLength(1);
  expect(items(root, "feature").map((i) => i.title)).toEqual(["one", "two"]);
  await ask("a goal", "--new-planet", "--project", name);
  const goal = items(root, "epic")[1] as PlanItem;
  expect(
    (await ask("three", "--under", "A Goal", "--project", name)).code,
  ).toBe(0);
  expect((await ask("four", "--under", goal.id, "--project", name)).code).toBe(
    0,
  );
  expect(
    items(root, "feature")
      .filter((i) => i.parent === goal.id)
      .map((i) => i.title),
  ).toEqual(["Intake", "three", "four"]);
  const no = await ask("five", "--under", "Nowhere", "--project", name);
  expect(no.code).toBe(1);
  expect(no.err[0]).toContain('no Planet "Nowhere"');
});

test("the ask is kept exactly as given, on the Task and in the ledger, and the Orchestrator is told", async () => {
  const { name, root } = project();
  const words =
    '  Fix teh "About" page\n\n  - keep `this`,\tand  the spaces  \n';
  const before = wakes().length;
  await ask(words, "--project", name);
  const task = only(root, "task");
  expect(task.desc).toContain(words);
  expect(task.detail?.ask).toBe(words);
  expect(items(root, "feature")[0]?.title).toBe('Fix teh "About" page');
  const rec = readLedger(ledgerPath(root)).records.find(
    (x) => x.kind === "ask.recorded",
  );
  expect(rec).toMatchObject({
    actor: "owner",
    data: { ask: words, task: task.id },
  });
  const told = wakes();
  expect(told).toHaveLength(before + 1);
  expect(told.some((w) => w.includes(task.id) && w.includes(name))).toBe(true);
});

test("the grill Task's brief shows the grill, spec and tickets stages and where they are written", async () => {
  const { name, root } = project();
  await ask(
    "build a small wiki for the team",
    "--new-planet",
    "--project",
    name,
  );
  const task = only(root, "task");
  const r = await lines((io) =>
    runBriefCommand(["render", "--task", task.id, "--root", root], {
      ...io,
      fleetHome,
      sitrep: async () => ({ starSector: null, skipped: "none", quiet: true }),
    }),
  );
  expect(r.code).toBe(0);
  const text = r.out.join("\n");
  for (const words of [
    "1. Grill: run grill-with-docs",
    "2. Spec:",
    "3. Tickets:",
    "build a small wiki for the team",
    '"no open questions"',
    ".scratch/build-a-small-wiki-for-the-team/spec.md",
    `fleetctl report done "what you delivered"`,
  ])
    expect(text).toContain(words);
  expect(text).not.toContain("Scan of the Species");
});

test("two asks of the same words get folders of their own", async () => {
  const { name, root } = project();
  await ask("tidy up", "--project", name);
  await ask("tidy up", "--project", name);
  expect(items(root, "task").map((i) => i.detail?.ask_folder)).toEqual([
    ".scratch/tidy-up",
    ".scratch/tidy-up-2",
  ]);
});

test("bug add makes the same Intake Ship under the Bugs Planet", async () => {
  const { name, root } = project();
  const r = await lines((io) =>
    runBugCommand(
      [
        "add",
        "--project",
        name,
        "--title",
        "Save does nothing",
        "--happens",
        "Nothing",
        "--should",
        "It saves",
      ],
      { ...io, here: "mac", roots: () => [{ name, path: root }] },
    ),
  );
  expect(r.err).toEqual([]);
  expect(only(root, "epic").title).toBe("Bugs");
  expect(only(root, "sprint").title).toBe("Intake");
  expect(only(root, "task").title).toBe(
    "Grill, spec and tickets: Fix bug B1: Save does nothing",
  );
});

test("the tickets of a grill become build Tasks no start takes before the owner's go", async () => {
  const { name, root } = project();
  await ask("build a billing system", "--new-planet", "--project", name);
  const intake = only(root, "task");
  const f = ticketsFile(root, [
    station(
      "Invoices",
      ticket("the invoice"),
      ticket("its page", { after: [1], items: ["Draw it"] }),
    ),
    station("Payments", ticket("the payment", { priority: "high" })),
  ]);
  const r = await plan(root, "tickets", intake.id, "--file", f);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const p = requirePlan(root);
  // The Intake's own Space Station is the first of the build.
  expect(items(root, "feature").map((i) => i.title)).toEqual([
    "Invoices",
    "Payments",
  ]);
  const built = items(root, "task").filter((i) => i.id !== intake.id);
  expect(built.map((i) => i.status)).toEqual(["backlog", "backlog", "backlog"]);
  expect(built[1]?.after).toEqual([intake.id, built[0]?.id as string]);
  expect(built[2]?.priority).toBe("high");
  expect(built[0]?.desc).toContain("Try it:\n1. By eye in the window: run it");
  expect(built[0]?.desc).toContain("Files: src/a.ts");
  expect(items(root, "item").map((i) => i.title)).toEqual(["Draw it"]);
  for (const t of built)
    expect(
      startRefusal(root, p, t, { kind: "build", readOnly: false }),
    ).toContain("waits for the owner's go");
  // The Intake itself is never held.
  expect(
    startRefusal(root, p, intake, { kind: "build", readOnly: false }),
  ).toBeUndefined();

  const go = await lines((io) =>
    runPlanCommand("task", ["authorize", built[0]?.parent as string], {
      ...io,
      cwd: root,
      callerRole: async () => undefined,
    }),
  );
  expect(go.err).toEqual([]);
  const after = requirePlan(root);
  const why = startRefusal(
    root,
    after,
    findItem(after, built[0]?.id as string),
    {
      kind: "build",
      readOnly: false,
    },
  );
  expect(why ?? "").not.toContain("owner's go");
  expect(
    startRefusal(root, after, findItem(after, built[2]?.id as string), {
      kind: "build",
      readOnly: false,
    }),
  ).toContain("owner's go");
});

test("a Task that comes from no ask starts as before", async () => {
  const { root } = project();
  // Accepted build work, so nothing but an ask's hold could stop the next Task.
  const { emptyPlan } = await import("../src/plan-command.ts");
  const first = await addItem(
    root,
    { level: "task", title: "Old work", status: "done" },
    { defaultSprint: true, newPlan: emptyPlan("x") },
  );
  const next = await addItem(root, {
    level: "task",
    title: "More work",
    parent: first.parent as string,
  });
  expect(
    startRefusal(root, requirePlan(root), next, {
      kind: "build",
      readOnly: false,
    }),
  ).toBeUndefined();
});

test("at most 5 Space Stations in a new goal and one in a small ask; a refused file changes nothing", async () => {
  const { name, root } = project();
  await ask("a goal", "--new-planet", "--project", name);
  await ask("a small thing", "--project", name);
  const [goal, small] = items(root, "task") as [PlanItem, PlanItem];
  const before = readFileSync(
    join(root, ".fleet", "ledger", "plan.json"),
    "utf8",
  );
  const many = (k: number) =>
    ticketsFile(
      root,
      Array.from({ length: k }, (_, i) => station(`S${i}`, ticket("t"))),
    );
  const six = await plan(root, "tickets", goal.id, "--file", many(6));
  expect(six.code).toBe(1);
  expect(six.err[0]).toContain("at most 5");
  const two = await plan(root, "tickets", small.id, "--file", many(2));
  expect(two.err[0]).toContain("this ask is one Space Station");
  const bad = await plan(
    root,
    "tickets",
    goal.id,
    "--file",
    ticketsFile(root, [station("S", ticket("t", { after: [1], try: [] }))]),
  );
  expect(bad.err[0]).toContain("tickets[0].after");
  expect(bad.err[0]).toContain("tickets[0].try");
  expect(
    readFileSync(join(root, ".fleet", "ledger", "plan.json"), "utf8"),
  ).toBe(before);

  expect((await plan(root, "tickets", goal.id, "--file", many(5))).code).toBe(
    0,
  );
  expect(items(root, "feature").filter((i) => i.parent === "P1")).toHaveLength(
    5,
  );
  const again = await plan(root, "tickets", goal.id, "--file", many(1));
  expect(again.err[0]).toContain("has its tickets already");
});

test("a small ask's tickets go in its own Space Station, and only a grill's Task takes tickets", async () => {
  const { name, root } = project();
  await ask("typo", "--project", name);
  const intake = only(root, "task");
  const st = only(root, "feature");
  await plan(
    root,
    "tickets",
    intake.id,
    "--file",
    ticketsFile(root, [station("Fix", ticket("the typo"))]),
  );
  expect(only(root, "feature")).toEqual({
    ...st,
    status: only(root, "feature").status,
  });
  const built = items(root, "task")[1] as PlanItem;
  expect(items(root, "sprint").map((i) => [i.parent, i.title])).toEqual([
    [st.id, "Intake"],
    [st.id, "Fix ship"],
  ]);
  const no = await plan(root, "tickets", built.id, "--nothing", "x");
  expect(no.err[0]).toContain("is not an Intake Task");
});

test("in a new project the Ad hoc Planet's name is no gap for an ask's Task", async () => {
  const { name, root } = project();
  await ask("typo", "--project", name);
  await plan(
    root,
    "tickets",
    only(root, "task").id,
    "--file",
    ticketsFile(root, [station("Fix", ticket("it", { items: ["a step"] }))]),
  );
  const built = items(root, "task")[1] as PlanItem;
  const free = { ...built, authorized: { at: new Date().toISOString() } };
  const why = startRefusal(root, requirePlan(root), free, {
    kind: "build",
    readOnly: false,
  });
  expect(why).toContain("no spec the owner approved");
  expect(why).not.toContain("name of its own");
});

test("an Intake is reported done only when the spec it names is there", async () => {
  const { name, root } = project();
  await ask("typo", "--project", name);
  const id = only(root, "task").id;
  const berth = join(base, `cmd-${id}`);
  git(root, "worktree", "add", "-q", "-b", `fleet/cmd/${id}`, berth);
  const done = () => report({ state: "done", line: "x" }, { cwd: berth });
  await expect(done()).rejects.toThrow(
    "write the spec at .scratch/typo/spec.md",
  );
  mkdirSync(join(berth, ".scratch", "typo"), { recursive: true });
  writeFileSync(join(berth, ".scratch", "typo", "spec.md"), "# Spec\n");
  await done();
  // A path that leaves .scratch names no spec, so a file there does not pass for one.
  writeFileSync(join(berth, "spec.md"), "# Not it\n");
  const desc = only(root, "task").desc.replaceAll(
    ".scratch/typo/spec.md",
    ".scratch/typo/../../spec.md",
  );
  await setItem(root, id, { desc });
  await expect(done()).rejects.toThrow();
});

test("fleetctl ask stays an agent's approval request with its own options or from an agent", () => {
  const at = { cwd: base, env: {} };
  expect(isApprovalAsk(["Publish?"], at)).toBe(false);
  expect(isApprovalAsk(["Publish?", "--new-planet"], at)).toBe(false);
  expect(isApprovalAsk(["Publish?", "--from", "alice"], at)).toBe(true);
  expect(isApprovalAsk(["Publish?", "--task=T1"], at)).toBe(true);
  expect(
    isApprovalAsk(["Publish?"], { cwd: base, env: { FLEET_AGENT: "bob" } }),
  ).toBe(true);
  expect(
    isApprovalAsk(["Build it"], {
      cwd: base,
      env: { FLEET_AGENT: "first-mate" },
    }),
  ).toBe(false);
  expect(
    isApprovalAsk(["Publish?", "--json"], {
      cwd: base,
      env: { FLEET_COMMANDER_TASK: "T1" },
    }),
  ).toBe(true);
});

test("the command line: --json, and what it refuses", async () => {
  const { name, root } = project();
  const out: string[] = [];
  const err: string[] = [];
  const cli = (...a: string[]) =>
    main(
      a,
      (l) => out.push(l),
      (l) => err.push(l),
    );
  expect(await cli("ask", "a thing", "--project", name, "--json")).toBe(0);
  expect(JSON.parse(out[0] as string)).toMatchObject({
    project: name,
    ask: "a thing",
    task: only(root, "task").id,
  });
  for (const [args, words] of [
    [["a", "b", "--project", name], "one pair of quotes"],
    [["a", "--project", "nope"], "no project nope"],
    [["a", "--new-planet", "--under", "P1"], "not both"],
    [["  ", "--project", name], "needs words"],
    [["a", "--frob"], "unknown option --frob"],
  ] as const) {
    err.length = 0;
    expect(await cli("ask", ...args)).toBe(1);
    expect(err.join("\n")).toContain(words);
  }
  expect(items(root, "task")).toHaveLength(1);
});
