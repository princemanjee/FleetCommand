// Task P4.SS1.SH1.T2: the Fleet Admiral, 12 Dec 2026, in the PC's FleetCommand team chat: "exccept my replies are
// still not showing", "they show but are delayeed", then "on the pc teh erplies are still not showwing in chat window"
// and "wait this one showed". Reproduced in the PC's own window (mods/fleet-view/chat.js):
//   - not shown: the column was in the First Mate conversation (the header's First Mate button). That conversation
//     listed what was typed in it and the ledger lines from or to the First Mate, but not the Admiral's lines to the
//     team (ty -> all), which the First Mate answers. So his team lines never showed there while its answers did; a
//     line typed in that conversation itself showed ("this one showed").
//   - shown late: a team line was drawn only after `fleetctl say` had written it and a reload had read the ledger.
//     `say` waited in the queue for one of the two fleetctl slots behind the screens' reads (`screen fleet` takes 20
//     to 50 s on the PC), and the reload after it waited for a new snapshot of the spacedock before reading the ledger.
// Now the line is drawn in the frame of the press and kept until the ledger read has it, `say` starts at once beside
// the reads, and the First Mate conversation lists the Admiral's team lines in order with its answers.
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { childrenOf, walk } from "../src/screen-check-host.ts";
import {
  type ExecResult,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";
import { leastMs } from "./least-time.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
let chatMod: Any;
let lib: Any;
beforeAll(async () => {
  chatMod = await import(pathToFileURL(joinPath(p, modDir, "chat.js")).href);
  lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
});
afterEach(() =>
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" })),
);

// The FleetCommand ledger of 12 Dec as the PC's chat read it (the Admiral is "ty" on screen, "admiral" as a reader).
const rec = (
  id: string,
  ts: string,
  from: string,
  to: string,
  text: string,
) => ({
  v: 1,
  id,
  ts,
  kind: "message.say",
  actor: from,
  data: { from, to, text },
});
const LEDGER = [
  rec("a", "2026-12-13T00:04:04.147Z", "ty", "all", "loooks good"),
  rec(
    "b",
    "2026-12-13T00:04:11.144Z",
    "first-mate",
    "admiral",
    "Thank you, Fleet Admiral.",
  ),
  rec(
    "c",
    "2026-12-13T00:04:25.447Z",
    "ty",
    "all",
    "exccept my replies are still not showing",
  ),
  rec(
    "d",
    "2026-12-13T00:04:39.051Z",
    "ty",
    "all",
    "they show but are delayeed",
  ),
  rec(
    "e",
    "2026-12-13T00:04:41.175Z",
    "first-mate",
    "admiral",
    "You're right, Fleet Admiral.",
  ),
  rec("f", "2026-12-13T00:04:50.000Z", "cmd-a", "cmd-b", "between two workers"),
];
const PROJECT = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  agents: [{ name: "first-mate" }, { name: "cmd-p4.ss1.sh1.t2" }],
};
const T = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#48f",
  accent_foreground: "#fff",
  border: "#333",
  surface: "#222",
  raised: "#282828",
  hover: "#333",
  input: "#444",
  background: "#111",
};
// A Chat as the column holds it, without init (no window).
function chatWith(events: unknown[], o: Record<string, unknown> = {}): Any {
  const c = Object.create(chatMod.Chat.prototype);
  Object.assign(c, {
    project: PROJECT,
    events,
    tab: "chat",
    filter: null,
    pair: null,
    hoverMsg: null,
    w: 240,
    draft: "",
    scroll: { scroll_to_item() {} },
    reload() {},
    ...o,
  });
  return c;
}
// A cx whose spawned work runs at once; `frames` counts cx.notify().
function fakeCx() {
  const cx: Any = { frames: 0, jobs: [] as Promise<unknown>[] };
  cx.notify = () => {
    cx.frames++;
  };
  cx.spawn = (fn: (cx: Any) => Promise<unknown>) => {
    const j = Promise.resolve().then(() => fn(cx));
    cx.jobs.push(j);
    return j;
  };
  return cx;
}
const line = (e: Any) => `${e.from}: ${e.text}${e.pending ? " (kept)" : ""}`;
const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
// fleetctl that answers `say` only when released, and records what it was asked.
function heldSay() {
  const asked: string[][] = [];
  let release: (r: ExecResult) => void = () => {};
  const answer = new Promise<ExecResult>((r) => {
    release = r;
  });
  setExecHandler(
    async (_c, args = []) => {
      asked.push([...args]);
      return args.includes("say") ? answer : ok("[]");
    },
    { raw: true },
  );
  return { asked, release: (r = ok("{}")) => release(r) };
}

describe("the Fleet Admiral's lines in the First Mate conversation (P4.SS1.SH1.T2: not shown on the PC)", () => {
  it("lists his team lines in order with the First Mate's answers", () => {
    const c = chatWith(lib.mapLedgerEvents(LEDGER), {
      fmTo: { name: "first-mate", label: "First Mate", address: "t7r" },
    });
    // What was typed in the conversation this session (other tests' lines) is left out of the comparison.
    expect(
      c
        .visible()
        .filter((e: Any) => e.id)
        .map(line),
    ).toEqual([
      "ty: loooks good",
      "first-mate: Thank you, Fleet Admiral.",
      "ty: exccept my replies are still not showing",
      "ty: they show but are delayeed",
      "first-mate: You're right, Fleet Admiral.",
    ]);
  });

  it("leaves them out when another agent leads the team (they go to that lead, not to the First Mate)", () => {
    const c = chatWith(lib.mapLedgerEvents(LEDGER), {
      project: {
        ...PROJECT,
        agents: [...PROJECT.agents, { name: "lead", lead: true }],
      },
      fmTo: { name: "first-mate", label: "First Mate", address: "t7r" },
    });
    expect(c.visible().filter((e: Any) => e.id && e.from === "ty")).toEqual([]);
  });

  it("draws them as his (You), whole", () => {
    setRecordElements(true);
    try {
      const c = chatWith(lib.mapLedgerEvents(LEDGER), {
        fmTo: { name: "first-mate", label: "First Mate", address: "t7r" },
      });
      const list = c.visible();
      const i = list.findIndex(
        (e: Any) => e.text === "they show but are delayeed",
      );
      const text = walk(c.item(T, list[i], i, null, list)).flatMap((x) =>
        childrenOf(x).filter((y) => typeof y === "string"),
      );
      expect(text).toContain("You");
      expect(text).toContain("they show but are delayeed");
    } finally {
      setRecordElements(false);
    }
  });
});

describe("a line the Fleet Admiral sends shows at once (P4.SS1.SH1.T2: shown late on the PC)", () => {
  it("is drawn in the frame of the press, before fleetctl say answers, then once from the ledger", async () => {
    const f = heldSay();
    const c = chatWith(lib.mapLedgerEvents(LEDGER));
    const cx = fakeCx();
    c.sayNow(cx, "all", "my reply");
    // Listed in the same step as the press, with `fleetctl say` still held: no time or answer can come in between.
    const list = c.visible();
    expect(list.map(line).at(-1)).toBe("ty: my reply (kept)");
    expect(cx.frames).toBe(1); // a new frame was asked for at once
    // Shown the same way in the First Mate conversation.
    expect(
      chatWith(c.events, { sent: c.sent, fmTo: { name: "first-mate" } })
        .visible()
        .map(line)
        .at(-1),
    ).toBe("ty: my reply (kept)");
    // Task P10.SS1.SH1.T234: `say` starts once the owner-input backup holds the line (a few file steps, no wait).
    for (let i = 0; i < 50 && !f.asked.some((a) => a.includes("say")); i++)
      await new Promise((r) => setTimeout(r, 1));
    expect(
      f.asked.some((a) => a.includes("say") && a.includes("my reply")),
    ).toBe(true);
    f.release();
    await Promise.all(cx.jobs);
    // The reload reads the ledger, which now has the line: it shows once, from the ledger.
    const after = lib.mapLedgerEvents([
      ...LEDGER,
      rec("g", new Date().toISOString(), "admiral", "all", "my reply"),
    ]);
    c.events = after;
    c.sent = lib.withSent(after, c.sent).left;
    expect(
      c
        .visible()
        .filter((e: Any) => e.text === "my reply")
        .map(line),
    ).toEqual(["ty: my reply"]);
    expect(c.sent).toEqual([]);
  });

  it("a send that fails stays on screen, marked not delivered", async () => {
    const f = heldSay();
    const c = chatWith([]);
    const cx = fakeCx();
    c.sayNow(cx, "all", "lost line");
    f.release({
      code: 1,
      stdout: "",
      stderr: "fleetctl say: no such spacedock",
    });
    await Promise.all(cx.jobs);
    const [e] = c.visible();
    expect(e.text).toBe("lost line");
    expect(lib.sentLineState(e).kind).toBe("failed");
    // It is kept for every chat of the window: ended here, or the next test file in this process lists it too.
    const keep = await import(
      pathToFileURL(joinPath(p, modDir, "ownerkeep.js")).href
    );
    await keep.sentSuperseded(e.input, "test over");
  });

  it("a line sent twice is kept until the ledger has the second copy", () => {
    const ev = lib.mapLedgerEvents(LEDGER);
    const again = lib.sentLine(ev, "all", "loooks good");
    expect(
      lib
        .withSent(ev, [again])
        .events.filter((e: Any) => e.text === "loooks good").length,
    ).toBe(2);
    const more = lib.mapLedgerEvents([
      ...LEDGER,
      rec("h", "2026-12-13T01:00:00.000Z", "admiral", "all", "loooks good"),
    ]);
    expect(lib.withSent(more, [again]).left).toEqual([]);
  });

  it("a kept line sits in order of time between the ledger's lines", () => {
    const ev = lib.mapLedgerEvents(LEDGER);
    const s = lib.sentLine(
      [],
      "all",
      "in between",
      null,
      Date.parse("2026-12-13T00:04:30.000Z"),
    );
    const out = lib.withSent(ev, [s]).events.map((e: Any) => e.text);
    expect(out.indexOf("in between")).toBe(
      out.indexOf("exccept my replies are still not showing") + 1,
    );
  });

  it("fleetctl say starts at once while both slots are held by slow screen reads", async () => {
    const asked: string[][] = [];
    let free: () => void = () => {};
    const gate = new Promise<void>((r) => {
      free = r;
    });
    setExecHandler(
      async (_c, args = []) => {
        asked.push([...args]);
        if (args.includes("screen")) {
          await gate;
          return ok("{}");
        }
        return ok("{}");
      },
      { raw: true },
    );
    // Two reads of 20 to 50 s on the PC take both slots; a third read waits for one.
    const reads = [
      lib.fleetctl(["screen", "fleet"], { json: true }),
      lib.fleetctl(["screen", "snapshot"], { json: true, root: "/x" }),
      lib.fleetctl(["task", "list"], { json: true }),
    ];
    await Promise.resolve();
    expect(lib.fleetctlAlive().alive).toBe(2);
    expect(asked.some((a) => a.includes("task"))).toBe(false);
    const said = lib.say("local:FleetCommand", "all", "while reads run");
    const r = await Promise.race([
      said,
      new Promise((res) => setTimeout(() => res("still queued"), 1000)),
    ]);
    expect(r).not.toBe("still queued");
    expect(
      asked.some((a) => a.includes("say") && a.includes("while reads run")),
    ).toBe(true);
    free();
    await Promise.all(reads);
  });

  it("a long chat with lines kept on screen is listed well inside Herdr's 50 ms draw", () => {
    const many = Array.from({ length: 2000 }, (_, i) =>
      rec(
        `m${i}`,
        new Date(
          Date.parse("2026-12-13T00:00:00.000Z") + i * 1000,
        ).toISOString(),
        i % 2 ? "first-mate" : "ty",
        i % 2 ? "admiral" : "all",
        `line ${i}`,
      ),
    );
    const ev = lib.mapLedgerEvents(many);
    const sent = Array.from({ length: 20 }, (_, i) =>
      lib.sentLine(ev, "all", `kept ${i}`),
    );
    const chats = Array.from({ length: 5 }, () => chatWith(ev, { sent }));
    const ms = leastMs(chats.length, (run) => {
      const chat = chats[run] as Any;
      for (let k = 0; k < 10; k++) chat.visible();
    });
    expect(ms / 10).toBeLessThan(25);
    const c = chats[0] as Any;
    expect(c.visible().length).toBe(80); // one draw builds a page of them (P30.SS1.SH1.T13)
    expect(c.page.earlier).toBe(320);
  });
});
