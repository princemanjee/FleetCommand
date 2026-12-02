// Bug B15: in demo mode the demo spacedock's Plan and Board tabs ran the real fleetctl (plan ls, plan export,
// board) on its made-up folder and showed fleetctl's errors. Both tabs must draw the demo project's tasks and
// epics without running any program.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  setExecHandler,
  setHcHandler,
  resetHcHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const ran: string[][] = [];

beforeAll(() => {
  sharedStore.set("mp.demo", true);
  // Every program the mod would start is caught here and answers with a failure, as fleetctl does on the
  // made-up folder; nothing is run.
  setExecHandler(
    async (command, args) => {
      ran.push([command, ...(args ?? [])]);
      return { code: 1, stdout: "", stderr: "no plan in this repository yet" };
    },
    { raw: true },
  );
  setHcHandler(async (args) => {
    ran.push(["hc", ...args]);
    return { code: 1, stdout: "", stderr: "no plan in this repository yet" };
  });
});

afterAll(() => {
  sharedStore.delete("mp.demo");
  resetHcHandler();
});

describe("demo spacedock Plan and Board tabs (bug B15)", () => {
  it("the Plan tab lays out the demo project's tasks and epics without fleetctl", async () => {
    const { DEMO_PROJECT } = await load("demo.js");
    const { loadPlan } = await load("planview.js");
    const r = await loadPlan(DEMO_PROJECT, {});
    expect(r.error).toBeNull();
    const tasks = DEMO_PROJECT.tasks.filter(
      (x: { kind?: string }) => x.kind !== "epic",
    );
    const items = r.model.items as Array<Record<string, unknown>>;
    const planTasks = items.filter((i) => i.level === "task");
    expect(planTasks.length).toBe(tasks.length);
    expect(planTasks.map((i) => i.title)).toContain("Deploy to staging");
    // each demo epic is a Planet
    const planets = items.filter((i) => i.level === "epic").map((i) => i.title);
    expect(planets).toContain("Deploy telecom v2.4");
    expect(planets).toContain("Move billing to the EU region");
    // a dependency between demo tasks is kept as a plan dependency
    const switchOver = planTasks.find(
      (i) => i.title === "Switch traffic to v2.4",
    );
    expect((switchOver?.after as string[]).length).toBe(2);
    expect(ran).toEqual([]);
  });

  it("the Board tab draws the demo project's tasks without fleetctl", async () => {
    const { DEMO_PROJECT } = await load("demo.js");
    const { boardState } = await load("boardview.js");
    const s = boardState(DEMO_PROJECT, null);
    expect(s.err).toBe("");
    expect(s.board).not.toBeNull();
    const tasks = DEMO_PROJECT.tasks.filter(
      (x: { kind?: string }) => x.kind !== "epic",
    );
    expect(s.board.counts.targets).toBe(tasks.length);
    expect(s.board.counts.doneTargets).toBe(
      tasks.filter((x: { status: string }) => x.status === "done").length,
    );
    expect(
      s.board.planets.map((x: { title: string }) => x.title),
    ).toContain("Deploy telecom v2.4");
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual([]);
  });
});
