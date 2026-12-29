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
const lcars = await load("lcars.js");
const mapview = await load("mapview.js");
const status = await load("status.js");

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

describe("the LCARS bottom bar", () => {
  it("counts the machines of the list that was loaded, as the status bar does", () => {
    const kept = Array.from({ length: 11 }, (_, i) => ({ name: `m${i}` }));
    expect(lcars.machinesShown(kept, null, 0)).toBe(11);
    expect(lcars.machinesShown(undefined, 3, 0)).toBe(3);
    expect(lcars.machinesShown(undefined, null, 0)).toBe(1);
  });
});

describe("the side list at a start", () => {
  it("names no failed list before fleetctl has first answered", () => {
    const errors = [{ label: "This fleet", err: "fleetctl did not answer" }];
    expect(sidebar.listErrorsShown(false, errors)).toEqual([]);
    expect(sidebar.listErrorsShown(true, errors)).toEqual(errors);
  });
});

describe("the Map's counts and project list", () => {
  it("never cover each other", () => {
    for (const width of [600, 800, 1000, 1300, 1900]) {
      const at = mapview.mapTop(width, 700);
      if (at.countsBelow) expect(at.chipsMax).toBeLessThanOrEqual(width - 24);
      else expect(at.chipsMax + 700 + 36).toBeLessThanOrEqual(width);
    }
    expect(mapview.mapTop(1900, 700).countsBelow).toBe(false);
    expect(mapview.mapTop(800, 700).countsBelow).toBe(true);
  });
});

describe("a press on 'waiting for orders' in the bottom bar", () => {
  const ship = (name: string, word: string, works = false) => ({
    p: { slug: "local:docs" },
    a: { name },
    word,
    works,
    state: "waiting",
  });
  const ships = [
    ship("busy", "working", true),
    ship("cmd-docs-1", "waiting"),
    ship("asker", "asks"),
    ship("cmd-docs-2", "waiting"),
  ];
  it("shows the next agent the figure counts, and goes round", () => {
    expect(status.nextWaiting(ships, undefined).a.name).toBe("cmd-docs-1");
    expect(status.nextWaiting(ships, "local:docs|cmd-docs-1").a.name).toBe(
      "cmd-docs-2",
    );
    expect(status.nextWaiting(ships, "local:docs|cmd-docs-2").a.name).toBe(
      "cmd-docs-1",
    );
    expect(status.nextWaiting([ships[0]], undefined)).toBeNull();
  });
});

describe("no lone dash on the project's pages", () => {
  const source = () =>
    Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "workspace.js"),
    ).text();
  it("an empty column of the Tasks board says none", async () => {
    expect(await source()).toContain('filtered ? "No matches" : "none"');
  });
  it("an agent with no tokens says none", async () => {
    // "none" only after a good read; a failed round says "not read" (task P30.SS2.SH6.T1).
    expect(await source()).toContain(
      'tokGood ? "none" : tokRead ? "not read" : "…"',
    );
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
