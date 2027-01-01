// Task P33.SS1.SH2.T9: the dialog that splits a ticket, drawn and pressed through its elements: its one call of `task split`,
// its draft over a closed window, and a ticket that changed while it was open.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSplit } from "../src/task-split.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetReadTextFileHandler,
  setExecHandler,
  setProps,
  setReadTextFileHandler,
  setRecordElements,
  writeTextFileCalls,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const GPUI: string = "gpui-base"; // a name only the app and the stand-in have, not the type check
const cx: Any = {
  notify() {},
  stop_propagation() {},
  spawn: (f: Any) => f(cx),
};
const ID = "P1.SS1.SH1.T1";
const CTX = { key: "local|c:/s", name: "s", fleet: "local", root: "C:/s" };
const DESC =
  "Build it.\nTry it:\n1. One (by eye)\n2. Two (by eye)\nFiles: src/a.ts, src/b.ts";
let items: Any[] = [];
const plan = (more = {}) => [
  { id: "P1", level: "epic", parent: null, title: "Planet" },
  { id: "P1.SS1", level: "feature", parent: "P1", title: "Station" },
  { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1", title: "Ship" },
  {
    id: ID,
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Both",
    desc: DESC,
    status: "backlog",
    ...more,
  },
];
const calls: string[][] = [];
let answer = { code: 0, stdout: "", stderr: "" };
/** What `task split --check` says: the agent at work on the ticket. */
let atWork: Any = null;
/** What the command waits for before it answers. */
let wait: Promise<void> | undefined;
const AGENT = {
  address: "t7",
  machine: "mac",
  order: { from: ID, commit: "abcdef0123" },
  says: [],
};
/** The makers of text boxes, whose values a test can type. */
const boxes: Any[] = [];
const old: Record<string, Any> = {};
let TicketSplit: Any;
let drafts: Any;

beforeAll(async () => {
  const base = (await import(GPUI)) as Any;
  for (const kind of ["InputState", "TextareaState"]) {
    old[kind] = base[kind].new;
    base[kind].new = (o: Any) => {
      let v = o.value ?? "";
      let on: Any = () => {};
      const box = {
        hint: o.placeholder,
        value: () => v,
        set_value: (x: string) => {
          v = x;
        },
        on: (_e: string, f: Any) => {
          on = f;
        },
        focus() {},
        type(x: string) {
          v = x;
          on({}, cx);
        },
      };
      boxes.push(box);
      return box;
    };
  }
  TicketSplit = (await load("ticketsplit.js")).TicketSplit;
  drafts = (await load("drafts.js")).draftsStore();
  setReadTextFileHandler(async (path: string) =>
    path.endsWith("/.fleet/ledger/plan.json")
      ? JSON.stringify({ project: "s", items })
      : null,
  );
  setExecHandler(async (_c, args = []) => {
    if (args.includes("sleep")) {
      await Bun.sleep(20);
      return { code: 0, stdout: "", stderr: "" };
    }
    const i = args.indexOf("split");
    if (i < 1) return { code: 1, stdout: "", stderr: "none" };
    if (args.includes("--check"))
      return atWork === "?"
        ? { code: 1, stdout: "", stderr: "fleetctl task: cannot tell" }
        : { code: 0, stdout: JSON.stringify({ agent: atWork }), stderr: "" };
    calls.push(args.slice(i - 1));
    await wait;
    return answer;
  });
  setRecordElements(true);
});
afterAll(async () => {
  setRecordElements(false);
  resetReadTextFileHandler();
  const base = (await import(GPUI)) as Any;
  for (const [kind, f] of Object.entries(old)) base[kind].new = f;
});
beforeEach(() => {
  items = plan();
  calls.length = 0;
  atWork = null;
  wait = undefined;
  writeTextFileCalls.length = 0;
  answer = { code: 0, stdout: JSON.stringify({ made: [] }), stderr: "" };
  drafts.set(`ticket-split|${CTX.key}|${ID}`, "");
});

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const arg = (e: unknown, name: string) =>
  ops(e)
    .filter(([n]) => n === name)
    .at(-1)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
const byId = (e: unknown, id: string): unknown =>
  arg(e, "id") === id
    ? e
    : children(e)
        .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
        .find(Boolean);
const texts = (e: unknown): string[] =>
  children(e).flatMap((c) => (typeof c === "string" ? [c] : c ? texts(c) : []));

async function open() {
  boxes.length = 0;
  setProps({ role: "ticketsplit", ctx: CTX, id: ID, title: "Both" });
  const d = new TicketSplit();
  let closed = false;
  d.close = () => {
    closed = true;
  };
  d.init(cx);
  await Bun.sleep(20);
  const p = {
    d,
    closed: () => closed,
    all: () => texts(d.render()),
    says: (id: string) => texts(byId(d.render(), id)),
    async press(...ids: string[]) {
      for (const id of ids)
        (arg(byId(d.render(), id), "on_click") as Any)?.({}, cx);
      await Bun.sleep(20);
    },
    /** Types in the boxes of new ticket `k`: title, details, new steps, more files. */
    type: (k: number, box: number, words: string) =>
      boxes[k * 4 + box].type(words),
    off: () => arg(byId(d.render(), "fsp-save"), "on_click") === undefined,
  };
  return p;
}
async function filled() {
  const p = await open();
  p.type(0, 0, "First");
  p.type(1, 0, "Second");
  await p.press("fsp-t0-step-1", "fsp-t1-step-2");
  await p.press("fsp-t0-file-0", "fsp-t1-file-1");
  return p;
}

describe("the dialog", () => {
  test("shows the ticket and two empty ones, and says what is missing", async () => {
    const p = await open();
    expect(p.says("fsp-old")).toContain("Build it.");
    expect(p.says("fsp-new")).toContain("Ticket 2");
    expect(p.says("fsp-lacks")).toEqual([
      "Tickets 1 and 2 have no title.",
      "Steps 1 and 2 have no ticket.",
    ]);
    expect(p.off()).toBe(true);
  });

  test("filled in, it makes one call, whose file the command takes, then closes", async () => {
    const p = await filled();
    expect(p.says("fsp-lacks")).toEqual([]);
    await p.press("fsp-save");
    expect(calls).toHaveLength(1);
    const [call = []] = calls;
    const file = call[call.indexOf("--file") + 1];
    expect(call.slice(0, 3)).toEqual(["task", "split", ID]);
    expect(call.slice(-2)).toEqual(["--root", "C:/s"]);
    const wrote = writeTextFileCalls.find((x) => x.path === file);
    const sent = parseSplit(wrote?.text ?? "");
    expect(sent.tickets.map((x: Any) => x.title)).toEqual(["First", "Second"]);
    expect(sent.tickets.map((x: Any) => x.files)).toEqual([
      ["src/a.ts"],
      ["src/b.ts"],
    ]);
    expect(p.closed()).toBe(true);
    expect((await open()).says("fsp-back")).toEqual([]);
  });

  test("a step taken off its ticket greys the button and is named", async () => {
    const p = await filled();
    await p.press("fsp-t1-step-2");
    expect(p.says("fsp-lacks")).toEqual(["Step 2 has no ticket."]);
    expect(p.off()).toBe(true);
    await p.press("fsp-save");
    expect(calls).toEqual([]);
  });

  test("two tickets with one file are told so", async () => {
    const p = await filled();
    await p.press("fsp-t1-file-0");
    expect(p.says("fsp-t0-shares")).toEqual([
      "Shares src/a.ts with ticket 2: the two will not run side by side.",
    ]);
  });

  test("words typed are there again in a window opened anew; Start over drops them", async () => {
    (await filled()).type(0, 1, "half a sentence");
    const p = await open();
    expect(p.says("fsp-back")).toContain("These are your words from before.");
    expect(boxes.slice(0, 5).map((b) => b.value())).toEqual([
      "First",
      "half a sentence",
      "",
      "",
      "Second",
    ]);
    expect(p.off()).toBe(false);
    await p.press("fsp-over");
    expect(p.off()).toBe(true);
    expect((await open()).says("fsp-back")).toEqual([]);
  });

  test("a ticket that changed while it was open: nothing is written, the change is said, the words stay", async () => {
    const p = await filled();
    items = plan({ desc: DESC.replace("Build it.", "Build it well.") });
    await p.press("fsp-save");
    expect(calls).toEqual([]);
    expect(p.says("fsp-note").join(" ")).toContain("its details are others");
    expect(p.says("fsp-old")).toContain("Build it well.");
    expect(p.off()).toBe(false);
    await p.press("fsp-save");
    expect(calls).toHaveLength(1);
  });

  test("an agent that started meanwhile is said first; the next save leaves it the first ticket", async () => {
    const p = await filled();
    expect(p.says("fsp-agents")).toEqual([]);
    items = plan({ status: "doing" });
    atWork = AGENT;
    await p.press("fsp-save");
    expect(calls).toEqual([]);
    expect(p.says("fsp-note").join(" ")).toContain("In Progress now");
    expect(p.says("fsp-agents")).toEqual(["Starts 1 agent; 1 stays"]);
    await p.press("fsp-save");
    expect(calls).toHaveLength(1);
  });

  test("with an agent at work: the one that stays is marked, another can be, and the agents are counted", async () => {
    items = plan({ status: "doing" });
    atWork = { ...AGENT, says: ["Its agent has work that is not pushed yet."] };
    const p = await filled();
    await p.press("fsp-add");
    p.type(2, 0, "Third");
    expect(p.says("fsp-state").join(" ")).toContain("an agent is at work");
    expect(p.says("fsp-t0")).toContain(`Ticket 1 · stays ${ID}`);
    expect(p.says("fsp-t1")).toContain("Ticket 2");
    expect(p.says("fsp-agents")).toEqual(["Starts 2 agents; 1 stays"]);
    expect(p.says("fsp-start").join(" ")).toContain("not pushed yet");
    await p.press("fsp-t1-stays");
    expect(p.says("fsp-t0")).toContain("Ticket 1");
    expect(p.says("fsp-t1")).toContain(`Ticket 2 · stays ${ID}`);
    await p.press("fsp-save");
    const [call = []] = calls;
    const file = call[call.indexOf("--file") + 1];
    const sent = parseSplit(
      writeTextFileCalls.find((x) => x.path === file)?.text ?? "",
    );
    expect(sent.tickets.map((x: Any) => x.stays)).toEqual([false, true, false]);
    expect(sent.startAsSaid).toBe(true);
    expect(p.closed()).toBe(true);
  });

  test("with an agent at work it closes once the plan has the split, while the others are still being started", async () => {
    items = plan({ status: "doing" });
    atWork = AGENT;
    const p = await filled();
    let end = () => {};
    wait = new Promise<void>((go) => {
      end = go;
    });
    await p.press("fsp-save");
    expect(p.closed()).toBe(false);
    const part = { ...items[3], id: `${ID}0`, detail: { split_from: ID } };
    items = [...items, part];
    await Bun.sleep(100);
    expect(p.closed()).toBe(true);
    end();
    // The app has no setTimeout: seen in the window, where the stand-in here has one.
    const code = await Bun.file(
      join(import.meta.dir, "..", "mods", "fleet-view", "ticketsplit.js"),
    ).text();
    expect(code).not.toContain("setTimeout");
  });

  test("whether an agent is at work cannot be told: it says so and does not save", async () => {
    items = plan({ status: "doing" });
    atWork = "?";
    const p = await filled();
    expect(p.says("fsp-what").join(" ")).toContain("cannot be told");
    expect(p.off()).toBe(true);
    // One whose agent is gone is split as any other.
    atWork = null;
    const q = await open();
    expect(q.off()).toBe(false);
    expect(q.says("fsp-agents")).toEqual([]);
  });

  test("a refusal is said in the dialog, and the words are kept", async () => {
    answer = {
      code: 1,
      stdout: "",
      stderr: "fleetctl task: the plan is being written by another program",
    };
    const p = await filled();
    await p.press("fsp-save");
    expect(p.closed()).toBe(false);
    expect(p.says("fsp-err").join(" ")).toMatch(/^Not split: .*kept\.$/);
    expect(p.off()).toBe(false);
    expect((await open()).says("fsp-back").length).toBeGreaterThan(0);
  });
});
