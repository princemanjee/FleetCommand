// Task P30.SS1.SH1.T133: the owner's lines to the First Mate and the Orchestrator after a layout switch. It drops the
// window's views, and what they waited for never answers: the run that gave the lines stayed "running" for good, every
// later call joined it, and no line went out until the app was started again. The new views take over: no line is lost,
// one whose arrival is not known is marked and never typed twice, and the order stays oldest first.
// The window's timer, its programs and the backup's files are stand-ins; all words are made up.
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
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
const mate = await load("mateline.js");
const G = globalThis as Any;
// Taken once the mod is loaded: Bun 1.4.2 shares the modules between files, and a global first made after this is removed at
// the end, so the next file would clear another object than the one the modules hold.
const putBack = keepModState();
const timerBefore = G.__fvTimer;
const CHATS = ["fm:first-mate", "fm:orchestrator"];
const chatsBefore = CHATS.map((k) => G.__fvLocalChat[k]);

/** Nothing of this file, or of the one before it, stays in the lanes and the chats. */
function empty() {
  G.__fvMateLines.running.clear();
  G.__fvMateLines.keeping.clear();
  for (const k of CHATS) delete G.__fvLocalChat[k];
}
afterAll(() => {
  setSystemTime();
  open.yes = false;
  empty();
  CHATS.forEach((k, i) => {
    if (chatsBefore[i]) G.__fvLocalChat[k] = chatsBefore[i];
  });
  keep.setBackupForTest(null);
  G.__fvTimer = timerBefore;
  resetHcHandler();
  putBack();
});

const OK: ExecResult = { code: 0, stdout: "", stderr: "" };
const tick = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** The timers the views on show lent; those of dropped views never fire. */
let waits: { ms: number; f: () => void }[] = [];
let open = { yes: false };
function openViews() {
  open.yes = false;
  const me = { yes: true };
  open = me;
  waits = [];
  lib.lendTimer(
    { timer: { after: (ms: number, f: () => void) => waits.push({ ms, f }) } },
    () => me.yes,
  );
}
async function pass(ms: number) {
  const due = waits.filter((w) => w.ms === ms);
  waits = waits.filter((w) => w.ms !== ms);
  for (const w of due) w.f();
  await tick();
}
/** A layout switch: the views go with what they waited for, and new ones begin. */
async function switchLook() {
  openViews();
  await keep.startOwnerInputs();
}

let files = new Map<string, string>();
const written = () => [...files.values()].join("\n");
/** The backup's files, held here. A write of `stuck` words waits for `answerWrite`. */
let stuck = "";
let answerWrite: (() => void) | null = null;
const backup = () =>
  core.makeBackup({
    dir: "/kept",
    list: async () => [],
    read: async (f: string) => files.get(f) ?? null,
    write: async (f: string, text: string, was: string | null) => {
      if (stuck && text.includes(stuck))
        await new Promise<void>((r) => {
          answerWrite = r;
        });
      if ((files.get(f) ?? null) !== was) throw new Error("stale");
      files.set(f, text);
    },
    mkdir: async () => {},
  });

type Answer = (r: { ok: boolean }) => void;
/** What was typed into which lane, in order; a line named in `hang` waits for `answer`. */
let typed: string[] = [];
let hang = new Set<string>();
let answers = new Map<string, Answer>();
/** The chat's part (chat.js typeKeptLine): its line says "sending" from the moment it is typed. */
const send = (s: Any): Promise<{ ok: boolean }> => {
  const line = chatLine(s.input.id, s.input.to);
  line.wait = "sending";
  typed.push(s.input.text);
  const done = (ok: boolean) => {
    if (ok) {
      keep.sentOk(s.input.id);
      line.wait = null;
      line.delivered = "now";
    }
    return { ok };
  };
  if (!hang.has(s.input.text)) return Promise.resolve(done(true));
  return new Promise((r) => {
    answers.set(s.input.text, (a) => r(done(a.ok)));
  });
};
const chatLine = (id: string, to: string) => lib.localLine(`fm:${to}`, id);

let clock = 0;
/** The owner writes a line: it is kept, and shown in the chat. */
async function write(text: string, to = "first-mate", wait = "sending") {
  setSystemTime(new Date(Date.UTC(2026, 11, 28, 12, 0, clock++)));
  const id: string = await mate.keepMateLine({ to, text });
  lib.logLocalChat(`fm:${to}`, { to, text, input: id, wait });
  return id;
}
const ORCH = () => mate.ORCHESTRATOR_LANE;
/** What the owner reads under the line. */
const says = (id: string, to = "first-mate") =>
  String(lib.sentLineState(chatLine(id, to))?.text);
/** One call of the chat's; never awaited, for a run that never ends must fail a test and not hang it. */
const give = async (lane: string | null) => {
  mate.giveMateLines(lane, send);
  await tick();
};
const waitingTexts = () => mate.mateLines().map((s: Any) => s.input.text);

beforeEach(() => {
  empty();
  setTerminalsList([]); // what an earlier test file left running is no agent of these tests
  files = new Map();
  stuck = "";
  answerWrite = null;
  typed = [];
  hang = new Set();
  answers = new Map();
  clock = 0;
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
  openViews();
});

describe("lines to the First Mate after a layout switch", () => {
  it("a send that never ends holds nothing back: its line is marked, the next one arrives", async () => {
    const a = await write("one");
    hang.add("one");
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["one"]);
    await switchLook();
    const b = await write("two");
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["one", "two"]);
    expect(keep.inputState(b).delivered).toBeTruthy();
    // Whether the first arrived is not known: said to the owner, and never typed twice.
    expect(chatLine(a, "first-mate").wait).toBe(null);
    expect(says(a)).toBe(
      "May have arrived: the window changed while it was typed. Look in its terminal; it is not typed again.",
    );
    await switchLook();
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["one", "two"]);
  });

  it("the mark needs no second line, and holds after the app is started again", async () => {
    const a = await write("one");
    hang.add("one");
    mate.giveMateLines(null, send);
    await tick();
    await switchLook();
    expect(waitingTexts()).toEqual([]); // the chat's look every 3 s
    expect(says(a)).toContain("Look in its terminal");
    await tick();
    const all = written()
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l));
    const again = core.standing(
      all.filter((x: Any) => !x.receipt),
      all.filter((x: Any) => x.receipt),
    );
    expect(again).toHaveLength(1);
    expect(again[0].superseded).toContain("Look in its terminal");
  });

  it("the lines behind it go out in order, each once", async () => {
    await write("one");
    await write("two");
    await write("three");
    hang.add("one");
    mate.giveMateLines(null, send);
    await tick();
    await switchLook();
    await write("four");
    const run = mate.giveMateLines(null, send);
    expect(mate.giveMateLines(null, send)).toBe(run);
    await tick();
    expect(typed).toEqual(["one", "two", "three", "four"]);
    expect(waitingTexts()).toEqual([]);
  });

  it("a line the core held past its time is marked too, though its run went on without it", async () => {
    const a = await write("one");
    hang.add("one");
    const run = mate.giveMateLines(null, send);
    await tick();
    await pass(mate.HOLD_MS);
    await run;
    expect(says(a)).not.toContain("Look in its terminal"); // these views still wait for it
    await switchLook();
    await write("two");
    await give(null);
    expect(typed).toEqual(["one", "two"]);
    expect(says(a)).toContain("Look in its terminal");
  });

  it("a line that was only looked at, and not typed, goes out after the switch", async () => {
    // The First Mate was away: the chat says "kept" until an agent is found, and types only then.
    const a = await write("one", "first-mate", "away");
    const looks: string[] = [];
    mate.giveMateLines(null, (s: Any) => {
      looks.push(s.input.text);
      return new Promise(() => {});
    });
    await tick();
    expect(looks).toEqual(["one"]);
    await switchLook();
    await write("two");
    await give(null);
    expect(typed).toEqual(["one", "two"]);
    expect(keep.inputState(a).delivered).toBeTruthy();
  });

  it("the old views' run ends: a late answer sends nothing more, and says that the line arrived", async () => {
    const a = await write("one");
    await write("two");
    hang.add("one");
    hang.add("two");
    mate.giveMateLines(null, send);
    await tick();
    await switchLook();
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["one", "two"]);
    answers.get("one")?.({ ok: true });
    await tick();
    expect(typed).toEqual(["one", "two"]);
    expect(keep.inputState(a).delivered).toBeTruthy();
    // The run of the new views is still the one that later calls join.
    await write("three");
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["one", "two"]);
    answers.get("two")?.({ ok: true });
    await tick();
    expect(typed).toEqual(["one", "two", "three"]);
  });

  it("while the views stay, a slow send is joined and never marked", async () => {
    const a = await write("one");
    hang.add("one");
    const run = mate.giveMateLines(null, send);
    await tick();
    await write("two");
    expect(mate.giveMateLines(null, send)).toBe(run);
    await tick();
    expect(typed).toEqual(["one"]);
    expect(says(a)).toBe("Sending…");
    answers.get("one")?.({ ok: true });
    await run;
    expect(typed).toEqual(["one", "two"]);
  });

  it("what a FleetView from before this change left running is taken over as well", async () => {
    const a = await write("one");
    keep.inputState(a).busy = true;
    G.__fvMateLines.running.set(null, new Promise(() => {}));
    await write("two");
    mate.giveMateLines(null, send);
    await tick();
    expect(typed).toEqual(["two"]);
    expect(says(a)).toContain("Look in its terminal");
  });
});

/** A line pressed just before the switch: its write into the backup gets no answer until `answerWrite` is called. */
async function cutWrite(start: () => Promise<string>) {
  setSystemTime(new Date(Date.UTC(2026, 11, 28, 12, 0, clock++)));
  stuck = "cut";
  const pressed = start();
  await tick();
  expect(answerWrite).toBeTruthy();
  const answer = answerWrite as () => void;
  stuck = "";
  answerWrite = null;
  // The new views write into the backup of their own.
  keep.setBackupForTest(backup(), { keepStates: true });
  return { pressed, answer };
}

describe("a line whose write into the backup had not ended at the switch", () => {
  for (const to of ["first-mate", "orchestrator"])
    it(`to the ${to}: it goes out first and once, also when the old write answers later`, async () => {
      const lane = mate.laneOf(to);
      const { pressed, answer } = await cutWrite(() =>
        mate.keepMateLine({ to, text: "the cut line" }),
      );
      lib.logLocalChat(`fm:${to}`, {
        to,
        text: "the cut line",
        wait: "sending",
      });
      // What the caller of the old views does once its write answers (chat.js sendFirstMate).
      const caller = pressed.then(() => mate.giveMateLines(lane, send));
      await switchLook();
      const [first] = mate.mateLines(lane);
      expect(first.input.text).toBe("the cut line");
      lib.localChat(`fm:${to}`)[0].input = first.input.id; // chat.js keptLine
      await write("the next line", to);
      mate.giveMateLines(lane, send);
      await tick();
      expect(typed).toEqual(["the cut line", "the next line"]);
      expect(written()).toContain("the cut line");
      answer();
      caller.catch(() => {});
      await tick();
      expect(await pressed).toBe(first.input.id);
      expect(keep.inputState(first.input.id).delivered).toBeTruthy();
      expect(typed).toEqual(["the cut line", "the next line"]);
      await switchLook();
      mate.giveMateLines(lane, send);
      await tick();
      expect(typed).toEqual(["the cut line", "the next line"]);
    });

  it("into an agent's terminal: the new views type it, and its old caller does not", async () => {
    let callers = 0;
    const { pressed, answer } = await cutWrite(() =>
      keep.keepInput({
        kind: "terminal",
        where: "local:demo",
        to: "cmd-a",
        text: "the cut line",
        act: { type: "terminal" },
      }),
    );
    pressed.then(() => callers++);
    await switchLook();
    await tick();
    const all = keep.waitingInputs((x: Any) => x.kind === "terminal");
    expect(all).toHaveLength(1);
    // Sent by the new views: no agent of that name runs here, so it waits and goes again.
    expect(all[0].err).toContain("not running");
    answer();
    await tick();
    expect(callers).toBe(0);
    expect(keep.waitingInputs((x: Any) => x.kind === "terminal")).toEqual(all);
  });

  it("a line for the agent on show, which is typed only once: it says that it was not sent", async () => {
    const { pressed, answer } = await cutWrite(() =>
      keep.keepInput({
        kind: "terminal",
        where: "local:demo",
        to: "cmd-a",
        terminal: "t4",
        text: "the cut line",
      }),
    );
    await switchLook();
    const [line] = keep.terminalLines({ address: "t4", name: "cmd-a" });
    expect(lib.sentLineState(line).text).toBe(
      "Not delivered: the window changed before it was sent",
    );
    // Its caller is the only one that types it, should the write answer after all.
    answer();
    keep.sentOk(await pressed);
    const [now] = keep.terminalLines({ address: "t4", name: "cmd-a" });
    expect(lib.sentLineState(now).text).toBe("Delivered");
  });
});

describe("the First Mate and the Orchestrator", () => {
  it("neither waits for the other, before the switch and after it", async () => {
    const o = await write("to the bridge", "orchestrator");
    hang.add("to the bridge");
    mate.giveMateLines(ORCH(), send);
    await tick();
    await write("one");
    await give(null);
    expect(typed).toEqual(["to the bridge", "one"]);
    await switchLook();
    await write("two");
    await give(null);
    await write("again to the bridge", "orchestrator");
    await give(ORCH());
    expect(typed).toEqual([
      "to the bridge",
      "one",
      "two",
      "again to the bridge",
    ]);
    expect(says(o, "orchestrator")).toContain("Look in its terminal");
  });
});
