// Task P30.SS1.SH1.T93: faults read in the proof pictures of the chat fix and of the Machines and Tasks pages.
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const workspace = await load("workspace.js");
const sidebar = await load("sidebar.js");
const vmview = await load("vmview.js");
const tasksview = await load("tasksview.js");

describe("a project's Overview names what waits under Needs you", () => {
  it("a permission prompt alone is not called a decision", () => {
    expect(workspace.needsSub(1, 1, 1)).toBe("1 permission prompt");
  });
  it("both kinds are each counted", () => {
    expect(workspace.needsSub(3, 2, 3)).toBe(
      "1 decision · 2 permission prompts",
    );
    expect(workspace.needsSub(2, 0, 4)).toBe("2 decisions");
  });
  it("with none of either it points at the Mailbox, or says nothing", () => {
    expect(workspace.needsSub(0, 0, 2)).toBe("open mailbox");
    expect(workspace.needsSub(0, 0, 0)).toBeNull();
  });
});

describe("the Tasks page", () => {
  it("titles a permission prompt's row as one, not as a Decision", () => {
    expect(tasksview.rowTitle("Decision: Bash: ls", true)).toBe(
      "Permission prompt: Bash: ls",
    );
    expect(tasksview.rowTitle("Decision: which way?", false)).toBe(
      "Decision: which way?",
    );
  });
});

describe("the Machines page and the side list", () => {
  it("one machine is not '1 machines'", () => {
    expect(vmview.machinesWord(1)).toBe("1 machine");
    expect(vmview.machinesWord(2)).toBe("2 machines");
    expect(vmview.machinesWord(0)).toBe("0 machines");
  });
  it("the side list names a machine as the table does", () => {
    expect(sidebar.machineName({ name: "windows", label: "gaming-pc" })).toBe(
      "gaming-pc",
    );
    expect(sidebar.machineName({ name: "mac" })).toBe("mac");
  });
});

describe("a project's Machines tab", () => {
  it("writes no fault for a machine that is online but has no figures", () => {
    expect(workspace.machineFault({ ok: false }, "Online")).toBe(false);
    expect(workspace.machineFault({ ok: false }, "Reachable")).toBe(false);
    expect(workspace.machineFault({ ok: false }, "Checking")).toBe(false);
    expect(workspace.machineFault({ ok: false }, "Not connected")).toBe(true);
    expect(workspace.machineFault({ ok: true }, "Online")).toBe(false);
    expect(workspace.machineFault(undefined, "Not connected")).toBe(false);
  });
});

describe("the First Mate's space with nothing to show", () => {
  it("says so once the read has ended, never an empty loading page", () => {
    expect(workspace.firstMateNote("herdr-fleet-hq", true)).toContain(
      "First Mate",
    );
    expect(workspace.firstMateNote("herdr-fleet-hq", false)).toBeNull();
    expect(workspace.firstMateNote("local:shop", true)).toBeNull();
  });
});
