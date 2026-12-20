// P1.SS2.SH1.T17: the Mac's peek of the PC First Mate showed garbled text. Herdr's terminal.peek resized the
// terminal to the peek (211x65 in the PC window, 124x35 in the Mac peek); whenever the PC window took its size back,
// the Mac peek laid a 211-column screen into its 124-column grid. A terminal another window or machine shows now
// opens look-only (overlay role "termpeek"): the core's text of its screen at its own size, read again every
// second, never resized.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

// A stand-in for the view context: timers are kept so the test fires them, spawned work is awaited.
function fakeCx() {
  const ticks: Array<(cx: unknown) => void> = [];
  const work: Promise<unknown>[] = [];
  let notified = 0;
  let cancelled = false;
  const cx = {
    timer: {
      every: (_ms: number, fn: (cx: unknown) => void) => {
        ticks.push(fn);
        return {
          cancel: () => {
            cancelled = true;
          },
        };
      },
      // A wait (the bridge's retry pause) passes at once.
      after: (_ms: number, fn: (cx: unknown) => void) => {
        fn(cx);
        return { cancel: () => {} };
      },
    },
    spawn: (fn: (cx: unknown) => Promise<unknown>) => {
      work.push(fn(cx));
    },
    notify: () => {
      notified++;
    },
  };
  return {
    cx,
    tick: () => {
      for (const f of ticks) f(cx);
    },
    settle: () => Promise.all(work.splice(0)),
    notified: () => notified,
    cancelled: () => cancelled,
  };
}

describe("look-only peek of another machine's terminal (P1.SS2.SH1.T17)", () => {
  let tp: Mod;
  let lib: Mod;
  let toast: Mod;
  beforeAll(async () => {
    mock.resetSharedStore();
    tp = await import(pathToFileURL(joinPath(p, dir, "termpeek.js")).href);
    lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);
    toast = await import(pathToFileURL(joinPath(p, dir, "toast.js")).href);
  });
  afterEach(() => {
    mock.resetHcHandler();
    mock.setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    mock.setTerminalsList([]);
    mock.setAgentsList([]);
    mock.runCalls.length = 0;
    mock.openOverlayCalls.length = 0;
    mock.setProps({});
  });

  it("keeps each screen row whole, at the terminal's width, and ends at the last written row", () => {
    const wide = `${"x".repeat(211)}   `;
    expect(tp.screenLines(`a  \r\n${wide}\n\n  ❯ keep going\n\n\n`)).toEqual([
      "a",
      "x".repeat(211),
      "",
      "  ❯ keep going",
    ]);
    expect(tp.screenLines(undefined)).toEqual([]);
  });

  it("draws the status line's Nerd Font icons in Herdr's icon font, the rest as text", () => {
    expect(tp.rowRuns("  W: ▪ 27%")).toEqual([
      { text: "", icon: true },
      { text: " ", icon: false },
      { text: "", icon: true },
      { text: " W: ", icon: false },
      { text: "", icon: true },
      { text: "▪", icon: false },
      { text: "", icon: true },
      { text: " 27%", icon: false },
    ]);
    expect(tp.ICON_FONT).toBe("Symbols Nerd Font");
  });

  it("says where it runs, its own size, that it takes typing and that it is not resized", () => {
    expect(tp.peekNote("prince-desktop/t7r", { cols: 211, rows: 65 })).toBe(
      "On prince-desktop at its own size, 211×65. Type here: each line goes on Enter, Ctrl+C and paste work. It is not resized, so it reads the same here as in prince-desktop's window.",
    );
    expect(
      tp.peekNote("prince-desktop/t7r", { cols: 211, rows: 65 }, false),
    ).toContain("Look only until the bridge connects.");
  });

  it("with no bridge on either path it limps along on hc read every second, never resizing or attaching", async () => {
    // P22.SS2.SH1.T3: the bridge comes first; here the herdr API path and the hc fallback both fail to start it.
    mock.setExecHandler(async () => ({
      code: 1,
      stdout: "",
      stderr: "no fleetctl here",
    }));
    const asked: string[][] = [];
    let n = 0;
    mock.setHcHandler(async (args: string[]) => {
      if (args[0] === "exec")
        return { code: 1, stdout: "", stderr: "hc: no fleetctl" };
      asked.push(args);
      n++;
      return {
        code: 0,
        stdout: JSON.stringify({
          complete: true,
          how: "screen",
          text: `turn ${n}\n❯ \n\n`,
        }),
        stderr: "",
      };
    });
    mock.setTerminalsList([
      {
        address: "prince-desktop/t7r",
        name: "first-mate",
        cols: 211,
        rows: 65,
        state: "live",
        status: "working",
      },
    ]);
    mock.setProps({
      role: "termpeek",
      terminal: "prince-desktop/t7r",
      overlay: "o1",
    });
    const view = new tp.TermPeek();
    const f = fakeCx();
    view.init(f.cx);
    await f.settle();
    await f.settle();
    expect(view.path).toBe("read");
    expect(view.lines).toEqual(["turn 1", "❯"]);
    f.tick();
    await f.settle();
    expect(view.lines[0]).toMatch(/^turn \d$/);
    expect(asked.every((a) => a[0] === "read" && a.includes("--json"))).toBe(
      true,
    );
    expect(asked.some((a) => a.includes("attach"))).toBe(false);
    expect(mock.runCalls).toEqual([]);
    expect(f.notified()).toBeGreaterThan(0);
    expect(() => view.render(f.cx)).not.toThrow();
    view.close();
    f.tick();
    expect(f.cancelled()).toBe(true);
  });

  it("a worker on another machine opens look-only, not Herdr's resizing peek", () => {
    mock.setTerminalsList([{ address: "prince-desktop/t7y", state: "live" }]);
    expect(
      lib.showAgentTerminal("FleetCommand", "cmd-p8", {
        address: "prince-desktop/t7y",
        remote: true,
      }),
    ).toBe(true);
    expect(mock.runCalls.some((c) => c.name === "terminal.peek")).toBe(false);
    expect(mock.openOverlayCalls.at(-1)?.props).toEqual({
      role: "termpeek",
      terminal: "prince-desktop/t7y",
      name: "cmd-p8",
    });
  });

  it("a toast about a terminal outside this window opens it look-only; one of this window keeps the live terminal", () => {
    mock.setTerminalsList([{ address: "prince-desktop/t7r", state: "live" }]);
    const opened: string[] = [];
    const ran: Array<[string, unknown]> = [];
    const runFn = (n: string, a: unknown) => {
      ran.push([n, a]);
    };
    const out = toast.toastClick(
      {
        action: {
          name: "terminal.peek",
          args: { terminal: "prince-desktop/t7r" },
        },
      },
      runFn,
      [{ address: "t19" }],
      (a: string) => opened.push(a),
    );
    expect(out).toEqual([["termpeek", { terminal: "prince-desktop/t7r" }]]);
    expect(opened).toEqual(["prince-desktop/t7r"]);
    expect(ran).toEqual([]);
    const own = toast.toastClick(
      { action: { name: "agent.focus", args: { terminal: "t19" } } },
      runFn,
      [{ address: "t19" }],
      (a: string) => opened.push(a),
    );
    expect(own[0]).toEqual(["agent.focus", { terminal: "t19" }]);
    expect(opened).toEqual(["prince-desktop/t7r"]);
  });

  // P22.SS2.SH1.T2's shell view (kept through the P22.SS2.SH1.T3 merge).
  const frame = (kind: number, data: string) => {
    const body = new TextEncoder().encode(data);
    const out = new Uint8Array(5 + body.length);
    out[0] = kind;
    new DataView(out.buffer).setUint32(1, body.length);
    out.set(body, 5);
    return out;
  };

  it("types into a shell only when it is not look-only, as INPUT frames", async () => {
    const bc = await import(
      pathToFileURL(joinPath(p, dir, "bridgeclient.js")).href
    );
    const sh = await import(
      pathToFileURL(joinPath(p, dir, "termshell.js")).href
    );
    mock.resetWebSocket();
    mock.setWebSocketMessages([frame(1, "$ ")]);
    const live = new bc.BridgeView(
      { url: "ws://127.0.0.1:1/", token: "t" },
      { lookOnly: false },
    );
    const watch = new bc.BridgeView(
      { url: "ws://127.0.0.1:1/", token: "t" },
      { lookOnly: true },
    );
    const done = live.run();
    await new Promise((r) => setTimeout(r, 30));
    expect(live.text).toBe("$ ");
    expect(live.send("ls\r")).toBe(true);
    expect(watch.send("ls\r")).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(mock.webSocketWrites).toHaveLength(1);
    const w = mock.webSocketWrites[0] as Uint8Array;
    expect(w[0]).toBe(5);
    expect(new TextDecoder().decode(w.slice(5))).toBe("ls\r");
    expect(sh.keyText({ key: "enter" })).toBe("\r");
    expect(sh.keyText({ key: "c", modifiers: { control: true } })).toBe(
      "\u0003",
    );
    expect(sh.keyText({ key: "a" })).toBe("a");
    live.close();
    void done;
    mock.resetWebSocket();
  });
});
