// Task P30.SS1.SH1.T96: on 25 Dec 2026 three lines of the owner were typed into the PowerShell that stood where the First
// Mate had been, and were marked as delivered. A line is typed only where an agent runs; until then it is kept, and the
// kept lines arrive once, in order, when the First Mate is back.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  keepModState,
  resetHcHandler,
  setExecHandler,
  setHcHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );

const home = mkdtempSync(join(tmpdir(), "fv-t96-"));
const prevHome = process.env.FLEET_HOME;
let lib: Any;
let chat: Any;
let keep: Any;
let mate: Any;
// The files of one Bun process share the mod: the lines this file writes stood in the chat of the next one, and
// fleet-view-first-mate.test.ts failed after it.
const FM_CHAT = "fm:first-mate";
const chats = (): Any => (globalThis as Any).__fvLocalChat;
let putBack = () => {};
let chatBefore: Any;

/** What stands in the First Mate's terminal: the agent, or the shell it was started in, with the status it left. */
let inside: "agent" | "shell" | "bare" = "agent";
/** What was typed, and into what. */
let untold = false;
let typed: { into: string; text: string }[] = [];
const PWSH = ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoExit"];
const terminal = () => ({
  address: "t9",
  name: "first-mate",
  argv: PWSH,
  foreground: { argv: PWSH, name: "pwsh.exe", pid: 9 },
  state: "live",
  status: inside === "bare" ? null : { state: "done" },
  labels: { "fleet.role": "first-mate", "fleet.class": "claude-code" },
});

beforeAll(async () => {
  process.env.FLEET_HOME = home;
  lib = await load("lib.js");
  chat = await load("chat.js");
  keep = await load("ownerkeep.js");
  mate = await load("mateline.js");
  // Once the mod is loaded, so that what it made itself stays (Bun 1.4.2 shares the modules between files).
  putBack = keepModState();
  chatBefore = chats()[FM_CHAT];
  delete chats()[FM_CHAT];
  setExecHandler(async (_program, args = []) =>
    args.includes("agent-here") && !untold
      ? {
          code: 0,
          stdout: JSON.stringify(
            inside === "agent"
              ? { here: true }
              : {
                  here: false,
                  why: "only a shell is left in its terminal; the agent has ended",
                },
          ),
          stderr: "",
        }
      : { code: 1, stdout: "", stderr: "not in this test" },
  );
});
afterAll(() => {
  delete chats()[FM_CHAT];
  if (chatBefore) chats()[FM_CHAT] = chatBefore;
  keep.setBackupForTest(null);
  putBack();
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
  for (const s of mate.mateLines())
    keep.sentSuperseded(s.input.id, "test over");
  resetHcHandler();
  setTerminalsList([]);
  typed = [];
  untold = false;
});

function core() {
  setTerminalsList([terminal()]);
  setHcHandler(async (args: string[]) => {
    if (args[0] === "get")
      return { code: 0, stdout: JSON.stringify(terminal()), stderr: "" };
    if (args[0] !== "send") return { code: 1, stdout: "", stderr: "" };
    typed.push({
      into: inside,
      text: String(args[3]).split("\n").at(-1) ?? "",
    });
    return {
      code: 0,
      stdout: JSON.stringify({ started: true, status: "idle" }),
      stderr: "",
    };
  });
}
function panel() {
  const pending: Promise<unknown>[] = [];
  const c: Any = Object.create(chat.Chat.prototype);
  let input = "";
  Object.assign(c, {
    project: null,
    events: [],
    draft: "",
    fmTo: {
      address: "t9",
      name: "first-mate",
      machine: null,
      label: "First Mate",
    },
    scroll: { scroll_to_item: () => {} },
    visible: () => [],
    keepFirstMateLine: () => {},
    firstMateSlugNow: () => "FleetCommand",
    input: {
      set_value: (v: string) => {
        input = v;
      },
      value: () => input,
    },
  });
  const cx: Any = {
    notify() {},
    timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) },
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      pending.push(f(cx));
    },
  };
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };
  return { c, cx, settle };
}

describe("lines written while the First Mate is not running", () => {
  for (const left of ["shell", "bare"] as const)
    it(`are kept and arrive once, in order, when it is back (${left === "bare" ? "a bare shell" : "a shell with its old status"})`, async () => {
      inside = left;
      core();
      const { c, cx, settle } = panel();
      const lines = [`one ${left}`, `two ${left}`, `three ${left}`];
      for (const l of lines) c.sendFirstMate(cx, l);
      await settle();

      // None reached the shell, none is called delivered, and the chat says why.
      expect(typed).toEqual([]);
      const shown = () =>
        lib
          .localChat("fm:first-mate")
          .filter((l: Any) => lines.includes(l.text));
      expect(shown().map((l: Any) => l.text)).toEqual(lines);
      for (const l of shown()) {
        expect(l.delivered).toBeUndefined();
        expect(lib.sentLineState(l).text).toContain("not running");
      }
      expect(mate.mateLines().map((s: Any) => s.input.text)).toEqual(lines);
      expect(c.awayNote()).toContain("is not running");
      expect(c.awayNote()).toContain("3 lines wait for it");

      // Looked at again while it is still away: still nothing.
      c.mateTick(cx, Date.now() + 60_000);
      await settle();
      expect(typed).toEqual([]);

      inside = "agent";
      setTerminalsList([terminal()]);
      c.mateTick(cx, Date.now() + 120_000);
      c.mateTick(cx, Date.now() + 180_000); // a second look meanwhile sends nothing twice
      await settle();
      expect(typed).toEqual(lines.map((text) => ({ into: "agent", text })));
      expect(shown().every((l: Any) => Boolean(l.delivered))).toBe(true);
      expect(mate.mateLines()).toEqual([]);
    });

  // The merge of P30.SS1.SH1.T92 found it: such a line joined the run that was just ending and kept saying "Sending".
  it("a line kept while a run is failing is looked at once more before the run ends", async () => {
    inside = "shell";
    core();
    const { c, cx, settle } = panel();
    c.sendFirstMate(cx, "first kept");
    await settle();

    // The run has marked the lines it knows and is held there, before it ends.
    let marked = () => {};
    let end = () => {};
    const isMarked = new Promise<void>((r) => {
      marked = r;
    });
    const held = new Promise<void>((r) => {
      end = r;
    });
    const looks: string[] = [];
    const run = mate.giveMateLines(null, async (s: Any) => {
      looks.push(s.input.text);
      const r = await c.typeKeptLine(cx, s);
      marked();
      await held;
      return r;
    });
    await isMarked;
    // Pressed as if before any look found the terminal empty, so the line starts as "Sending".
    const state = globalThis as Any;
    state.__fvNoAgentAt.clear();
    c.sendFirstMate(cx, "second kept");
    const line = lib
      .localChat("fm:first-mate")
      .find((l: Any) => l.text === "second kept");
    expect(line.wait).toBe("sending");
    await Promise.all([...state.__fvMateLines.keeping].map((k: Any) => k.done));
    expect(mate.mateLines().map((s: Any) => s.input.text)).toEqual([
      "first kept",
      "second kept",
    ]);
    end();
    await run;
    await settle();

    expect(lib.sentLineState(line).text).toContain("not running");
    // One more look for the one new line, then the run ends though the First Mate stays away.
    expect(looks).toEqual(["first kept", "first kept"]);
    expect(typed).toEqual([]);

    inside = "agent";
    setTerminalsList([terminal()]);
    c.mateTick(cx, Date.now() + 120_000);
    await settle();
    expect(typed.map((t) => t.text)).toEqual(["first kept", "second kept"]);
  });

  it("a line to any other agent is not typed into a shell either", async () => {
    inside = "shell";
    core();
    const err = await lib.sendToAgent(
      null,
      "first-mate",
      { address: "t9" },
      "rm -r x",
    );
    expect(err).toContain("Nothing was typed");
    expect(typed).toEqual([]);
  });

  it("when it cannot be told whether an agent runs, nothing is typed", async () => {
    inside = "agent";
    core();
    untold = true;
    const r = await lib.sendToFirstMate(
      { address: "t9", name: "first-mate", machine: null },
      "hello",
    );
    expect(r.away).toBe(true);
    expect(typed).toEqual([]);
  });
});
