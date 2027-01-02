// The run line of a project's card (task P34.SS9.SH1.T1). The mod's fleetctl calls run the real `fleetctl project
// runs` and `go-on` in this process, against a throwaway fleet home and project folder.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { defineWorkflow, startRun } from "../src/project-runs.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mock: Any = await import("./herdr-mod-mock.ts");
const line: Any = await import(
  new URL("../mods/fleet-view/projectrunline.js", import.meta.url).href
);
const restore = mock.keepModState();
afterAll(restore);

const theme = new Proxy({}, { get: () => "#000000" });
const row = { name: "Demo", key: "local:/x/demo" };

let root: string;
let before: string | undefined;
let pushPasses: boolean;
/** Steps that wait until released, by name. */
let held: Map<string, () => void>;
let holding: Set<string>;
let spawned: Promise<unknown>[];
let timers: ((cx: Any) => void)[];
let notified: number;

const cx: Any = {
  spawn: (f: (cx: Any) => Promise<unknown>) => spawned.push(f(cx)),
  notify: () => notified++,
  stop_propagation: () => {},
  timer: { after: (_ms: number, f: (cx: Any) => void) => timers.push(f) },
};

const step = (name: string) => async () => {
  if (holding.has(name)) await new Promise<void>((go) => held.set(name, go));
  if (name === "push" && !pushPasses)
    throw new Error("no network for the push");
  return `${name} done`;
};

beforeEach(() => {
  before = process.env.FLEET_HOME;
  root = mkdtempSync(join(tmpdir(), "fleetctl-runline-"));
  process.env.FLEET_HOME = join(root, "home");
  mkdirSync(join(root, "demo"));
  pushPasses = false;
  held = new Map();
  holding = new Set();
  spawned = [];
  timers = [];
  notified = 0;
  defineWorkflow(
    "sample",
    ["folder", "push", "register"].map((name) => ({ name, run: step(name) })),
  );
  mock.setRecordElements(true);
  mock.setExecHandler(async (_command: string, args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  });
  line.resetRunLines();
});

afterEach(() => {
  mock.setRecordElements(false);
  process.env.FLEET_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

const start = () =>
  startRun({
    workflow: "sample",
    project: "demo",
    projectPath: join(root, "demo"),
  });

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const kids = (el: Any): Any[] =>
  ops(el).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? a[0] : [],
  );
const all = (el: Any): Any[] => [el, ...kids(el).flatMap(all)];
const byId = (el: Any, end: string): Any =>
  all(el).find((e) => String(arg(e, "id") ?? "").endsWith(end));
const text = (el: Any): string =>
  typeof el === "string" ? el : kids(el).map(text).join(" ");

/** Draws the card's line after the reads it started have ended. */
async function draw(): Promise<Any> {
  line.runLineState().at = 0;
  line.projectRunLine(null, theme, row, cx);
  await Promise.all(spawned.splice(0));
  return line.projectRunLine(null, theme, row, cx);
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(5);
  expect(what()).toBe(true);
};

describe("the run line on a card", () => {
  test("a run that is going says its workflow and step 1 of 3", async () => {
    holding.add("folder");
    const run = start();
    await until(() => held.has("folder"));
    const el = await draw();
    expect(text(byId(el, "-run-step"))).toBe(
      "sample · step 1 of 3 · since just now",
    );
    expect(byId(el, "-run-go")).toBeUndefined();
    holding.clear();
    pushPasses = true;
    held.get("folder")?.();
    await run;
    expect(await draw()).toBeNull();
  });

  test("a stopped step says why and has Go on; Go on takes it to step 3, then the line goes", async () => {
    await start();
    let el = await draw();
    expect(text(byId(el, "-run-step"))).toBe(
      "sample · step 2 of 3 · stopped just now",
    );
    expect(text(byId(el, "-run-why"))).toBe(
      "The push step stopped: no network for the push",
    );

    pushPasses = true;
    holding.add("register");
    arg(byId(el, "-run-go"), "on_click")({}, cx);
    const going = spawned.splice(0);
    await until(() => held.has("register"));
    el = await draw();
    expect(text(byId(el, "-run-step"))).toBe(
      "sample · step 3 of 3 · since just now",
    );
    expect(byId(el, "-run-why")).toBeUndefined();

    held.get("register")?.();
    await Promise.all(going);
    expect(line.projectRunLine(null, theme, row, cx)).toBeNull();
  });

  test("Go on that stops again shows the new reason and the button once more", async () => {
    await start();
    const el = await draw();
    arg(byId(el, "-run-go"), "on_click")({}, cx);
    await Promise.all(spawned.splice(0));
    const after = line.projectRunLine(null, theme, row, cx);
    expect(text(byId(after, "-run-why"))).toContain("no network");
    expect(byId(after, "-run-go")).toBeDefined();
    expect(byId(after, "-run-failed")).toBeUndefined();
  });

  test("a project with no run has no line", async () => {
    expect(await draw()).toBeNull();
  });
});

describe("a project with no card yet", () => {
  test("a run that makes a project has a card of its own until the project is listed", async () => {
    defineWorkflow(
      "new",
      ["folder", "github"].map((name) => ({ name, run: step(name) })),
    );
    holding.add("folder");
    const run = startRun({
      workflow: "new",
      project: "Fresh",
      projectPath: join(root, "Fresh"),
    });
    await until(() => held.has("folder"));
    await draw();
    const [el] = line.runOnlyCards(null, theme, [row], cx);
    expect(text(el)).toContain("Fresh");
    expect(text(el)).toContain("New");
    expect(text(byId(el, "-run-step"))).toBe(
      "New project · step 1 of 2 · since just now",
    );
    expect(line.runOnlyCards(null, theme, [{ name: "fresh" }], cx)).toEqual([]);
    held.get("folder")?.();
    await run;
  });

  test("the Projects page draws that card, and not its 'no projects' card beside it", async () => {
    const page: Any = await import(
      new URL("../mods/fleet-view/projectsview.js", import.meta.url).href
    );
    defineWorkflow("new", [{ name: "folder", run: step("folder") }]);
    holding.add("folder");
    const run = startRun({
      workflow: "new",
      project: "Fresh",
      projectPath: join(root, "Fresh"),
    });
    await until(() => held.has("folder"));
    await draw();
    const counts = { total: 0, admiral: 0, asks: 0, working: 0 };
    const p = page.projectsPage();
    const was = { rows: p.rows, counts: p.counts, at: p.at, errors: p.errors };
    Object.assign(p, { rows: [], counts, at: Date.now(), errors: [] });
    const el = page.projectsView(
      null,
      theme,
      // The page's own reads are not this test's.
      { ...cx, spawn: () => {} },
    );
    Object.assign(p, was);
    expect(byId(el, "mp-pj-run-fresh")).toBeDefined();
    expect(byId(el, "mp-pj-none")).toBeUndefined();
    held.get("folder")?.();
    await run;
  });
});

describe("which run a card shows", () => {
  const run = (workflow: string, createdAt: string, state: string) => ({
    id: `${workflow}-${createdAt}`,
    project: "Demo",
    workflow,
    createdAt,
    state,
  });
  const shown = (...runs: unknown[]) =>
    line.shownRuns(runs).get("demo")?.id ?? null;

  test("a later run of a workflow that is done hides its older stopped one", () => {
    expect(
      shown(run("new", "1", "stopped"), run("new", "2", "done")),
    ).toBeNull();
  });
  test("the scan inside a registration is not shown in its place", () => {
    expect(
      shown(run("register", "1", "running"), run("scan", "2", "running")),
    ).toBe("register-1");
  });
});
