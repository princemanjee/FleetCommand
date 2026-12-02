// Ticket 12 (review fixes d33728a, D20): an agent started from FleetView with no Task (the first chat
// message, the New Agent form) first gets a Task in the Spacedock's standing Ad hoc Ship, titled with the
// message's first line and described by the whole message, and is then put on it with `fleetctl dispatch`.
// No terminal is ever opened on the main checkout.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type ExecResult, runCalls, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string) => import(pathToFileURL(joinPath(p, modDir, f)).href);

const calls: string[][] = [];
let addAnswer: ExecResult = {
  code: 0,
  stdout: "added P2.SS1.SH1.T1\n",
  stderr: "",
};
beforeEach(() => {
  calls.length = 0;
  runCalls.length = 0;
  addAnswer = { code: 0, stdout: "added P2.SS1.SH1.T1\n", stderr: "" };
  setExecHandler(
    async (_command, args) => {
      const a = args ?? [];
      calls.push(a);
      if (a.includes("task") && a.includes("add")) return addAnswer;
      return { code: 0, stdout: "{}", stderr: "" } as ExecResult;
    },
    { raw: true },
  );
});

const root = joinPath(p, "work", "demo");
const project = () => ({
  slug: "local:demo",
  name: "demo",
  fleet: "local",
  path: root,
  agents: [],
  tasks: [],
});

async function settle(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (calls.some((a) => a.includes("dispatch"))) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}
const opensTerminal = () =>
  runCalls.filter((c) => c.name === "tab.new" || c.name === "space.new");
const flag = (a: string[], f: string) => a[a.indexOf(`--${f}`) + 1];

describe("an agent started with no Task gets one in the Ad hoc Ship, then dispatch", () => {
  it("the first chat message becomes an Ad hoc Task that is then dispatched", async () => {
    const lib = await load("lib.js");
    const message = "Make the header blue\n\nUse the brand colour.";
    expect(
      lib.startAgent(project(), { name: "ann", app: "codex" }, message),
    ).toBe(true);
    await settle();
    const add = calls.find((a) => a.includes("add")) ?? [];
    expect(add.slice(add.indexOf("task"), add.indexOf("task") + 2)).toEqual([
      "task",
      "add",
    ]);
    expect(add).toContain("--adhoc");
    expect(flag(add, "title")).toBe("Make the header blue");
    expect(flag(add, "desc")).toBe(message);
    expect(flag(add, "root")).toBe(root);
    expect(add).not.toContain("--parent");
    const iAdd = calls.indexOf(add);
    const d = calls.findIndex((a) => a.includes("dispatch"));
    expect(d).toBeGreaterThan(iAdd);
    const disp = calls[d] ?? [];
    expect(disp[disp.indexOf("dispatch") + 1]).toBe("P2.SS1.SH1.T1");
    expect(flag(disp, "root")).toBe(root);
    expect(flag(disp, "class")).toBe("codex");
    expect(opensTerminal()).toEqual([]);
  });

  it("the New Agent form's goal is the message", async () => {
    const lib = await load("lib.js");
    lib.startAgent(
      project(),
      { name: "bob" },
      "  \nWrite the tests\nfor the parser",
    );
    await settle();
    const add = calls.find((a) => a.includes("add")) ?? [];
    expect(flag(add, "title")).toBe("Write the tests");
    expect(flag(add, "desc")).toBe("  \nWrite the tests\nfor the parser");
    expect(calls.some((a) => a.includes("dispatch"))).toBe(true);
    expect(opensTerminal()).toEqual([]);
  });

  it("a Start with no Task and no message uses the agent's own instructions", async () => {
    const lib = await load("lib.js");
    lib.startAgent(project(), {
      name: "qa",
      prompt: "Review every change for bugs.",
    });
    await settle();
    const add = calls.find((a) => a.includes("add")) ?? [];
    expect(flag(add, "desc")).toBe("Review every change for bugs.");
    expect(calls.some((a) => a.includes("dispatch"))).toBe(true);
    expect(opensTerminal()).toEqual([]);
  });

  it("with nothing to say, nothing is added, dispatched or opened", async () => {
    const lib = await load("lib.js");
    expect(lib.startAgent(project(), { name: "zed" })).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(opensTerminal()).toEqual([]);
  });

  it("the Ad hoc Task is the agent's, so a restart reuses it: one Ad hoc Task", async () => {
    const lib = await load("lib.js");
    const agent = { name: "ann", prompt: "Review every change for bugs." };
    lib.startAgent(project(), agent);
    await settle();
    const add = calls.find((a) => a.includes("add")) ?? [];
    expect(flag(add, "assignee")).toBe("ann");
    // The next snapshot reads the plan's assignee as the task's agent (as projectOf does).
    const after = {
      ...project(),
      tasks: [
        {
          id: "P2.SS1.SH1.T1",
          title: "Review every change for bugs.",
          status: "doing",
          agent: "ann",
        },
      ],
    };
    calls.length = 0;
    lib.startAgent(after, agent);
    await settle();
    expect(calls.filter((a) => a.includes("add"))).toEqual([]);
    const disp = calls.find((a) => a.includes("dispatch")) ?? [];
    expect(disp[disp.indexOf("dispatch") + 1]).toBe("P2.SS1.SH1.T1");
  });

  // P9.SS2.SH3.T7: once the dispatched Task's Berth is in use, the plan view shows its agent as
  // "Commander"; a restart of the agent must still find its open Ad hoc Task and not add a second one.
  it("start, dispatch, restart while its Berth is in use: one Ad hoc Task", async () => {
    const lib = await load("lib.js");
    const agent = { name: "ann", prompt: "Review every change for bugs." };
    expect(lib.startAgent(project(), agent)).toBe(true);
    await settle();
    expect(calls.filter((a) => a.includes("add")).length).toBe(1);
    const id = "P2.SS1.SH1.T1";
    // The next snapshot, built the way FleetView builds it from the plan and the Berths.
    const plan = [
      { id: "P2", level: "epic", title: "Ad hoc", status: "doing" },
      {
        id: "P2.SS1",
        level: "feature",
        parent: "P2",
        title: "Ad hoc",
        status: "doing",
      },
      {
        id: "P2.SS1.SH1",
        level: "sprint",
        parent: "P2.SS1",
        title: "Ad hoc",
        status: "doing",
      },
      {
        id,
        level: "task",
        parent: "P2.SS1.SH1",
        title: agent.prompt,
        desc: agent.prompt,
        status: "doing",
        assignee: "ann",
      },
    ];
    const tasks = lib.buildPlanView(plan, {
      berths: [
        { task: id, state: "in-use", branch: `fleet/cmd/${id}`, path: "berth" },
      ],
    }).tasks;
    expect(tasks.find((t: { id: string }) => t.id === id)?.agent).toBe(
      "Commander",
    );
    calls.length = 0;
    expect(lib.startAgent({ ...project(), tasks }, agent)).toBe(true);
    await settle();
    expect(calls.filter((a) => a.includes("add"))).toEqual([]);
    const disp = calls.find((a) => a.includes("dispatch")) ?? [];
    expect(disp[disp.indexOf("dispatch") + 1]).toBe(id);
  });

  it("a finished Ad hoc Task is not reused: a restart with a message adds a new one", async () => {
    const lib = await load("lib.js");
    const tasks = lib.buildPlanView(
      [
        {
          id: "P2.SS1.SH1.T1",
          level: "task",
          title: "Old",
          status: "done",
          assignee: "ann",
        },
      ],
      {
        berths: [
          { task: "P2.SS1.SH1.T1", state: "in-use", branch: "b", path: "p" },
        ],
      },
    ).tasks;
    lib.startAgent({ ...project(), tasks }, { name: "ann" }, "Something new");
    await settle();
    expect(calls.filter((a) => a.includes("add")).length).toBe(1);
  });

  it("when the Task cannot be added, nothing is dispatched or opened", async () => {
    const lib = await load("lib.js");
    addAnswer = { code: 1, stdout: "", stderr: "no plan" };
    lib.startAgent(project(), { name: "ann" }, "Do a thing");
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.some((a) => a.includes("add"))).toBe(true);
    expect(calls.some((a) => a.includes("dispatch"))).toBe(false);
    expect(opensTerminal()).toEqual([]);
  });
});
