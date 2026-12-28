// Task P30.SS1.SH1.T132: the owner's lines while the program that keeps or sends them does not answer. A layout switch or
// a mod reload drops the window's views, and what they were waiting for never answers (lib.js dropAskedRuns): the loop
// that sends lines again stayed "running" for good, so a line not yet delivered waited until the app was restarted.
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
  setHcHandler,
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
const G = globalThis as Any;
// Taken once the mod is loaded: Bun 1.4.2 shares the modules between files, and a global first made after this is removed at
// the end, so the next file would clear another object than the one the modules hold.
const putBack = keepModState();

afterAll(() => {
  setSystemTime();
  closeWindow();
  keep.setBackupForTest(null);
  setTerminalsList([]);
  resetHcHandler();
  putBack();
});

const OK: ExecResult = { code: 0, stdout: "", stderr: "" };
const never = () => new Promise<never>(() => {});
const tick = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** The timers a view lent; `pass()` runs those that wait, as the window does once their time is over. */
let waits: { ms: number; f: () => void }[] = [];
let open = { yes: false };
function openWindow() {
  const me = { yes: true };
  open = me;
  waits = [];
  lib.lendTimer(
    {
      timer: {
        after: (ms: number, f: () => void) => {
          waits.push({ ms, f });
        },
      },
    },
    () => me.yes,
  );
}
function closeWindow() {
  open.yes = false;
  G.__fvTimer = undefined;
}
async function pass(ms: number) {
  setSystemTime(new Date(Date.now() + ms));
  const due = waits.filter((w) => w.ms === ms);
  waits = waits.filter((w) => w.ms !== ms);
  for (const w of due) w.f();
  await tick();
}

/** The backup's files, held here. */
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

/** What each program answers: "ok", "refuses", "missing" (it cannot be started) or "never". */
type Says = "ok" | "refuses" | "missing" | "never";
let program: { say: Says; keep: Says };
let said: string[] = [];
let kept = 0;
const id = (a: string[]) => a[a.indexOf("--input") + 1] as string;
beforeEach(() => {
  files = new Map();
  keep.setBackupForTest(backup());
  program = { say: "ok", keep: "ok" };
  said = [];
  kept = 0;
  setExecHandler(
    async (_c, args = []) => {
      const a = args.map(String);
      const as = async (how: Says, ok: () => ExecResult) => {
        if (how === "never") return never();
        if (how === "missing") throw new Error("program not found");
        return how === "ok"
          ? ok()
          : { code: 1, stdout: "", stderr: "it is down" };
      };
      if (a.includes("say")) {
        said.push(id(a));
        return as(program.say, () => OK);
      }
      if (a.includes("keep")) {
        kept++;
        const ids = a.filter((_x, i) => a[i - 1] === "--id");
        return as(program.keep, () => ({
          ...OK,
          stdout: JSON.stringify(
            ids.map((x) => ({ id: x, ledger: "ok", copy: "ok" })),
          ),
        }));
      }
      if (a.includes("sleep"))
        return program.say === "missing"
          ? as("missing", () => OK)
          : new Promise((r) => {
              waits.push({ ms: Number(a.at(-1)), f: () => r(OK) });
            });
      return { ...OK, stdout: '{"inputs":[],"receipts":[]}' };
    },
    { raw: true },
  );
  openWindow();
});

const line = (text: string) =>
  keep.keepInput({
    kind: "chat",
    where: "local:demo",
    to: "all",
    text,
    act: { type: "fleetctl", argv: ["say", "all", text] },
  });
const delivered = (x: string) => Boolean(keep.inputState(x)?.delivered);

describe("a line of the owner's while its program does not answer", () => {
  it("fleetctl cannot be started for a while: the line is sent once, when it can", async () => {
    program.say = "missing";
    const a = await line("light the pier");
    await tick();
    keep.sentFailed(a, "program not found");
    await tick();
    for (let i = 0; i < 3; i++) await pass(keep.RETRY_MS);
    expect(delivered(a)).toBe(false);
    expect(keep.markOf(a)).toStartWith(keep.RETRYING);
    program.say = "ok";
    said = [];
    await pass(keep.RETRY_MS);
    expect(said).toEqual([a]);
    expect(delivered(a)).toBe(true);
    await pass(keep.RETRY_MS);
    expect(said).toEqual([a]);
  });

  it("the views are dropped while a line is sent again: the next ones send it", async () => {
    program.say = "never";
    const a = await line("light the quay");
    await tick();
    keep.sentFailed(a, "the store is down");
    await tick();
    await pass(keep.RETRY_MS);
    expect(said).toEqual([a]); // this one is never answered
    // The layout is switched: the old views go, the new ones start.
    closeWindow();
    openWindow();
    program.say = "ok";
    said = [];
    await keep.startOwnerInputs();
    await tick();
    expect(said).toEqual([a]);
    expect(delivered(a)).toBe(true);
    await keep.startOwnerInputs();
    await pass(keep.RETRY_MS);
    expect(said).toEqual([a]);
  });

  it("the views are dropped while the copy is made: the next ones make it", async () => {
    program.keep = "never";
    const a = await line("light the mole");
    await keep.sentOk(a);
    await tick();
    expect(kept).toBe(1);
    closeWindow();
    openWindow();
    program.keep = "ok";
    await keep.startOwnerInputs();
    await tick();
    expect(kept).toBe(2);
    expect(keep.inputState(a)?.kept).toBeTruthy();
  });

  it("a copy that never answers holds back no line", async () => {
    program.keep = "never";
    const a = await line("light the jetty");
    await tick();
    keep.sentFailed(a, "the store is down");
    await tick();
    await pass(keep.RETRY_MS);
    program.say = "refuses";
    const b = await line("and the buoy");
    keep.sentFailed(b, "it is down");
    await pass(keep.RETRY_MS);
    program.say = "ok";
    await pass(keep.RETRY_MS);
    expect([delivered(a), delivered(b)]).toEqual([true, true]);
    expect(kept).toBe(1); // one that runs is never started again beside itself
  });

  it("the old views' loop ends: what answers late sends nothing more", async () => {
    let answer: (r: ExecResult) => void = () => {};
    program.say = "never";
    const a = await line("one");
    const b = await line("two");
    await tick();
    setExecHandler(
      (_c, args = []) => {
        if (!args.includes("say")) return Promise.resolve(OK);
        said.push(id(args.map(String)));
        return new Promise((r) => {
          answer = r;
        });
      },
      { raw: true },
    );
    keep.sentFailed(a, "down");
    keep.sentFailed(b, "down");
    await tick();
    await pass(keep.RETRY_MS);
    expect(said).toEqual([a]);
    const late = answer;
    closeWindow();
    openWindow();
    await keep.startOwnerInputs();
    await tick();
    expect(said).toEqual([a, a]); // known by its id: fleetctl writes it once
    late(OK);
    await tick();
    expect(said).toEqual([a, a]);
    answer(OK);
    await tick();
    expect(said).toEqual([a, a, b]);
  });
});

describe("a line typed into an agent's terminal", () => {
  const typed: string[] = [];
  const typeLine = (text: string) =>
    keep.keepInput({
      kind: "terminal",
      where: "local:demo",
      to: "cmd-a",
      text,
      act: { type: "terminal" },
    });

  it("is not typed again while its first send still runs, nor when nobody can say whether it arrived", async () => {
    typed.length = 0;
    setHcHandler(async (args) => {
      typed.push(args.join(" "));
      return OK;
    });
    const a = await typeLine("run the tests");
    program.say = "refuses";
    const b = await line("another line that waits");
    await tick();
    keep.sentFailed(b, "it is down");
    await tick();
    const looked = keep.inputState(a);
    await pass(keep.RETRY_MS);
    expect(said).toEqual([b]);
    // The chat's own send still runs: the loop leaves the line alone.
    expect(looked.err).toBe(null);
    expect(typed.filter((x) => x.includes("run the tests"))).toEqual([]);
    // The views go while it is typed: that it arrived cannot be known, so it is marked and never typed twice.
    closeWindow();
    openWindow();
    await keep.startOwnerInputs();
    await tick();
    // The same words in a Task's chat and in the team chat; it is neither "not delivered" nor sent again.
    const may =
      "May have arrived: the window changed while it was typed. Look in its terminal; it is not typed again.";
    expect(keep.markOf(a)).toBe(may);
    const [shown] = keep.typedLines("local:demo");
    expect(lib.sentLineState(shown).text).toBe(may);
    expect(keep.markOf(b)).toStartWith(keep.RETRYING);
    await pass(keep.RETRY_MS);
    expect(keep.markOf(a)).toContain("Look in its terminal");
    // Its send answers after all that it failed: it goes again.
    keep.sentFailed(a, "the terminal refused it");
    await pass(keep.RETRY_MS);
    expect(keep.inputState(a).err).toContain("not running");
  });
});
