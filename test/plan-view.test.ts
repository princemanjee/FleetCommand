import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import type { PlanItem } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const p = { platform: process.platform as Platform };
const repoRoot = joinPath(p, import.meta.dir, "..");
const cli = joinPath(p, repoRoot, "src", "cli.ts");
const modelFile = joinPath(p, repoRoot, "mods", "fleet-view", "planmodel.js");
const viewFile = joinPath(p, repoRoot, "mods", "fleet-view", "planview.js");
// This plan's own tree when the repository carries one, else the sample plan with the five levels.
const planFile = existsSync(joinPath(p, repoRoot, "plan-tree.json"))
  ? joinPath(p, repoRoot, "plan-tree.json")
  : joinPath(p, import.meta.dir, "fixtures", "plan-sample.json");

interface Model {
  names: Record<string, string>;
  levelCount: Record<string, number>;
  counts: Map<string, { total: number; done: number; percent: number }>;
  items: PlanItem[];
}
interface PlanModel {
  buildPlanModel: (items: unknown, labels: unknown) => Model;
  labelsFromExport: (text: string) => Record<string, string>;
  levelNames: (labels: unknown) => Record<string, string>;
  treeRows: (m: Model, open: Set<string>) => { item: PlanItem }[];
  summaryLine: (m: Model) => string;
  boardColumns: (
    m: Model,
    scope?: string | null,
  ) => { status: string; tasks: PlanItem[] }[];
  waitingOn: (m: Model, t: PlanItem) => string[];
  planListCall: (root?: string) => [string[], Record<string, unknown>];
  chatCall: (
    t: string,
    text: string,
    root?: string,
  ) => [string[], Record<string, unknown>];
  mergeCall: (t: string, root?: string) => [string[], Record<string, unknown>];
  berthOf: (rows: unknown, task: string) => { path: string } | null;
  berthDiffCall: (
    t: string,
    root?: string,
  ) => [string[], Record<string, unknown>];
  terminalOf: (
    rows: unknown,
    task: string,
    berth?: { path: string } | null,
  ) => { address: string } | null;
}
const lib = (await import(pathToFileURL(modelFile).href)) as PlanModel;

const base = realpathSync(
  mkdtempSync(joinPath(p, tmpdir(), "fleetctl-planview-")),
);
afterAll(() => rmSync(base, { recursive: true, force: true }));

function fleetctl(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function importedRepo(): string {
  const dir = joinPath(p, base, "repo");
  mkdirSync(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  commission(dir, { fleetHome: joinPath(p, base, "fleet-home") });
  fleetctl(dir, "plan", "import", planFile);
  return dir;
}

describe("plan screen model against fleetctl plan ls --json", () => {
  const dir = importedRepo();
  const rows = JSON.parse(fleetctl(dir, "plan", "ls", "--json")) as PlanItem[];
  const exported = fleetctl(dir, "plan", "export");
  const model = lib.buildPlanModel(rows, lib.labelsFromExport(exported));

  test("plan ls prints what plan list prints", () => {
    expect(fleetctl(dir, "plan", "ls")).toBe(fleetctl(dir, "plan", "list"));
  });

  test("the level names are the plan's own labels", () => {
    const labels = JSON.parse(readFileSync(planFile, "utf8")).labels;
    expect(model.names).toEqual(lib.levelNames(labels));
    // A plan with the fleet's own names is read in the owner's words (task P30.SS1.SH1.T62).
    expect(labels.epic).toBe("Planet");
    expect(model.names.epic).toBe("Planet");
    expect(lib.levelNames({ epic: "World" }).epic).toBe("World");
    expect(lib.levelNames(null).sprint).toBe("Ship");
  });

  test("every Planet, Space Station and Ship is on screen with its own counts", () => {
    const open = new Set(rows.map((r) => r.id));
    const shown = lib.treeRows(model, open).map((r) => r.item.id);
    expect(shown.sort()).toEqual(rows.map((r) => r.id).sort());
    for (const level of ["epic", "feature", "sprint"]) {
      const ofLevel = rows.filter((r) => r.level === level);
      expect(model.levelCount[level as string]).toBe(ofLevel.length);
      for (const item of ofLevel) {
        const below = rows.filter(
          (r) => r.level === "task" && r.id.startsWith(`${item.id}.`),
        );
        const c = model.counts.get(item.id);
        expect(c?.total).toBe(below.length);
        expect(c?.done).toBe(below.filter((r) => r.status === "done").length);
      }
    }
    expect(model.levelCount.task).toBe(
      rows.filter((r) => r.level === "task").length,
    );
    expect(lib.summaryLine(model)).toContain(`${model.levelCount.epic} Planet`);
  });

  test("the board holds every task once, in its status column", () => {
    const cols = lib.boardColumns(model);
    const tasks = rows.filter((r) => r.level === "task");
    expect(cols.flatMap((c) => c.tasks).length).toBe(tasks.length);
    for (const c of cols)
      for (const t of c.tasks) expect(String(t.status)).toBe(c.status);
    const ship = rows.find((r) => r.level === "sprint") as PlanItem;
    const scoped = lib.boardColumns(model, ship.id).flatMap((c) => c.tasks);
    expect(scoped.length).toBe(model.counts.get(ship.id)?.total ?? -1);
  });

  test("a task waits while a task it comes after is not done", () => {
    const m = lib.buildPlanModel(
      [
        { id: "a", level: "task", parent: null, title: "A", status: "doing" },
        {
          id: "b",
          level: "task",
          parent: null,
          title: "B",
          status: "todo",
          after: ["a"],
        },
      ],
      null,
    );
    expect(lib.waitingOn(m, m.items[1] as PlanItem)).toEqual(["a"]);
  });
});

describe("plan screen engine calls", () => {
  test("every call is an argument list for fleetctl, never a shell line", () => {
    expect(lib.planListCall("/r")).toEqual([
      ["plan", "ls"],
      { json: true, root: "/r" },
    ]);
    expect(lib.chatCall("T1", "hello there", "/r")[0]).toEqual([
      "inbox",
      "send",
      "T1",
      "hello there",
      "--from",
      "admiral",
    ]);
    expect(lib.mergeCall("T1")[0]).toEqual(["ship", "merge", "T1"]);
  });

  test("diff and terminal find the task's berth and terminal", () => {
    const berth = lib.berthOf([{ task: "T1", path: "C:\\x\\cmd-T1" }], "T1");
    expect(berth?.path).toBe("C:\\x\\cmd-T1");
    // The diff is fleetctl's, on the spacedock's own machine (a PC task from the Mac; P1.SS2.SH1.T13).
    expect(lib.berthDiffCall("T1", "W:\\r")).toEqual([
      ["berth", "diff", "T1"],
      { repo: "W:\\r" },
    ]);
    expect(lib.berthDiffCall("T1")).toEqual([["berth", "diff", "T1"], {}]);
    const rows = [
      { address: "a1", name: "other", cwd: "/w/other" },
      { address: "a2", name: "x", cwd: "c:/x/cmd-T1/" },
    ];
    expect(lib.terminalOf(rows, "T1", berth)?.address).toBe("a2");
    expect(lib.terminalOf(rows, "other", null)?.address).toBe("a1");
  });

  test("the screen module is wired into the project tabs", () => {
    expect(existsSync(viewFile)).toBe(true);
    const ws = readFileSync(
      joinPath(p, repoRoot, "mods", "fleet-view", "workspace.js"),
      "utf8",
    );
    expect(ws).toContain('case "plan": return planTab(');
  });
});
