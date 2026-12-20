// Task P10.SS1.SH1.T213: the owner, 20 Dec, "i can see the termianl buti cant interact with it". A terminal this
// window has no pane for (another machine's, a headless agent's, the other machine's First Mate) opens in the peek,
// which was look-only: it asked for the look-only bridge and had no key handling. It now asks for the full bridge
// and sends keys, Enter, Ctrl+C and paste as INPUT frames, never RESIZE. The bridge sends a line on Enter
// (herdr-core types whole lines or named keys), so the view draws the line being typed at the prompt; the line it
// draws is the line the bridge sends. Herdr, the WebSocket and the terminal behind the bridge are stand-ins.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  decodeFrames,
  encodeFrame,
  FRAME,
  startTermBridge,
  type TermBridge,
  type TermBridgeOptions,
} from "../src/term-bridge.ts";
import { connectViewer, type TestViewer } from "./fixtures/term-viewer.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const label = (port: number, token: string, lookOnly: boolean) =>
  JSON.stringify({ port, token, pid: 42, state: "live", lookOnly });

// A socket that hands out the given messages, keeps what is written, then waits until closed.
function fakeSocket(messages: Uint8Array[]) {
  let closed = false;
  let wake: (() => void) | null = null;
  const writes: Uint8Array[] = [];
  return {
    writes,
    closed: () => closed,
    ws: {
      read: async () => {
        const m = messages.shift();
        if (m) return m;
        await new Promise<void>((r) => {
          wake = r;
        });
        throw new Error("closed");
      },
      write: async (b: Uint8Array) => {
        writes.push(b);
      },
      close: async () => {
        closed = true;
        wake?.();
      },
    },
  };
}

function fakeCx(clipboard: string | null = null) {
  const work: Promise<unknown>[] = [];
  let stopped = 0;
  const cx = {
    timer: {
      every: () => ({ cancel: () => {} }),
      after: (_ms: number, fn: (cx: unknown) => void) => {
        fn(cx);
        return { cancel: () => {} };
      },
    },
    spawn: (fn: (cx: unknown) => Promise<unknown>) => {
      work.push(fn(cx));
    },
    notify: () => {},
    stop_propagation: () => {
      stopped++;
    },
    focus_handle: () => ({ focus: () => {}, is_focused: () => true }),
    read_from_clipboard: () => clipboard,
  };
  return {
    cx,
    settle: () => Promise.all(work.splice(0)),
    stopped: () => stopped,
  };
}

// What the view sent: every INPUT frame's text, in order, and the kinds of every frame.
function sent(writes: Uint8Array[]) {
  const all = writes.flatMap((w) => decodeFrames(w));
  return {
    kinds: all.map((f) => f.kind),
    text: all
      .filter((f) => f.kind === FRAME.INPUT)
      .map((f) => new TextDecoder().decode(f.data))
      .join(""),
  };
}

const type = (view: Mod, cx: unknown, s: string) => {
  for (const ch of s) view.key({ key: ch === " " ? "space" : ch }, cx);
};

describe("a terminal outside this window takes typing (P10.SS1.SH1.T213)", () => {
  let bc: Mod;
  let tp: Mod;
  beforeAll(async () => {
    mock.resetSharedStore();
    bc = await import(pathToFileURL(joinPath(p, dir, "bridgeclient.js")).href);
    tp = await import(pathToFileURL(joinPath(p, dir, "termpeek.js")).href);
  });
  afterEach(() => {
    mock.resetHcHandler();
    mock.resetWebSocketConnect();
    mock.setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    mock.setTerminalsList([]);
    mock.setProps({});
  });

  it("keeps the typed line by the bridge's rules: Enter and Ctrl+C clear it, Backspace edits, other Ctrl keys leave it", () => {
    expect(bc.draftAfter("", "echo hi")).toBe("echo hi");
    expect(bc.draftAfter("echo hix", "\u007f")).toBe("echo hi");
    expect(bc.draftAfter("echo hi", "\r")).toBe("");
    expect(bc.draftAfter("sleep 30", "\u0003")).toBe("");
    expect(bc.draftAfter("ec", "\u000cho")).toBe("echo");
    expect(bc.draftAfter("", "\u001b[A")).toBe("");
    expect(bc.draftAfter("", "\t")).toBe("");
    expect(bc.draftAfter("a", "\tb")).toBe("a\tb");
    expect(bc.draftAfter("", "one\rtwo")).toBe("two");
  });

  it("draws the typed line at the prompt with a cursor", () => {
    expect(bc.typedRows(["hi", "$"], "echo", true)).toEqual([
      "hi",
      `$ echo${bc.CURSOR}`,
    ]);
    expect(bc.typedRows(["$ "], "", true)).toEqual([`$ ${bc.CURSOR}`]);
    expect(bc.typedRows(["out", "$"], "", false)).toEqual(["out", "$"]);
    expect(bc.typedRows([], "ls", false)).toEqual(["ls"]);
    // The PC's PowerShell prompt: its right-aligned battery and time stay at the end, the line goes at the prompt.
    expect(
      bc.typedRows(
        ["\uE0B6 ~ \uE0B0          \uF2DB 65%  \uF017 16:02:19"],
        "echo",
        false,
      ),
    ).toEqual(["\uE0B6 ~ \uE0B0 echo          \uF2DB 65%  \uF017 16:02:19"]);
  });

  it("pastes with Ctrl+V or Cmd+V: line breaks become Enter, other control characters go", () => {
    expect(bc.pasteText("echo a\r\necho b\nls")).toBe("echo a\recho b\rls");
    expect(bc.pasteText("a\u0007b\tc")).toBe("ab\tc");
    expect(bc.isPasteKey({ key: "v", modifiers: { control: true } })).toBe(
      true,
    );
    expect(bc.isPasteKey({ key: "v", modifiers: { platform: true } })).toBe(
      true,
    );
    expect(
      bc.isPasteKey({ key: "v", modifiers: { control: true, shift: true } }),
    ).toBe(true);
    expect(bc.isPasteKey({ key: "v", modifiers: {} })).toBe(false);
  });

  it("a quick burst of keys goes out one write at a time, every character in order", async () => {
    // The proof window lost all but the first 8 writes of a burst made while earlier writes were still out.
    let out = 0;
    let most = 0;
    const got: Uint8Array[] = [];
    const ws = {
      write: async (b: Uint8Array) => {
        out++;
        most = Math.max(most, out);
        await Bun.sleep(3);
        got.push(b);
        out--;
      },
    };
    const w = bc.inputWriter(ws);
    for (const ch of "echo hi-t213\r") w.write(ch);
    for (let i = 0; i < 50 && w.pending() !== ""; i++) await Bun.sleep(3);
    await Bun.sleep(10);
    expect(most).toBe(1);
    expect(sent(got).text).toBe("echo hi-t213\r");
    expect(got.length).toBeLessThan(13);
  });

  it("the peek asks for the full bridge, never the look-only one", async () => {
    expect(tp.PEEK_LOOK_ONLY).toBe(false);
    mock.setTerminalsList([
      {
        address: "prince-desktop/t7r",
        state: "live",
        labels: {
          "fleet.bridge.look": label(5400, "look", true),
          "fleet.bridge": label(5401, "full", false),
        },
      },
    ]);
    // The other machine's bridge is reached through a local forward; the stand-in prints its record.
    mock.setExecHandler(async () => ({
      code: 0,
      stdout: JSON.stringify({ kind: "forward", port: 6401, token: "full" }),
      stderr: "",
    }));
    const sock = fakeSocket([encodeFrame(FRAME.OUTPUT, "$ ")]);
    mock.setWebSocketConnect(async () => sock.ws);
    mock.setProps({ role: "termpeek", terminal: "prince-desktop/t7r" });
    const view = new tp.TermPeek();
    const f = fakeCx();
    view.init(f.cx);
    const done = f.settle();
    for (let i = 0; i < 40 && view.lines.length < 1; i++) await Bun.sleep(5);
    expect(view.path).toBe("api");
    expect(mock.wsUrls.some((u: string) => u.includes("token=full"))).toBe(
      true,
    );
    expect(mock.wsUrls.some((u: string) => u.includes("token=look"))).toBe(
      false,
    );
    view.close();
    await done;
  });

  it("types echo hi, Enter, Ctrl+C and a paste into the terminal as INPUT frames, never RESIZE, and shows the line before Enter", async () => {
    mock.setTerminalsList([
      {
        address: "t7",
        name: "shell",
        state: "live",
        cols: 80,
        rows: 24,
        labels: { "fleet.bridge": label(5101, "pk", false) },
      },
    ]);
    const sock = fakeSocket([encodeFrame(FRAME.OUTPUT, "first line\n$ ")]);
    mock.setWebSocketConnect(async () => sock.ws);
    mock.setProps({ role: "termpeek", terminal: "t7", overlay: "o1" });
    const view = new tp.TermPeek();
    const f = fakeCx("echo a\necho b\n");
    view.init(f.cx);
    const done = f.settle();
    for (let i = 0; i < 40 && view.lines.length < 2; i++) await Bun.sleep(5);
    expect(view.path).toBe("api");

    type(view, f.cx, "echo hi");
    expect(view.draft).toBe("echo hi");
    // The line shows at the prompt before Enter sends it.
    expect(bc.typedRows(view.lines, view.draft, false)).toEqual([
      "first line",
      "$ echo hi",
    ]);
    expect(() => view.render(f.cx)).not.toThrow();
    view.key({ key: "enter" }, f.cx);
    expect(view.draft).toBe("");
    type(view, f.cx, "sleep 30");
    view.key({ key: "enter" }, f.cx);
    view.key({ key: "c", modifiers: { control: true } }, f.cx);
    view.key({ key: "v", modifiers: { control: true } }, f.cx);
    await Bun.sleep(5);

    const out = sent(sock.writes);
    expect(out.text).toBe("echo hi\rsleep 30\r\u0003echo a\recho b\r");
    expect(out.kinds.every((k) => k === FRAME.INPUT)).toBe(true);
    expect(out.kinds).not.toContain(FRAME.RESIZE);
    // Each key handled here goes no further (no window shortcut takes it).
    expect(f.stopped()).toBeGreaterThan(0);
    expect(tp.liveNote(view, null)).toContain("Type here");
    view.close();
    await done;
  });

  it("the palette's peek-type keys reach the open peek through the shared queue, only those sent after it opened", () => {
    const store = new Map<string, unknown>();
    const read = (k: string) => store.get(k);
    const write = (k: string, v: unknown) => store.set(k, v);
    expect(tp.queueType("old", read, write)).toBe(1);
    expect(tp.queueType("echo hi{enter}", read, write)).toBe(2);
    const list = (store.get(tp.TYPE_KEY) as { list: unknown[] }).list;
    expect(list).toEqual([
      { n: 1, keys: "old" },
      { n: 2, keys: "echo hi{enter}" },
    ]);
    for (let i = 0; i < 30; i++) tp.queueType(`k${i}`, read, write);
    expect(
      (store.get(tp.TYPE_KEY) as { list: Array<{ n: number }> }).list,
    ).toHaveLength(20);
    expect(tp.devKeys("a {enter}{ctrl-c}{paste:x y}")).toEqual([
      { key: "a" },
      { key: "space" },
      { key: "enter" },
      { key: "c", modifiers: { control: true } },
      { key: "v", modifiers: { control: true }, paste: "x y" },
    ]);
  });

  it("sends nothing while no bridge is connected", () => {
    mock.setProps({ role: "termpeek", terminal: "t7" });
    const view = new tp.TermPeek();
    // Not started: no socket yet.
    view.p = {};
    view.addr = "t7";
    view.ws = null;
    view.path = "read";
    view.draft = "";
    expect(view.send("ls\r")).toBe(false);
    expect(view.draft).toBe("");
  });

  it("the Task panel's live shell pastes and shows its typed line the same way", async () => {
    mock.resetWebSocket();
    mock.setWebSocketMessages([encodeFrame(FRAME.OUTPUT, "$ ")]);
    const live = new bc.BridgeView(
      { url: "ws://127.0.0.1:1/", token: "t" },
      { lookOnly: false },
    );
    const done = live.run();
    await Bun.sleep(30);
    expect(live.send("git st")).toBe(true);
    expect(live.draft).toBe("git st");
    expect(live.paste("atus\n")).toBe(true);
    expect(live.draft).toBe("");
    await Bun.sleep(10);
    const out = sent(mock.webSocketWrites as Uint8Array[]);
    expect(out.text).toBe("git status\r");
    live.close();
    void done;
    mock.resetWebSocket();
  });
});

// The line the view draws is the line the real bridge sends: the same keys through the real bridge server.
describe("the view's typed line is the bridge's line (P10.SS1.SH1.T213)", () => {
  const bridges: TermBridge[] = [];
  const viewers: TestViewer[] = [];
  afterEach(async () => {
    for (const v of viewers.splice(0)) v.close();
    for (const b of bridges.splice(0)) await b.stop();
  });

  it("sends on each Enter exactly the line drawn before it", async () => {
    const bc = await import(
      pathToFileURL(joinPath(p, dir, "bridgeclient.js")).href
    );
    const sends: string[] = [];
    let text = "READY\r\n";
    const ops: TermBridgeOptions["ops"] = {
      read: async () => ({ text, complete: true, how: "screen" }) as never,
      send: async (_t, line) => {
        sends.push(line);
        text += `GOT[${line}]\r\n`;
        return { terminal: "t1" } as never;
      },
      keys: async () => ({ terminal: "t1" }) as never,
    };
    const bridge = await startTermBridge({
      terminal: "t1",
      ops,
      token: "tok",
      pollMs: 15,
      info: async () =>
        ({
          state: "live",
          cwd: "/w",
          argv: ["/bin/sh"],
          foreground: { argv: ["/bin/sh"], cwd: "/w", name: "sh", pid: 1 },
          exit_code: null,
          signal: null,
          reason: null,
        }) as never,
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    const keys = ["e", "c", "x", "\u007f", "h", "o", " ", "h", "i", "\r"];
    const drawn: string[] = [];
    let draft = "";
    for (const k of keys) {
      if (k === "\r") drawn.push(draft);
      draft = bc.draftAfter(draft, k);
      viewer.sendInput(k);
    }
    await viewer.waitOutput("GOT[echo hi]");
    expect(drawn).toEqual(["echo hi"]);
    expect(sends).toEqual(drawn);
  });
});
