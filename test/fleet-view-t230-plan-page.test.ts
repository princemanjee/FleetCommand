// Task P10.SS1.SH1.T230: the Plans page drew "0 Planets · 0 Space Stations · 0 Ships · 0 Tasks" and an empty tree for
// every project on every machine. A project built from the live store's values has planItems [] when the store did not
// send its tasks (the window's first read never finished), and the Plan tab took [] for the whole plan. It must read the
// plan from the project's copy then (`plan ls`), draw its epics down to its tasks with their states, open a task's
// detail on a click, and never let an empty snapshot replace the plan it read.
// The plan is FleetCommand's real one (test/fixtures/livestore/fleetcommand.plan.json, free text scrubbed).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const plan: Mod = await import(
  pathToFileURL(joinPath(p, modDir, "planview.js")).href
);

const fixture = JSON.parse(
  readFileSync(
    joinPath(
      p,
      import.meta.dir,
      "fixtures",
      "livestore",
      "fleetcommand.plan.json",
    ),
    "utf8",
  ),
) as {
  labels: unknown;
  items: Array<{ id: string; level: string; parent?: string }>;
};
const count = (level: string) =>
  fixture.items.filter((x) => x.level === level).length;

// ------------------------------------------------------------ reading a recorded render
const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? [...(a[0] as unknown[])] : [],
  );
const walk = (e: unknown, out: unknown[] = []): unknown[] => {
  if (!e || typeof e === "string" || out.includes(e)) return out;
  out.push(e);
  for (const c of kids(e)) walk(c, out);
  return out;
};
const idOf = (e: unknown) =>
  String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
const words = (e: unknown) =>
  walk(e)
    .flatMap((x) => kids(x).filter((c) => typeof c === "string"))
    .join("\n");
const byId = (e: unknown, id: string) => walk(e).find((x) => idOf(x) === id);

const theme = new Proxy({} as Record<string, string>, { get: () => "#888" });
const spawned: Promise<unknown>[] = [];
const cx = {
  spawn: (fn: (c: unknown) => Promise<unknown>) => {
    spawned.push(fn(cx));
  },
  notify: () => {},
  stop_propagation: () => {},
  timer: { after: () => {} },
};
const settle = async () => {
  while (spawned.length) await spawned.shift();
};

const asked: string[][] = [];
beforeAll(() => {
  setRecordElements(true);
  setExecHandler(
    async (_c, args = []) => {
      const a = args.map(String);
      asked.push(a);
      const has = (w: string) => a.includes(w);
      if (has("plan") && has("ls"))
        return { code: 0, stdout: JSON.stringify(fixture.items), stderr: "" };
      if (has("plan") && has("export"))
        return { code: 0, stdout: JSON.stringify(fixture), stderr: "" };
      return { code: 0, stdout: "[]", stderr: "" };
    },
    { raw: true },
  );
});
afterAll(() => setRecordElements(false));

describe("the Plans page of a project the live store sent no tasks for (task P10.SS1.SH1.T230)", () => {
  // What the live values make of FleetCommand when its tasks did not arrive.
  const project = {
    name: "FleetCommand",
    slug: "local:FleetCommand",
    fleet: "local",
    path: "/work/FleetCommand",
    planItems: [] as unknown[],
  };
  const host = {};

  it("reads the plan from its copy and draws every level with the plan's counts", async () => {
    expect(words(plan.planTab(host, theme, project, cx))).toContain(
      "Reading the plan…",
    );
    await settle();
    expect(asked.some((a) => a.includes("plan") && a.includes("ls"))).toBe(
      true,
    );
    const page = plan.planTab(host, theme, project, cx);
    const text = words(page);
    expect(text).toContain(`${count("epic")} Planets`);
    expect(text).toContain(`${count("task")} Tasks`);
    expect(text).not.toContain("0 Planets · 0");
    // The tree opens on the epics; each is a row with its id and its state's progress.
    const epics = fixture.items.filter((x) => x.level === "epic");
    for (const e of epics) expect(byId(page, `mp-plan-${e.id}`)).toBeTruthy();
    expect(text).toMatch(/\d+\/\d+ done/);
  });

  it("drills down from an epic to its tasks and opens a task's detail on a click", async () => {
    const task = fixture.items.find(
      (x) => x.level === "task" && x.parent && x.id.split(".").length === 4,
    ) as { id: string; level: string; parent?: string };
    const epic = task.id.split(".")[0] as string;
    const click = (id: string) => {
      const row = byId(plan.planTab(host, theme, project, cx), id);
      const onClick = ops(row).find(([n]) => n === "on_click")?.[1][0] as (
        e: unknown,
        c: unknown,
      ) => void;
      expect(onClick).toBeTruthy();
      onClick({}, cx);
    };
    // Open each level on the way down (an epic row was opened by the first draw; a second click scopes the board).
    const chain: string[] = [];
    for (let id: string | undefined = task.parent; id; ) {
      chain.unshift(id);
      id = fixture.items.find((x) => x.id === id)?.parent;
    }
    expect(chain[0]).toBe(epic);
    for (const id of chain.slice(1)) click(`mp-plan-${id}`);
    expect(
      byId(plan.planTab(host, theme, project, cx), `mp-plan-${task.id}`),
    ).toBeTruthy();
    click(`mp-plan-${task.id}`);
    await settle();
    const panel = byId(plan.planTab(host, theme, project, cx), "mp-plan-panel");
    expect(panel).toBeTruthy();
    expect(words(panel)).toContain(task.id);
  });

  it("an empty snapshot later never replaces the plan it read", async () => {
    const again = { ...project, planItems: [] as unknown[] };
    const text = words(plan.planTab(host, theme, again, cx));
    expect(text).toContain(`${count("task")} Tasks`);
  });

  it("a read that throws ends as an error line with Try again, never a tab that loads for ever", async () => {
    setExecHandler(
      async () => {
        throw new Error("fleetctl went away");
      },
      { raw: true },
    );
    const other = { ...project, slug: "local:Other", path: "/work/Other" };
    plan.planTab({}, theme, other, cx);
    const h2 = {};
    plan.planTab(h2, theme, other, cx);
    await settle();
    const text = words(plan.planTab(h2, theme, other, cx));
    expect(text).not.toContain("Reading the plan…");
    expect(text).toContain("Try again");
  });
});

describe("the window reads the tasks of the plan home and this machine only (task P10.SS1.SH1.T230)", () => {
  it("one subject per machine, named as the store's keys name them; none given: every machine", async () => {
    const live: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "livestore.js")).href
    );
    expect(
      live.tasksFilter(["prince-desktop", "macstudios-mac-studio"]),
    ).toEqual([
      "$KV.tasks.prince-desktop.>",
      "$KV.tasks.macstudios-mac-studio.>",
    ]);
    // The plan home is this machine: one subject.
    expect(live.tasksFilter(["mac", "mac"])).toEqual(["$KV.tasks.mac.>"]);
    expect(live.tasksFilter(["my.box", null])).toEqual(["$KV.tasks.my_box.>"]);
    expect(live.tasksFilter(null)).toBeNull();
    expect(live.tasksFilter([])).toBeNull();
  });
});
