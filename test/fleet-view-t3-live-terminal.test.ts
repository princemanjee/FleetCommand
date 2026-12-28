// P22.SS2.SH1.T3: FleetView's live terminal finds its bridge two ways. The herdr API first (the terminal's
// fleet.bridge label through terminals(), starting a detached bridge when none is labelled), then hc running
// `fleetctl term serve --detach`. The peek shows which one connected. Herdr, hc, fleetctl and the WebSocket are
// all stand-ins (test/herdr-mod-mock.ts); nothing real starts.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { encodeFrame, FRAME } from "../src/term-bridge.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const label = (port: number, token: string, state = "live") =>
  JSON.stringify({ port, token, pid: 42, state, lookOnly: true });
const record = (port: number, token: string) =>
  JSON.stringify({ kind: "bridge", port, token, pid: 43, reused: false });

// A socket that hands out the given messages, then waits until closed.
function fakeSocket(messages: Uint8Array[]) {
  let closed = false;
  let wake: (() => void) | null = null;
  return {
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
      write: async () => {},
      close: async () => {
        closed = true;
        wake?.();
      },
    },
  };
}

function fakeCx() {
  const work: Promise<unknown>[] = [];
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
  };
  return { cx, settle: () => Promise.all(work.splice(0)) };
}

describe("live terminals find the bridge two ways (P22.SS2.SH1.T3)", () => {
  let tb: Mod;
  let tp: Mod;
  beforeAll(async () => {
    mock.resetSharedStore();
    tb = await import(pathToFileURL(joinPath(p, dir, "termbridge.js")).href);
    tp = await import(pathToFileURL(joinPath(p, dir, "termpeek.js")).href);
  });
  afterEach(() => {
    mock.resetHcHandler();
    mock.resetWebSocketConnect();
    mock.setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    mock.setTerminalsList([]);
    mock.setProps({});
    tb.setApiOff(false);
  });

  it("reads a live bridge off the terminal's label and ignores a stopped or broken one", () => {
    const info = (v: string) => ({ labels: { "fleet.bridge.look": v } });
    expect(tb.labelBridge(info(label(5001, "tk")), true)).toEqual({
      port: 5001,
      token: "tk",
      pid: 42,
      state: "live",
    });
    expect(tb.labelBridge(info(label(5001, "tk")), false)).toBeNull();
    expect(tb.labelBridge(info(label(5001, "tk", "stopped")), true)).toBeNull();
    expect(tb.labelBridge(info("{not json"), true)).toBeNull();
    expect(tb.labelBridge(info(""), true)).toBeNull();
    expect(tb.labelBridge({}, true)).toBeNull();
  });

  it("the herdr API path uses a labelled bridge without starting anything", async () => {
    const started: string[][] = [];
    const b = await tb.findViaApi("t7", true, {
      terminals: () => [
        { address: "t7", labels: { "fleet.bridge.look": label(5001, "tk") } },
      ],
      fleetctl: async (a: string[]) => {
        started.push(a);
        return { code: 0, stdout: "", stderr: "" };
      },
      apiOff: () => false,
    });
    expect(b).toEqual({ port: 5001, token: "tk", path: "api" });
    expect(started).toEqual([]);
  });

  it("with no label it starts a detached bridge, then reads the address back from herdr, not from the start", async () => {
    let labelled = false;
    const started: string[][] = [];
    const b = await tb.findViaApi("t7", true, {
      terminals: () => [
        {
          address: "t7",
          labels: labelled
            ? { "fleet.bridge.look": label(5002, "fromlabel") }
            : {},
        },
      ],
      fleetctl: async (a: string[]) => {
        started.push(a);
        labelled = true;
        return { code: 0, stdout: record(9999, "fromstdout"), stderr: "" };
      },
      apiOff: () => false,
    });
    expect(started).toEqual([
      ["term", "serve", "t7", "--detach", "--json", "--look-only"],
    ]);
    expect(b).toEqual({ port: 5002, token: "fromlabel", path: "api" });
  });

  it("the herdr API path fails when herdr never reports the bridge, or is turned off", async () => {
    let t = 0;
    await expect(
      tb.findViaApi("t7", true, {
        terminals: () => [{ address: "t7", labels: {} }],
        fleetctl: async () => ({ code: 0, stdout: record(1, "x"), stderr: "" }),
        now: () => {
          t += 1000;
          return t;
        },
        apiOff: () => false,
      }),
    ).rejects.toThrow("herdr did not report the bridge for t7");
    tb.setApiOff(true);
    await expect(tb.findViaApi("t7", true, {})).rejects.toThrow(
      "the herdr API path is turned off",
    );
  });

  it("a terminal on another machine: started there through herdr exec, reached through a local forward", async () => {
    const ran: Array<{ cmd: string; args: string[]; on?: string }> = [];
    const local: string[][] = [];
    let labelled = false;
    const b = await tb.findViaApi("pc/t9", true, {
      terminals: () => [
        {
          address: "pc/t9",
          labels: labelled ? { "fleet.bridge.look": label(6000, "pct") } : {},
        },
      ],
      exec: async (cmd: string, args: string[], o: { on?: string }) => {
        ran.push({ cmd, args, on: o?.on });
        labelled = true;
        return { code: 0, stdout: record(6000, "pct"), stderr: "" };
      },
      fleetctl: async (a: string[]) => {
        local.push(a);
        return { code: 0, stdout: record(7000, "pct"), stderr: "" };
      },
      apiOff: () => false,
    });
    expect(ran).toEqual([
      {
        cmd: "fleetctl",
        args: ["term", "serve", "t9", "--detach", "--json", "--look-only"],
        on: "pc",
      },
    ]);
    expect(local).toEqual([
      [
        "term",
        "serve",
        "--on",
        "pc",
        "--remote-port",
        "6000",
        "--token",
        "pct",
        "--detach",
        "--json",
      ],
    ]);
    expect(b).toEqual({ port: 7000, token: "pct", path: "api" });
  });

  it("the hc fallback runs fleetctl term serve --detach through hc exec, on the terminal's machine", async () => {
    const asked: string[][] = [];
    const hc = async (a: string[]) => {
      asked.push(a);
      return {
        code: 0,
        stdout: record(asked.length === 1 ? 6100 : 7100, "hct"),
        stderr: "",
      };
    };
    expect(await tb.findViaHc("t7", true, { hc })).toEqual({
      port: 6100,
      token: "hct",
      path: "hc",
    });
    expect(asked[0]?.[0]).toBe("exec");
    expect(asked[0]).not.toContain("--on");
    expect(asked[0]?.slice(-6)).toEqual([
      "term",
      "serve",
      "t7",
      "--detach",
      "--json",
      "--look-only",
    ]);

    asked.length = 0;
    expect(await tb.findViaHc("pc/t9", true, { hc })).toEqual({
      port: 7100,
      token: "hct",
      path: "hc",
    });
    expect(asked[0]?.slice(0, 3)).toEqual(["exec", "--on", "pc"]);
    expect(asked[0]).toContain("t9");
    expect(asked[1]).not.toContain("--on pc");
    expect(asked[1]?.slice(-9)).toEqual([
      "serve",
      "--on",
      "pc",
      "--remote-port",
      "6100",
      "--token",
      "hct",
      "--detach",
      "--json",
    ]);
  });

  it("connects through the herdr API when it works, through hc when it does not, and says why", async () => {
    const urls: string[] = [];
    const connect = async (url: string) => {
      urls.push(url);
      return fakeSocket([]).ws;
    };
    const api = async () => ({ port: 5001, token: "a b", path: "api" });
    const hcFind = async () => ({ port: 5002, token: "h", path: "hc" });
    const one = await tb.connectBridge("t7", true, { connect, api, hcFind });
    expect(one.path).toBe("api");
    expect(one.failed).toBeNull();
    expect(urls).toEqual(["ws://127.0.0.1:5001/?token=a%20b"]);

    const broken = async () => {
      throw new Error("herdr does not list t7");
    };
    const two = await tb.connectBridge("t7", true, {
      connect,
      api: broken,
      hcFind,
      offset: 120,
    });
    expect(two.path).toBe("hc");
    expect(two.failed).toBe("herdr does not list t7");
    expect(urls.at(-1)).toBe("ws://127.0.0.1:5002/?token=h&offset=120");

    // A labelled bridge that no longer answers also falls back.
    const refusing = async (url: string) => {
      if (url.includes(":5001/")) throw new Error("connection refused");
      return fakeSocket([]).ws;
    };
    const three = await tb.connectBridge("t7", true, {
      connect: refusing,
      api,
      hcFind,
    });
    expect(three.path).toBe("hc");
    expect(three.failed).toBe("the bridge did not take the connection");

    await expect(
      tb.connectBridge("t7", true, {
        connect,
        api: broken,
        hcFind: async () => {
          throw new Error("hc: no fleetctl");
        },
      }),
    ).rejects.toThrow(
      "herdr API: herdr does not list t7; hc fallback: hc: no fleetctl",
    );
  });

  it("keeps the screen as bytes: RIS starts it over, a split character is whole, a long history is cut at a line", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const dec = (b: Uint8Array) => new TextDecoder().decode(b);
    let s = tb.applyOutput(new Uint8Array(0), enc("one\n"));
    s = tb.applyOutput(s, enc("two\n"));
    expect(dec(s)).toBe("one\ntwo\n");
    s = tb.applyOutput(s, enc("\x1bcfresh\n"));
    expect(dec(s)).toBe("fresh\n");
    const tick = enc("❯");
    s = tb.applyOutput(s, tick.slice(0, 1));
    s = tb.applyOutput(s, tick.slice(1));
    expect(dec(s)).toBe("fresh\n❯");
    const cut = tb.applyOutput(new Uint8Array(0), enc("aaaa\nbbbb\ncccc\n"), 8);
    expect(dec(cut)).toBe("cccc\n");
  });

  it("reads a socket message whatever form the app hands it over in, and decodes UTF-8 without Buffer", () => {
    const raw = new TextEncoder().encode("tick ❯ é 😀");
    const want = Array.from(raw);
    expect(Array.from(tb.asBytes(raw))).toEqual(want);
    expect(Array.from(tb.asBytes(raw.buffer.slice(0)))).toEqual(want);
    expect(Array.from(tb.asBytes(want))).toEqual(want);
    expect(Array.from(tb.asBytes(new DataView(raw.buffer)))).toEqual(want);
    expect(Array.from(tb.asBytes("tick ❯ é 😀"))).toEqual(want);
    expect(tb.asBytes(42)).toBeNull();
    expect(tb.asBytes(undefined)).toBeNull();
    expect(tb.utf8(raw)).toBe("tick ❯ é 😀");
    // A cut or broken sequence is U+FFFD, never a throw.
    expect(tb.utf8(raw.slice(0, 6))).toBe("tick \uFFFD");
    expect(tb.utf8(new Uint8Array([0x61, 0xff, 0x62]))).toBe("a\uFFFDb");
  });

  it("splits frames off the wire and keeps a partial one for the next read", () => {
    const a = encodeFrame(FRAME.OUTPUT, "hi");
    const b = encodeFrame(FRAME.EXIT, '{"code":0}');
    const both = tb.concatBytes(a, b);
    const first = tb.takeFrames(both.slice(0, a.length + 3));
    expect(first.frames.map((f: { kind: number }) => f.kind)).toEqual([1]);
    expect(first.rest.length).toBe(3);
    const second = tb.takeFrames(
      tb.concatBytes(first.rest, both.slice(a.length + 3)),
    );
    expect(second.frames.map((f: { kind: number }) => f.kind)).toEqual([2]);
    expect(second.rest.length).toBe(0);
  });

  it("the peek shows the bridge's output and says it is live via the herdr API", async () => {
    mock.setTerminalsList([
      {
        address: "t7",
        name: "shell",
        state: "live",
        cols: 80,
        rows: 24,
        labels: { "fleet.bridge": label(5101, "pk") },
      },
    ]);
    const sock = fakeSocket([
      encodeFrame(
        FRAME.HELLO,
        JSON.stringify({ offset: 0, folder: "/w", shell: ["zsh"] }),
      ),
      encodeFrame(FRAME.OUTPUT, "first line\n$ "),
    ]);
    mock.setWebSocketConnect(async () => sock.ws);
    mock.setProps({ role: "termpeek", terminal: "t7", overlay: "o1" });
    const view = new tp.TermPeek();
    const f = fakeCx();
    view.init(f.cx);
    const done = f.settle();
    for (let i = 0; i < 20 && view.lines.length < 2; i++) await Bun.sleep(5);
    expect(view.path).toBe("api");
    expect(view.lines).toEqual(["first line", "$"]);
    expect(mock.wsUrls).toEqual(["ws://127.0.0.1:5101/?token=pk"]);
    expect(tb.pathText(view.path)).toBe("live via herdr API");
    expect(tp.liveNote(view, null)).not.toContain("failed");
    expect(() => view.render(f.cx)).not.toThrow();
    view.close();
    await done;
    expect(sock.closed()).toBe(true);
  });

  it("with the herdr API path off the peek opens through the hc fallback and says why", async () => {
    tb.setApiOff(true);
    mock.setTerminalsList([
      { address: "t7", name: "shell", state: "live", labels: {} },
    ]);
    // `hc exec` reaches the exec stand-in (test/herdr-mod-mock.ts); hcThrough lists what went through hc.
    mock.hcThrough.length = 0;
    mock.setExecHandler(async () => ({
      code: 0,
      stdout: record(5201, "hk"),
      stderr: "",
    }));
    const hcAsked = mock.hcThrough;
    const sock = fakeSocket([encodeFrame(FRAME.OUTPUT, "via hc\n")]);
    mock.setWebSocketConnect(async () => sock.ws);
    mock.setProps({ role: "termpeek", terminal: "t7", overlay: "o2" });
    const view = new tp.TermPeek();
    const f = fakeCx();
    view.init(f.cx);
    const done = f.settle();
    for (let i = 0; i < 20 && view.lines.length < 1; i++) await Bun.sleep(5);
    expect(view.path).toBe("hc");
    expect(view.lines).toEqual(["via hc"]);
    expect(hcAsked[0]?.[0]).toBe("exec");
    expect(hcAsked[0]).toContain("--detach");
    expect(mock.wsUrls).toEqual(["ws://127.0.0.1:5201/?token=hk"]);
    expect(tb.pathText(view.path)).toBe("live via hc fallback");
    expect(tp.liveNote(view, null)).toContain(
      "herdr API failed (the herdr API path is turned off",
    );
    expect(() => view.render(f.cx)).not.toThrow();
    view.close();
    await done;
  });

  it("closing the overlay any way (Esc, overlay.close) stops the peek's socket and reconnects", async () => {
    // The proof window showed it: a peek closed by overlay.close kept reconnecting and restarted the bridge.
    const Main = (await import(pathToFileURL(joinPath(p, dir, "main.js")).href))
      .default;
    mock.setTerminalsList([
      {
        address: "t7",
        state: "live",
        labels: { "fleet.bridge": label(5301, "mk") },
      },
    ]);
    const sock = fakeSocket([encodeFrame(FRAME.OUTPUT, "x\n")]);
    mock.setWebSocketConnect(async () => sock.ws);
    const props = { role: "termpeek", terminal: "t7", overlay: "o9" };
    mock.setProps(props);
    const view = new Main();
    const f = fakeCx();
    view.init(props, f.cx);
    const done = f.settle();
    for (let i = 0; i < 20 && view.part.lines.length < 1; i++)
      await Bun.sleep(5);
    expect(view.part.path).toBe("api");
    await view.close(f.cx);
    await done;
    expect(view.part.closed).toBe(true);
    expect(sock.closed()).toBe(true);
    expect(mock.wsUrls).toHaveLength(1);
  });

  it("the path chip has a colour per path and the words say it too", () => {
    expect(tp.pathTone("api")).not.toBe(tp.pathTone("hc"));
    expect(tp.pathTone("hc")).not.toBe(tp.pathTone("read"));
    expect(tb.pathText("read")).toBe("no bridge: hc read every second");
    expect(tb.pathText(null)).toBe("connecting…");
  });

  it("the Task panel's live shell (P22.SS2.SH1.T2) finds its full bridge the same two ways and says which", async () => {
    const bc = await import(
      pathToFileURL(joinPath(p, dir, "bridgeclient.js")).href
    );
    const sh = await import(
      pathToFileURL(joinPath(p, dir, "termshell.js")).href
    );
    const asked: Array<[string, boolean]> = [];
    const connect = async () =>
      fakeSocket([encodeFrame(FRAME.OUTPUT, "$ ")]).ws;
    const hcFind = async (addr: string, lookOnly: boolean) => {
      asked.push([addr, lookOnly]);
      return { port: 5002, token: "h", path: "hc" };
    };
    const api = async (addr: string, lookOnly: boolean) => {
      asked.push([addr, lookOnly]);
      return { port: 5001, token: "a", path: "api" };
    };

    const viaApi = new bc.BridgeView(
      bc.ensureBridge("t9", {
        lookOnly: false,
        deps: { connect, api, hcFind },
      }),
      { lookOnly: false },
    );
    void viaApi.run();
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual([["t9", false]]); // the full bridge, not the look-only one
    expect(viaApi.path).toBe("api");
    expect(viaApi.text).toBe("$ ");
    expect(sh.shellStatus(viaApi)).toBe(
      "Live. Closing this window leaves the shell running.",
    );
    viaApi.close();

    const viaHc = new bc.BridgeView(
      bc.ensureBridge("t9", {
        lookOnly: false,
        deps: {
          connect,
          api: async () => {
            throw new Error("the herdr API path is turned off");
          },
          hcFind,
        },
      }),
      { lookOnly: false },
    );
    void viaHc.run();
    await new Promise((r) => setTimeout(r, 20));
    expect(viaHc.path).toBe("hc");
    expect(viaHc.send("ls\r")).toBe(true);
    expect(sh.shellStatus(viaHc)).toBe(
      "Live. herdr API failed (the herdr API path is turned off); connected through hc instead. Closing this window leaves the shell running.",
    );
    viaHc.close();
    expect(sh.shellStatus({ exit: { code: 0 } })).toBe(
      "The shell ended (code 0)",
    );
  });
});
