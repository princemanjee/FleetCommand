// Ticket 11 (review fixes d33728a): pressing Start on an agent that has a Task runs `fleetctl dispatch <task>`,
// so the agent works in a Berth on its task branch with a brief and a record, never in the main checkout.
import { beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  notifyCalls,
  runCalls,
  setExecHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string) => import(pathToFileURL(joinPath(p, modDir, f)).href);

const calls: string[][] = [];
let inboxAnswer: ExecResult = { code: 0, stdout: "", stderr: "" };
beforeEach(() => {
  calls.length = 0;
  runCalls.length = 0;
  notifyCalls.length = 0;
  inboxAnswer = { code: 0, stdout: "", stderr: "" };
  setExecHandler(
    async (_command, args) => {
      calls.push(args ?? []);
      if ((args ?? []).includes("inbox")) return inboxAnswer;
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

  // Chat, the dashboard and the Mailbox start a loose project's agent with the message just sent:
  // startAgent(p, p.agents[0], text). An agent that already has a Task gets that message in its inbox.
  async function inboxSends(): Promise<string[][]> {
    for (let i = 0; i < 100; i++) {
      const s = calls.filter((a) => a.includes("inbox"));
      if (s.length) return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    return [];
  }
  const loose = () => ({
    ...project([
      { id: "P1.SS1.SH1.T7", title: "Fix it", status: "doing", agent: "ann" },
    ]),
    loose: true,
    agents: [{ name: "ann" }],
  });

  it("a chat message to an agent with a Task is sent to its inbox after the dispatch", async () => {
    const lib = await load("lib.js");
    const p0 = loose();
    expect(lib.startAgent(p0, p0.agents[0], "Make the header blue")).toBe(true);
    const sent = (await inboxSends())[0] ?? [];
    const at = sent.indexOf("inbox");
    expect(sent.slice(at, at + 4)).toEqual([
      "inbox",
      "send",
      "P1.SS1.SH1.T7",
      "Make the header blue",
    ]);
    expect(sent[sent.indexOf("--root") + 1]).toBe(root);
    const d = calls.findIndex((a) => a.includes("dispatch"));
    expect(d).toBeGreaterThan(-1);
    expect(d).toBeLessThan(calls.indexOf(sent));
    expect(opensTerminal()).toEqual([]);
  });

  it("when the inbox cannot take the message, the user is told it was not sent", async () => {
    const lib = await load("lib.js");
    inboxAnswer = { code: 1, stdout: "", stderr: "no such task" };
    const p0 = loose();
    lib.startAgent(p0, p0.agents[0], "Make the header blue");
    await inboxSends();
    for (let i = 0; i < 50 && notifyCalls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    const n = notifyCalls.find((c) => String(c.title).includes("not sent"));
    expect(n?.level).toBe("error");
    expect(String(n?.body)).toContain("no such task");
  });

  it("a plain Start with no message sends nothing to the inbox", async () => {
    const lib = await load("lib.js");
    lib.startAgent(loose(), { name: "ann" });
    await dispatches();
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((a) => a.includes("inbox"))).toBe(false);
  });

  // Task P30.SS2.SH5.T4: a Task with an agent template shows the template's name as its worker, which is no agent
  // card, so the panel drew no Start button and dispatch's refusal could never be seen there.
  it("the task panel starts a Task whose worker is its template, with or without an agent card", async () => {
    const tp = await load("taskpanel.js");
    const x = {
      id: "P1.SS1.SH1.T8",
      title: "Build it",
      status: "backlog",
      agent: "researcher",
    };
    expect(tp.startableAgent(project([x]), x)).toEqual({ name: "researcher" });
    const dana = { name: "dana", app: "claude" };
    const assigned = { ...x, assignee: "dana" };
    expect(
      tp.startableAgent({ ...project(), agents: [dana] }, assigned),
    ).toEqual(dana);
    expect(tp.startableAgent(project(), { ...x, status: "done" })).toBeNull();
    expect(tp.startableAgent(project(), { ...x, agent: "" })).toBeNull();
    tp.startTaskAgent(project([x]), x);
    const a = (await dispatches())[0] ?? [];
    expect(a).toContain("P1.SS1.SH1.T8");
    // No card, so no engine is forced: the template's own class is used.
    expect(a).not.toContain("--class");
  });

  // A notice shows one short line of each, so a refusal for tools that cannot write leads with the template to use.
  it("a refusal for tools that cannot write names the template first and keeps the whole text for the panel", async () => {
    const lib = await load("lib.js");
    const said =
      "fleetctl dispatch: cannot_write: P1.SS1.SH1.T9 must change files and template researcher can only read; use template builder: fleetctl plan set P1.SS1.SH1.T9 --agent builder, then start it again.";
    setExecHandler(
      async (_command, args) =>
        ({
          code: (args ?? []).includes("dispatch") ? 1 : 0,
          stdout: "",
          stderr: said,
        }) as ExecResult,
      { raw: true },
    );
    lib.startAgent(project(), { name: "dana" }, undefined, {
      task: "P1.SS1.SH1.T9",
    });
    for (let i = 0; i < 50 && notifyCalls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(notifyCalls[0]?.title).toBe("Use the builder template");
    expect(String(notifyCalls[0]?.body)).toBe("researcher cannot write files");
    expect(lib.startRefused(project(), "P1.SS1.SH1.T9")).toContain(
      "--agent builder",
    );
    expect(lib.startRefused(project(), "P1.SS1.SH1.T1")).toBe("");
  });

  it("a refused review is not told to use builder", async () => {
    const lib = await load("lib.js");
    setExecHandler(
      async (_command, args) =>
        ({
          code: (args ?? []).includes("dispatch") ? 1 : 0,
          stdout: "",
          stderr:
            'fleetctl dispatch: cannot_write: P1.SS1.SH1.T10 must change files (its Files line names files) and template security-review can only read; if it writes no file, take the Files line out of its description (fleetctl plan set P1.SS1.SH1.T10 --desc "<text>"); if it must write, make a review template that can (fleetctl agent template new)',
        }) as ExecResult,
      { raw: true },
    );
    lib.startAgent(project(), { name: "dana" }, undefined, {
      task: "P1.SS1.SH1.T10",
    });
    for (let i = 0; i < 50 && notifyCalls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(notifyCalls[0]?.title).toBe("security-review cannot write files");
    expect(notifyCalls[0]?.body).toBe("Way out: the Terminal tab");
  });

  it("the panel's Start agent names no kind; Start as build sends --kind build", async () => {
    const tp = await load("taskpanel.js");
    const x = {
      id: "P1.SS1.SH1.T11",
      title: "Build it",
      status: "backlog",
      agent: "researcher",
    };
    tp.startTaskAgent(project([x]), x);
    expect((await dispatches())[0]).not.toContain("--kind");
    calls.length = 0;
    tp.startTaskAgent(project([x]), x, "build");
    const a = (await dispatches())[0] ?? [];
    expect(a[a.indexOf("--kind") + 1]).toBe("build");
  });

  it("the panel's two buttons are wired so: Start agent with no kind, Start as build with build", () => {
    const tp = readFileSync(joinPath(p, modDir, "taskpanel.js"), "utf8");
    expect(tp).toContain('"Start agent", () => startTaskAgent(p, x),');
    expect(tp).toContain(
      '"Start as build", () => startTaskAgent(p, x, "build"),',
    );
  });

  it("a start says one thing at a time: Starting, then the refusal in plain words", async () => {
    const lib = await load("lib.js");
    const tp = await load("taskpanel.js");
    let answer: ((r: ExecResult) => void) | undefined;
    setExecHandler(
      (_command, args) =>
        (args ?? []).includes("P1.SS1.SH1.T12")
          ? new Promise<ExecResult>((r) => {
              answer = r;
            })
          : Promise.resolve({ code: 0, stdout: "", stderr: "" } as ExecResult),
      { raw: true },
    );
    const x = {
      id: "P1.SS1.SH1.T12",
      title: "Build it",
      status: "backlog",
      agent: "looker",
    };
    tp.startTaskAgent(project([x]), x, "build");
    for (let i = 0; i < 200 && !answer; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(lib.startPending(project(), x.id)).toBe(true);
    expect(notifyCalls).toEqual([]);
    answer?.({
      code: 1,
      stdout: "",
      stderr: `cannot_write: ${x.id} must change files (--kind build was asked for) and template looker can only read; use template builder: fleetctl plan set ${x.id} --agent builder, then start it again. Or if it writes no file: fleetctl dispatch ${x.id} --kind scout`,
    } as ExecResult);
    for (let i = 0; i < 50 && notifyCalls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(notifyCalls.map((n) => n.title)).toEqual([
      "Use the builder template",
    ]);
    expect(lib.refusalText(lib.startRefused(project(), x.id))).toBe(
      "The looker template can only read, and it was started as a build. Press Use builder, then Start as build. If it writes no file, press Start agent instead.",
    );
    expect(
      lib.refusalText("fleetctl dispatch: not_built: Build it first.", x.id),
    ).toBe("Build it first.");
  });

  it("Use builder gives the Task that template and forgets the refusal", async () => {
    const lib = await load("lib.js");
    const id = "P1.SS1.SH1.T13";
    setExecHandler(
      async (_command, args) => {
        calls.push(args ?? []);
        return {
          code: (args ?? []).includes("dispatch") ? 1 : 0,
          stdout: "",
          stderr: `cannot_write: ${id} must change files and template finder can only read; use template builder: fleetctl plan set ${id} --agent builder`,
        } as ExecResult;
      },
      { raw: true },
    );
    lib.startAgent(project(), { name: "dana" }, undefined, { task: id });
    for (let i = 0; i < 100 && !lib.startRefused(project(), id); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(lib.fitTemplate(lib.startRefused(project(), id))).toBe("builder");
    calls.length = 0;
    await lib.useFitTemplate(project(), id);
    const a = calls.find((c) => c.includes("plan")) ?? [];
    expect(a.slice(a.indexOf("plan"), a.indexOf("plan") + 3)).toEqual([
      "plan",
      "set",
      id,
    ]);
    expect(a[a.indexOf("--agent") + 1]).toBe("builder");
    expect(lib.startRefused(project(), id)).toBe("");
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
    expect(/startAgent\(p, agent, [^\n]*\{ task: x\.id, kind,/.test(tp)).toBe(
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
