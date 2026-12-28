// Task P30.SS2.SH4.T13: the owner, 28 Dec, "it doesnt work to type from PC to mac". A key typed into another machine's
// terminal before its bridge was connected was dropped without a word, and so was a line the core refused. What is typed
// is now kept until a bridge takes it, a line that did not go is named in red and can be sent again, and one that may have
// arrived is never sent twice. The head shows whose terminal it is by the crew list's short name. Herdr, the WebSocket
// and the bridge are stand-ins; no terminal is touched.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { decodeFrames, encodeFrame, FRAME } from "../src/term-bridge.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, dir, f)).href);

/** A bridge's socket: `say` hands the view a frame, `drop` ends the connection; `text()` is what was typed into it. */
function bridge(answers = true) {
  const queue: Uint8Array[] = [
    encodeFrame(FRAME.HELLO, JSON.stringify({ offset: 0, answers })),
    encodeFrame(FRAME.OUTPUT, "$ "),
  ];
  const writes: Uint8Array[] = [];
  let ended = false;
  let wake = () => {};
  const inputs = () =>
    writes.flatMap((w) => decodeFrames(w)).filter((f) => f.kind === 5);
  return {
    say: (kind: number, data: object) => {
      queue.push(encodeFrame(kind, JSON.stringify(data)));
      wake();
    },
    drop: () => {
      ended = true;
      wake();
    },
    text: () => inputs().map((f) => Buffer.from(f.data).toString()),
    ws: {
      read: async () => {
        while (queue.length === 0 && !ended)
          await new Promise<void>((go) => {
            wake = go;
          });
        const next = queue.shift();
        if (next === undefined) throw new Error("the connection was cut");
        return next;
      },
      write: async (b: Uint8Array) => {
        if (ended) throw new Error("not connected");
        writes.push(b);
      },
      close: async () => {
        ended = true;
        wake();
      },
    },
  };
}

/** A view context whose waits last a hundredth of what they ask for, and whose ticks the test fires. */
function fakeCx() {
  const ticks: Array<(cx: unknown) => void> = [];
  const cx = {
    timer: {
      every: (_ms: number, fn: (cx: unknown) => void) => {
        ticks.push(fn);
        return { cancel: () => ticks.splice(ticks.indexOf(fn), 1) };
      },
      after: (ms: number, fn: (cx: unknown) => void) => {
        const t = setTimeout(() => fn(cx), ms / 100);
        return { cancel: () => clearTimeout(t) };
      },
    },
    spawn: (fn: (cx: unknown) => Promise<unknown>) => void fn(cx),
    notify: () => {},
    stop_propagation: () => {},
    focus_handle: () => ({ focus: () => {}, is_focused: () => true }),
    read_from_clipboard: () => null,
  };
  return { cx, tick: () => [...ticks].map((f) => f(cx)) };
}

async function until(f: () => boolean, what: string) {
  for (let i = 0; i < 400 && !f(); i++) await Bun.sleep(5);
  if (!f()) throw new Error(`never: ${what}`);
}
const type = (view: Mod, cx: unknown, s: string) => {
  for (const ch of s)
    view.key({ key: ch === "\r" ? "enter" : ch === " " ? "space" : ch }, cx);
};
const listed = (address: string, more = {}) => ({
  address,
  state: "live",
  labels: {
    "fleet.bridge": JSON.stringify({ port: 5101, token: "tk", state: "live" }),
  },
  ...more,
});

let bc: Mod;
let tp: Mod;
let sh: Mod;
beforeAll(async () => {
  mock.resetSharedStore();
  bc = await load("bridgeclient.js");
  tp = await load("termpeek.js");
  sh = await load("termshell.js");
});
afterEach(() => {
  mock.setRecordElements(false);
  mock.resetHcHandler();
  mock.resetWebSocketConnect();
  mock.setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  mock.setTerminalsList([]);
  mock.setAgentsList([]);
  mock.setProps({});
  mock.openOverlayCalls.length = 0;
  mock.notifyCalls.length = 0;
});

function peek(address = "t7") {
  mock.setTerminalsList([listed(address)]);
  mock.setProps({ role: "termpeek", terminal: address, overlay: "o1" });
  const view = new tp.TermPeek();
  const f = fakeCx();
  view.init(f.cx);
  return { view, ...f };
}
const bad = (view: Mod) =>
  bc
    .typedNotes(view.typed)
    .filter((n: { tone: string }) => n.tone === "bad")
    .map((n: { text: string }) => n.text);

describe("the terminal view keeps what is typed (P30.SS2.SH4.T13)", () => {
  it("before the connection: drawn at the prompt, then sent once, in order", async () => {
    const b = bridge();
    let answer: (ws: unknown) => void = () => {};
    mock.setWebSocketConnect(
      () =>
        new Promise((go) => {
          answer = go as never;
        }),
    );
    const { view, cx } = peek();
    await until(() => mock.wsUrls.length === 1, "a connect");
    type(view, cx, "echo onx");
    view.key({ key: "backspace" }, cx);
    type(view, cx, "e\recho two\rhal");
    expect(tp.liveNote(view, null)).toStartWith(
      "Connecting: what you type is kept and sent",
    );
    expect(view.typed.shown()).toBe("echo one ⏎ echo two ⏎ hal");
    expect(b.text()).toEqual([]);
    answer(b.ws);
    await until(() => b.text().length === 3, "what was typed");
    expect(b.text()).toEqual(["echo one\r", "echo two\r", "hal"]);
    expect(view.typed.shown()).toBe("hal");
    type(view, cx, "f\r");
    await until(() => b.text().length === 5, "the rest");
    expect(b.text().join("")).toBe("echo one\recho two\rhalf\r");
    view.close();
  });

  it("after a drop: the half-typed line and what follows go over the next connection; a line with no answer is not sent twice", async () => {
    const one = bridge();
    const two = bridge();
    let go: (ws: unknown) => void = () => {};
    let n = 0;
    mock.setWebSocketConnect(() =>
      n++ === 0
        ? Promise.resolve(one.ws)
        : new Promise((ok) => {
            go = ok as never;
          }),
    );
    const { view, cx } = peek();
    await until(() => view.lines.length > 0, "a screen");
    type(view, cx, "known\rmaybe\rhal");
    await until(() => one.text().join("").endsWith("hal"), "the keys");
    // Frame numbers count each frame the view wrote, so the first line's frame is found by its Enter.
    const at = one.text().findIndex((t) => t.endsWith("\r")) + 1;
    one.say(FRAME.SENT, { n: at, ok: true });
    await until(() => view.typed.sent.length === 1, "the answer");
    one.drop();
    await until(() => n === 2, "a new connect");
    expect(view.path).toBeNull();
    type(view, cx, "f\r");
    expect(bad(view)).toEqual([
      'Not known whether it arrived: "maybe". Look at the screen before you type it again.',
    ]);
    go(two.ws);
    await until(() => two.text().length > 0, "the kept line");
    await Bun.sleep(20);
    expect(two.text().join("")).toBe("half\r");
    view.close();
  });

  it("no bridge comes: the line is named as NOT sent, kept, and goes once on Send again", async () => {
    mock.setWebSocketConnect(async () => {
      throw new Error("connection refused");
    });
    mock.setHcHandler(async () => ({ code: 1, stdout: "", stderr: "no hc" }));
    const { view, cx } = peek();
    type(view, cx, "one\r");
    await until(() => view.path === "read", "the fallback");
    type(view, cx, "two\rthr");
    expect(bad(view)[0]).toStartWith('NOT sent: "one", "two" (');
    expect(view.draft).toBe("thr");
    // Plain words, the same in the chip, the note and the red line; the socket's own words are not in the view.
    expect(tp.liveNote(view, null)).toStartWith(
      "Not connected (no connection could be made). A line typed now is not sent.",
    );
    mock.setRecordElements(true);
    const words = JSON.stringify(
      all(view.render(cx)).flatMap((el) =>
        el.__ops
          .filter(([n, a]) => n === "child" && typeof a[0] === "string")
          .map(([, a]) => a[0]),
      ),
    );
    mock.setRecordElements(false);
    expect(words).toContain('"not connected"');
    expect(words).not.toContain("connecting");
    expect(words).not.toContain("refused");
    const b = bridge();
    mock.setWebSocketConnect(async () => b.ws);
    view.again(cx);
    await until(() => b.text().join("").endsWith("thr"), "the lines");
    await Bun.sleep(20);
    expect(b.text().join("")).toBe("one\rtwo\rthr");
    expect(bad(view)).toEqual([]);
    view.close();
  });

  it("a line the core refuses is NOT sent, with why; Send again puts it before the line being typed", async () => {
    const b = bridge();
    mock.setWebSocketConnect(async () => b.ws);
    const { view, cx } = peek();
    await until(() => view.lines.length > 0, "a screen");
    type(view, cx, "yes\r");
    await until(() => b.text().join("") === "yes\r", "the line");
    b.say(FRAME.SENT, {
      n: b.text().length,
      ok: false,
      sure: true,
      kind: "blocked",
      why: "blocked",
    });
    await until(() => bad(view).length === 1, "the refusal");
    expect(bad(view)[0]).toContain('NOT sent: "yes" (the agent asks a');
    type(view, cx, "ab");
    await until(() => b.text().join("") === "yes\rab", "the next line");
    view.again(cx);
    await until(() => b.text().join("").endsWith("yes\rab"), "the resend");
    // The half line is taken back on the bridge, so the line that goes is the refused one alone.
    expect(b.text().join("")).toBe("yes\rab\u007f\u007fyes\rab");
    view.close();
  });

  it("time decides: a connection that never answers, a line with no answer, a bridge too old to answer", () => {
    let now = 0;
    const typed = new bc.TypedLines({ now: () => now });
    typed.type("ls\r");
    now = bc.CONNECT_WAIT_MS - 1;
    typed.tick();
    expect(typed.notSent).toEqual([]);
    now++;
    typed.tick();
    expect(bc.typedNotes(typed)[0].text).toBe(
      'NOT sent: "ls" (there is no connection).',
    );
    // It connects late: what was said not to be sent stays so until the person sends it.
    const b = bridge();
    typed.connected(b.ws);
    typed.hello({ answers: true });
    expect(b.text()).toEqual([]);
    typed.clear();
    typed.type("pwd\r");
    now += 2000;
    typed.tick();
    expect(bc.typedNotes(typed)).toEqual([
      { tone: "dim", text: 'Waiting for the terminal to take "pwd".' },
    ]);
    now += 95_000;
    typed.tick();
    expect(bc.typedNotes(typed)[0].text).toStartWith("Not known whether");
    typed.answer({ n: 1, ok: true });
    expect(bc.typedNotes(typed)).toEqual([]);

    const old = new bc.TypedLines({ now: () => now });
    old.connected(bridge(false).ws);
    old.hello({});
    old.type("ls\r");
    now += 2000;
    old.tick();
    expect(old.sent).toEqual([]);
    expect(bc.typedNotes(old)).toEqual([]);
  });

  it("a write that fails is not lost: the line waits and goes over the next connection", async () => {
    const typed = new bc.TypedLines();
    const broken = bridge();
    broken.drop();
    typed.connected(broken.ws);
    typed.type("ls\r");
    await until(() => typed.ws === null, "the drop");
    expect(typed.shown()).toBe("ls ⏎ ");
    const b = bridge();
    typed.connected(b.ws);
    await until(() => b.text().length > 0, "the line");
    expect(b.text()).toEqual(["ls\r"]);
  });

  it("a view closed with a line that still waits says that it was not sent", () => {
    mock.setWebSocketConnect(() => new Promise(() => {}));
    const { view, cx } = peek();
    type(view, cx, "ls\r");
    view.close();
    expect(mock.notifyCalls.at(-1)?.title).toBe("NOT sent to t7");
  });

  it("the Task panel's shell keeps keys typed while its shell is still being found", async () => {
    let opened: () => void = () => {};
    const b = bridge();
    mock.setWebSocketConnect(async () => b.ws);
    mock.setExecHandler(async () => {
      await new Promise<void>((go) => {
        opened = go;
      });
      mock.setTerminalsList([listed("t9")]);
      return { code: 0, stdout: '{"terminal":"t9"}', stderr: "" };
    });
    mock.setProps({ role: "termshell", task: "P1.SS1.SH1.T1" });
    const view = new sh.TermShell();
    const f = fakeCx();
    view.init(f.cx);
    type(view, f.cx, "git status\r");
    expect(view.typed.shown()).toBe("git status ⏎ ");
    await until(() => opened.name !== "opened", "term open");
    opened();
    await until(() => b.text().length > 0, "the line");
    expect(b.text()).toEqual(["git status\r"]);
    expect(() => view.render(f.cx)).not.toThrow();
    view.close();
  });
});

type El = { __ops: Array<[string, unknown[]]> };
/** Every element drawn under `root`, in order. */
function all(root: unknown): El[] {
  const el = root as El;
  if (Array.isArray(root)) return root.flatMap(all);
  if (!Array.isArray(el?.__ops)) return [];
  return [
    el,
    ...el.__ops
      .filter(([n]) => n === "child" || n === "children")
      .flatMap(([, a]) => all(a[0])),
  ];
}
const arg = (el: El | undefined, op: string) =>
  el?.__ops.find(([n]) => n === op)?.[1][0];

describe("a crew row opens the terminal of exactly that agent (P30.SS2.SH4.T13)", () => {
  it("two agents whose names differ by one digit: each its own terminal, short name and Task", async () => {
    const lcars = await load("lcars.js");
    const agent = (address: string, task: string) =>
      listed(address, {
        name: `cmd-${task.toLowerCase()}`,
        status: "working",
        labels: {
          "fleet.role": "commander",
          "fleet.class": "claude-code",
          "fleet.task": task,
          "fleet.spacedock": "Harbour",
        },
      });
    const two = [
      { at: "my-mac/t4", task: "P1.SS1.SH1.T2", short: "P1.1.1 T2" },
      { at: "my-mac/t5", task: "P1.SS5.SH1.T2", short: "P1.5.1 T2" },
    ];
    mock.setTerminalsList(two.map((x) => agent(x.at, x.task)));
    mock.setRecordElements(true);
    const drawn = all(new lcars.LcarsSide().render(fakeCx().cx));
    for (const x of two) {
      const row = drawn.find((el) => arg(el, "id") === `lcars-agent-${x.at}`);
      expect(row).toBeDefined();
      (arg(row, "on_click") as (e: unknown, cx: unknown) => void)({}, {});
      expect(mock.openOverlayCalls.at(-1)?.props).toMatchObject({
        role: "termpeek",
        terminal: x.at,
        name: `cmd-${x.task.toLowerCase()}`,
      });
      mock.setProps(mock.openOverlayCalls.at(-1)?.props as never);
      const view = new tp.TermPeek();
      const f = fakeCx();
      view.init(f.cx);
      expect(view.addr).toBe(x.at);
      const head = all(view.render(f.cx)).find(
        (el) => arg(el, "id") === "fv-tp-name",
      );
      expect(arg(head, "child")).toBe(x.short);
      view.close();
    }
  });

  it("the head has the Task's title when the window knows it", () => {
    const row = {
      address: "my-mac/t5",
      name: "cmd-p1.ss5.sh1.t2",
      task: "P1.SS5.SH1.T2",
      p: { tasks: [{ id: "P1.SS5.SH1.T2", title: "Light the pier" }] },
    };
    expect(tp.peekHead("my-mac/t5", row.name, null, [row])).toMatchObject({
      short: "P1.5.1 T2",
      task: "P1.SS5.SH1.T2",
      title: "Light the pier",
    });
    expect(tp.peekHead("my-mac/t9", null, null, [row]).short).toBe("my-mac/t9");
    // The agent's own machine sent no plan: another machine's copy of the same project has the title, no other project.
    const bare = { ...row, p: { name: "Harbour", tasks: [] } };
    const plan = (name: string, title: string) => ({
      name,
      planItems: [{ id: "P1.SS5.SH1.T2", title }],
    });
    const projects = [plan("Orchard", "Prune"), plan("harbour", "Light it")];
    expect(
      tp.peekHead("my-mac/t5", row.name, null, [bare], projects).title,
    ).toBe("Light it");
  });
});
