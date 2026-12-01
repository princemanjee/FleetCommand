// Ticket 11 (review fixes d33728a): pressing Start on an agent that has a Task runs `fleetctl dispatch <task>`,
// so the agent works in a Berth on its task branch with a brief and a record, never in the main checkout.
import { beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type ExecResult, runCalls, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string) => import(pathToFileURL(joinPath(p, modDir, f)).href);

const calls: string[][] = [];
beforeEach(() => {
  calls.length = 0;
  runCalls.length = 0;
  setExecHandler(
    async (_command, args) => {
      calls.push(args ?? []);
      return { code: 0, stdout: "{}", stderr: "" } as ExecResult;
    },
    { raw: true },
  );
});

const root = joinPath(p, "work", "demo");
const project = (tasks: Array<Record<string, unknown>> = []) => ({
  slug: "local:demo",
  name: "demo",
  fleet: "local",
  path: root,
  agents: [],
  tasks,
});

async function dispatches(): Promise<string[][]> {
  for (let i = 0; i < 100; i++) {
    const d = calls.filter((a) => a.includes("dispatch"));
    if (d.length) return d;
    await new Promise((r) => setTimeout(r, 10));
  }
  return [];
}
const opensTerminal = () =>
  runCalls.filter((c) => c.name === "tab.new" || c.name === "space.new");

describe("Start for an agent with a Task goes through dispatch", () => {
  it("an agent whose current Task is in the plan: `fleetctl dispatch <task> --root <spacedock>`", async () => {
    const lib = await load("lib.js");
    const proj = project([
      { id: "P1.SS1.SH1.T2", title: "Fix it", status: "doing", agent: "ann" },
    ]);
    expect(lib.startAgent(proj, { name: "ann" })).toBe(true);
    const d = await dispatches();
    expect(d).toHaveLength(1);
    const a = d[0] ?? [];
    expect(a.slice(a.indexOf("dispatch"), a.indexOf("dispatch") + 2)).toEqual([
      "dispatch",
      "P1.SS1.SH1.T2",
    ]);
    expect(a[a.indexOf("--root") + 1]).toBe(root);
    expect(opensTerminal()).toEqual([]);
  });

  it("an agent with only a next Task to do dispatches that Task", async () => {
    const lib = await load("lib.js");
    const proj = project([
      { id: "P1.SS1.SH1.T3", title: "Later", status: "todo", agent: "ann" },
    ]);
    lib.startAgent(proj, { name: "ann", app: "codex" });
    const a = (await dispatches())[0] ?? [];
    expect(a).toContain("P1.SS1.SH1.T3");
    // The agent's engine is its Ship Class.
    expect(a[a.indexOf("--class") + 1]).toBe("codex");
    expect(opensTerminal()).toEqual([]);
  });

  it("a Commander that names its Task dispatches it", async () => {
    const lib = await load("lib.js");
    lib.startAgent(project(), {
      name: "cmd-p1.ss1.sh1.t4",
      commander: true,
      task: "P1.SS1.SH1.T4",
    });
    expect((await dispatches())[0]).toContain("P1.SS1.SH1.T4");
    expect(opensTerminal()).toEqual([]);
  });

  it("a Task named by the caller (the task panel's Start) is the one dispatched", async () => {
    const lib = await load("lib.js");
    const proj = project([
      { id: "P1.SS1.SH1.T5", title: "Other", status: "doing", agent: "ann" },
    ]);
    lib.startAgent(proj, { name: "ann" }, "Continue task", {
      task: "P1.SS1.SH1.T6",
    });
    const a = (await dispatches())[0] ?? [];
    expect(a).toContain("P1.SS1.SH1.T6");
    expect(a).not.toContain("P1.SS1.SH1.T5");
    expect(opensTerminal()).toEqual([]);
  });

  it("every caller starts an agent through startAgent; only startAgent opens an agent terminal", () => {
    const files = readdirSync(modDir).filter((f) => f.endsWith(".js"));
    for (const f of files.filter((f) => f !== "lib.js" && f !== "lcars.js")) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(`${f}: ${/run\("(tab|space)\.new"/.test(src)}`).toBe(
        `${f}: false`,
      );
    }
    // The task panel names the Task it starts the agent on.
    const tp = readFileSync(joinPath(p, modDir, "taskpanel.js"), "utf8");
    expect(/startAgent\(p, agent, [^\n]*\{ task: x\.id \}\)/.test(tp)).toBe(
      true,
    );
  });

  it("the recipe no longer says UI starts bypass the Berth", () => {
    const recipe = readFileSync(
      joinPath(p, import.meta.dir, "..", "RECIPE.md"),
      "utf8",
    );
    expect(recipe).not.toContain("rather than through `fleetctl dispatch`");
  });
});
