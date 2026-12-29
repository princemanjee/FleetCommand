// Task P30.SS2.SH1.T13: the chat and its backup left things out. The Orchestrator's lines are kept in the saved chat as the
// First Mate's are; a line typed into an agent's terminal is in the chat history; a line marked "May have arrived" is marked
// in the backup too, so a restart of the app does not type it again; and two places end a program tree by processTreeEnd.
// The backup's files are held here; all words are made up.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { endWatcherProcess } from "../src/watcher.ts";
import {
  type ExecResult,
  keepModState,
  resetHcHandler,
  setExecHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const core = await load("ownerinputs.js");
const keep = await load("ownerkeep.js");
const lib = await load("lib.js");
const saved = await load("chatsaved.js");
const kept = await load("chatkept.js");
const putBack = keepModState();
afterAll(() => {
  keep.setBackupForTest(null);
  resetHcHandler();
  putBack();
});

const OK: ExecResult = { code: 0, stdout: "", stderr: "" };
const tick = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

describe("the Orchestrator's voice in the saved chat", () => {
  const line = (from: string, n: number) => ({
    type: "message",
    from,
    to: "ty",
    text: `line ${n}`,
    ts: `2026-12-28T10:00:${String(n).padStart(2, "0")}Z`,
    id: `${from}-${n}`,
  });
  it("its lines are kept first when the list is cut, as the First Mate's are, whatever the case of its name", () => {
    const events = [
      line("Orchestrator", 1),
      line("first-mate", 2),
      ...Array.from({ length: 10 }, (_, i) => line("cmd-x", 10 + i)),
    ];
    const list = saved.savedList(events, 4);
    const from = list.map((e: Any) => e.from);
    expect(from).toContain("Orchestrator");
    expect(from).toContain("first-mate");
    const keptList = kept.keptOf(events, 2);
    expect(keptList.map((e: Any) => e.from)).toContain("Orchestrator");
  });
});

let files = new Map<string, string>();
const backup = () =>
  core.makeBackup({
    dir: "/kept",
    list: async () => [],
    read: async (f: string) => files.get(f) ?? null,
    write: async (f: string, text: string, was: string | null) => {
      if ((files.get(f) ?? null) !== was) throw new Error("stale");
      files.set(f, text);
    },
    mkdir: async () => {},
  });

beforeEach(() => {
  setTerminalsList([]);
  files = new Map();
  keep.setBackupForTest(backup());
  setExecHandler(
    async (_c, args = []) =>
      args.includes("first") && args.includes("--missing")
        ? { ...OK, stdout: '{"inputs":[],"receipts":[]}' }
        : args.includes("first")
          ? { ...OK, stdout: '{"first":true}' }
          : OK,
    { raw: true },
  );
});

describe("a line typed into an agent's terminal", () => {
  it("is in the chat history, and in it once after a restart", async () => {
    const id: string = await keep.keepInput({
      kind: "terminal",
      where: "demo-fleet",
      to: "worker-1",
      text: "go on",
      act: { type: "terminal" },
    });
    await keep.sentOk(id);
    const mine = () =>
      keep
        .typedLines(["demo-fleet"])
        .filter((e: Any) => e.text === "go on");
    expect(mine()).toHaveLength(1);
    // The app is started again: the backup's files are read, nothing else.
    keep.setBackupForTest(backup());
    await keep.startOwnerInputs();
    await tick();
    expect(mine()).toHaveLength(1);
    expect(mine()[0].from).toBe("ty");
  });
  it("the First Mate's conversation lists a line typed into any agent's terminal, whatever place it was typed in", async () => {
    const id: string = await keep.keepInput({
      kind: "terminal",
      where: "some-other-project",
      to: "worker-2",
      text: "from another place",
    });
    await keep.sentOk(id);
    const all = (w: string[]) =>
      keep.typedLines(w).filter((e: Any) => e.text === "from another place");
    expect(all(["herdr-fleet-hq"])).toHaveLength(0);
    expect(all(["*"])).toHaveLength(1);
  });
});

describe("a line marked May have arrived", () => {
  it("is marked in the backup, so a restart does not type it again, and stays in the chat", async () => {
    const id: string = await keep.keepInput({
      kind: "terminal",
      where: "demo-fleet",
      to: "worker-1",
      text: "yes please",
      act: { type: "terminal" },
    });
    // Its send had not ended when the views were dropped.
    keep.inputState(id).busy = true;
    await keep.startOwnerInputs();
    await tick();
    expect(keep.markOf(id)).toBe(lib.unsureText);
    const text = [...files.values()].join("\n");
    expect(text).toContain('"step":"superseded"');
    expect(text).toContain(lib.UNSURE);
    // The app is started again.
    keep.setBackupForTest(backup());
    await keep.startOwnerInputs();
    await tick();
    expect(keep.waitingInputs((x: Any) => x.kind === "terminal")).toEqual([]);
    expect(keep.markOf(id)).toBe(lib.unsureText);
    const again = keep
      .typedLines(["demo-fleet"])
      .filter((e: Any) => e.text === "yes please");
    expect(again).toHaveLength(1);
    expect(again[0].failed).toBe(lib.UNSURE);
  });
});

describe("a program's tree is ended by processTreeEnd", () => {
  it("stopWatcher ends the watcher's tree on Windows, and the watcher alone on macOS and Linux", () => {
    for (const [system, tree, alone] of [
      ["win32", [9], []],
      ["darwin", [], [9]],
      ["linux", [], [9]],
    ] as [NodeJS.Platform, number[], number[]][]) {
      const got = { tree: [] as number[], alone: [] as number[] };
      endWatcherProcess(9, system, {
        tree: (pid) => got.tree.push(pid),
        alone: (pid) => got.alone.push(pid),
      });
      expect(got).toEqual({ tree, alone });
    }
    const src = readFileSync(
      joinPath(p, import.meta.dir, "..", "src", "watcher.ts"),
      "utf8",
    );
    expect(src).toContain("endWatcherProcess(holder.pid)");
  });
  it("services-program.ts ends a program on Windows with it, and never with taskkill /T", () => {
    const src = readFileSync(
      joinPath(p, import.meta.dir, "..", "src", "services-program.ts"),
      "utf8",
    );
    expect(src).toContain("processTreeEnd");
    expect(src).not.toContain('"/T"');
  });
});
