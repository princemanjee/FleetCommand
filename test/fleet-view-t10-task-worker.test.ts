// Task P8.SS1.SH1.T10, seen in the owner's window: this task's panel, Terminal tab, said "Commander · Not running"
// while its Commander (cmd-p8.ss1.sh1.t10) was live. The plan names only "Commander" for a task whose berth is in
// use; the panel now finds the Commander terminal labelled with the task.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "taskpanel.js",
);

describe("the task panel finds the agent working the task (T10)", () => {
  it("a berth in use ('Commander') is the Commander terminal of that task", async () => {
    const m = await import(pathToFileURL(file).href);
    const proj = {
      agents: [
        { name: "cmd-p8.ss1.sh1.t31", commander: true, task: "P8.SS1.SH1.T31" },
        { name: "cmd-p8.ss1.sh1.t10", commander: true, task: "P8.SS1.SH1.T10" },
      ],
    };
    expect(m.workerOf(proj, { id: "P8.SS1.SH1.T10", agent: "Commander" })).toBe(
      "cmd-p8.ss1.sh1.t10",
    );
    // No Commander for it: the plan's word stays.
    expect(m.workerOf(proj, { id: "P8.SS1.SH1.T99", agent: "Commander" })).toBe(
      "Commander",
    );
    // An assignee is the agent itself; no agent is nobody.
    expect(m.workerOf(proj, { id: "X", agent: "t10-agent" })).toBe("t10-agent");
    expect(m.workerOf(proj, { id: "X", agent: "" })).toBeNull();
  });
});

// The task chat's event lines: the "who" column is capped, so a commit id there cannot squeeze the event to "s…".
describe("task chat event lines stay readable (T10)", () => {
  it("caps the who column and keeps the full value in a tooltip", async () => {
    const src = await Bun.file(file).text();
    expect(src).toContain(".flex_none().max_w(110).truncate()");
    expect(src).toContain('.tooltip(String(who(it.from) ?? ""))');
  });
});
