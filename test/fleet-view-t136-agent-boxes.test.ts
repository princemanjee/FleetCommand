// Task P10.SS1.SH1.T136: follow-up to T133. The First Mate's proof in the real window on the PC showed (1) the box of
// cmd-p16.ss1.sh1.t1 said "No messages yet" although the agent had several reports: its terminal is named in lower
// case (src/dispatch.ts terminalNameOf) while `fleetctl report` ledgers `ship.report` by `cmd-P16.SS1.SH1.T1`; (2) the
// full-width main chat listed a Commander's line to the First Mate; (3) every side-strip icon looked the same.
// The ledger records below are copied in shape from W:\Code\Github\FleetCommand\.fleet\ledger\events.jsonl.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Drawn, walk } from "../src/screen-check-host.ts";
import { setRecordElements } from "./herdr-mod-mock.ts";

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

const A = "cmd-p16.ss1.sh1.t1"; // the terminal's name, as the roster has it
const B = "cmd-p15.ss2.sh1.t1";
const rec = (i: number, kind: string, actor: string, data: object) => ({
  v: 1,
  id: `r${i}`,
  ts: `2026-12-18T19:${String(10 + i).padStart(2, "0")}:00.000Z`,
  kind,
  actor,
  data,
});
const LEDGER = [
  rec(0, "ship.report", "cmd-P16.SS1.SH1.T1", {
    state: "working",
    line: "A1: ship.session recorded at dispatch",
  }),
  rec(1, "message.say", "first-mate", {
    from: "first-mate",
    to: "admiral",
    text: "FM: two tasks running.",
  }),
  rec(2, "ship.report", "cmd-P15.SS2.SH1.T1", {
    state: "working",
    line: "B1: nudge limits built",
  }),
  rec(3, "message.say", "cmd-p1.ss1.sh1.t2", {
    from: "cmd-p1.ss1.sh1.t2",
    to: "first-mate",
    text: "C to FM: blocked",
  }),
  rec(4, "ship.report", "cmd-P16.SS1.SH1.T1", {
    state: "done",
    line: "A2: done, check passes",
  }),
  rec(5, "message.say", "admiral", {
    from: "admiral",
    to: "first-mate",
    text: "ADM: why no messages?",
  }),
  rec(6, "message.say", "director", {
    from: "director",
    to: "admiral",
    text: "DIR: nudged two agents.",
  }),
  rec(7, "message.say", "cmd-P15.SS2.SH1.T1", {
    from: "cmd-P15.SS2.SH1.T1",
    to: "first-mate",
    text: "B2 to FM: merged",
  }),
];
const PROJECT = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  agents: [
    { name: "first-mate", firstMate: true },
    { name: A, commander: true, task: "P16.SS1.SH1.T1" },
    { name: B, commander: true },
  ],
};
// `fleetctl inbox list P16.SS1.SH1.T1 --all --json`, as it prints.
const INBOX = [
  {
    num: 1,
    request: "x1",
    from: "supervisor",
    sent: "2026-12-18T19:12:30.000Z",
    line: "IN1: merge origin first",
    handled: true,
    state: "completed",
    acceptedAt: "2026-12-18T19:12:30.000Z",
  },
];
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
function chatWith(o: Record<string, unknown> = {}): Any {
  const c = Object.create(chatMod.Chat.prototype);
  Object.assign(c, {
    project: PROJECT,
    events: lib.mapLedgerEvents(LEDGER),
    tab: "chat",
    filter: null,
    pair: null,
    hoverMsg: null,
    w: 380,
    draft: "",
    scroll: { scroll_to_item() {} },
    ...o,
  });
  return c;
}
const heads = (list: Any[]) => list.map((e) => String(e.text).split(":")[0]);
const drawn = (root: unknown) => walk(root) as Drawn[];
const opsOf = (root: unknown, op: string) =>
  drawn(root).flatMap((el) =>
    (el.__ops ?? []).filter(([n]) => n === op).map(([, v]) => String(v)),
  );

describe("the box of another machine's agent (P30.SS1.SH1.T13)", () => {
  const line = (from: string, to: string, src: string) => ({ from, to, src });
  it("lists the lines its Task's agent wrote or got, whichever copy holds them", () => {
    const name = "P1.SS1.SH1.T5@mac";
    const is = (e: object) => chatMod.boxLine(e, name);
    expect(is(line("cmd-P1.SS1.SH1.T5", "first-mate", "mac:Desk"))).toBe(true);
    expect(is(line("first-mate", "cmd-p1.ss1.sh1.t5", "local:Desk"))).toBe(
      true,
    );
    expect(is(line("cmd-P1.SS1.SH1.T6", "first-mate", "mac:Desk"))).toBe(false);
  });
  it("lists a First Mate's lines of that machine only", () => {
    const is = (e: object) => chatMod.boxLine(e, "first-mate@mac");
    expect(is(line("first-mate", "admiral", "mac:Desk"))).toBe(true);
    expect(is(line("first-mate", "admiral", "local:Desk"))).toBe(false);
  });
});

describe("an agent's box shows its reports (P10.SS1.SH1.T136)", () => {
  it("the box of cmd-p16.ss1.sh1.t1 lists the reports ledgered by cmd-P16.SS1.SH1.T1, newest last", () => {
    expect(heads(chatWith({ filter: A }).visible())).toEqual(["A1", "A2"]);
  });

  it("another agent's box lists its own reports and say lines, not the first one's", () => {
    expect(heads(chatWith({ filter: B }).visible())).toEqual([
      "B1",
      "B2 to FM",
    ]);
  });

  it("the box lists what was sent to its steering inbox, in time order with its reports", () => {
    const c = chatWith({ filter: A });
    c.boxInbox = {
      [A]: {
        at: Date.now(),
        lines: chatMod.inboxLines(INBOX, "P16.SS1.SH1.T1", A),
      },
    };
    expect(heads(c.visible())).toEqual(["A1", "IN1", "A2"]);
    const inbox = c.visible()[1];
    expect(inbox).toMatchObject({
      type: "inbox",
      from: "supervisor",
      to: A,
      state: "completed",
    });
  });

  it("an inbox line draws with who sent it and its state", () => {
    setRecordElements(true);
    try {
      const c = chatWith({ filter: A });
      const [line] = chatMod.inboxLines(INBOX, "P16.SS1.SH1.T1", A);
      const el = c.item(T, line, 0, null, [line]);
      expect(opsOf(el, "child").join(" ")).toContain(
        `supervisor → ${A}'s inbox (completed) · IN1: merge origin first`,
      );
    } finally {
      setRecordElements(false);
    }
  });

  it("finds the Task to read the inbox of: the roster's, else the Commander's report name", () => {
    const events = lib.mapLedgerEvents(LEDGER);
    expect(chatMod.boxTask(PROJECT, events, A)).toBe("P16.SS1.SH1.T1");
    expect(chatMod.boxTask(PROJECT, events, B)).toBe("P15.SS2.SH1.T1");
    expect(chatMod.boxTask(PROJECT, events, "watcher")).toBeNull();
  });
});

describe("the main chat keeps only the owner, the First Mate and the Director (P10.SS1.SH1.T136)", () => {
  it("a Commander's line to the First Mate is not in the main chat", () => {
    expect(heads(chatWith().visible())).toEqual(["FM", "ADM", "DIR"]);
  });

  it("the Commander's line to the First Mate is in that Commander's box", () => {
    expect(heads(chatWith({ filter: "cmd-p1.ss1.sh1.t2" }).visible())).toEqual([
      "C to FM",
    ]);
  });
});

describe("the strip's lookups fit a draw (P10.SS1.SH1.T136)", () => {
  // The first real-window run on the PC showed "This view could not be re-rendered ... interrupted": each icon's
  // label scanned the whole ledger (2,669 records) again on every draw, past Herdr's ~50 ms per draw.
  it("the side agents of one event list are worked out once and kept", () => {
    const events = lib.mapLedgerEvents(LEDGER);
    const first = chatMod.sideAgents(PROJECT, events);
    expect(chatMod.sideAgents(PROJECT, events)).toBe(first);
  });

  it("an icon's Task comes from one pass over the list, not one per icon", () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      rec(i, "ship.report", `cmd-P${i % 60}.SS1.SH1.T1`, {
        state: "working",
        line: `R${i}`,
      }),
    );
    const events = lib.mapLedgerEvents(many);
    let reads = 0;
    const counted = new Proxy(events, {
      get(target, key, recv) {
        if (key === Symbol.iterator) reads++;
        return Reflect.get(target, key, recv);
      },
    });
    for (let i = 0; i < 60; i++)
      chatMod.boxTask(PROJECT, counted, `cmd-p${i}.ss1.sh1.t1`);
    expect(reads).toBe(1);
    expect(chatMod.boxTask(PROJECT, counted, "cmd-p7.ss1.sh1.t1")).toBe(
      "P7.SS1.SH1.T1",
    );
  });
});

describe("each side-strip icon says whose it is (P10.SS1.SH1.T136)", () => {
  it("one icon per agent whatever the case of its name in the ledger", () => {
    expect(chatMod.sideAgents(PROJECT, lib.mapLedgerEvents(LEDGER))).toEqual([
      A,
      B,
      "cmd-p1.ss1.sh1.t2",
    ]);
  });

  it("a short label and a hover text with the name and Task", () => {
    const events = lib.mapLedgerEvents(LEDGER);
    expect(chatMod.shortLabel(PROJECT, events, A)).toEqual(["P16.1.1", "T1"]);
    expect(chatMod.shortLabel(PROJECT, events, B)).toEqual(["P15.2.1", "T1"]);
    // Two Commanders of one project with the same Task number in other sectors have different labels.
    expect(
      chatMod.shortLabel(PROJECT, events, "cmd-p15.ss3.sh1.t1"),
    ).not.toEqual(chatMod.shortLabel(PROJECT, events, B));
    expect(chatMod.shortLabel(PROJECT, events, "watcher")).toEqual(["watcher"]);
    expect(chatMod.agentTip(PROJECT, events, A)).toBe(
      `${A} (Task P16.SS1.SH1.T1)`,
    );
  });

  it("the open and full-width strip draws each agent's label under its icon and the hover text", () => {
    setRecordElements(true);
    try {
      const strip = chatWith().agentStrip(T);
      const kids = opsOf(strip, "child");
      expect(kids).toEqual(
        expect.arrayContaining(["P16.1.1", "P15.2.1", "P1.1.1", "T1", "T2"]),
      );
      expect(opsOf(strip, "tooltip")).toEqual(
        expect.arrayContaining([
          `${A} (Task P16.SS1.SH1.T1): its own messages`,
        ]),
      );
      expect(opsOf(strip, "id")).toEqual(
        expect.arrayContaining([`mp-cs-label-${A}`, `mp-cs-label-${B}`]),
      );
    } finally {
      setRecordElements(false);
    }
  });

  // It is narrower: the Station and Ship have a line of their own, where "P16.1.1" was cut to "P16…" (P30.SS2.SH2.T3).
  it("the collapsed rail draws the same labels, on three lines", () => {
    setRecordElements(true);
    try {
      const rail = chatWith().rail(T);
      expect(opsOf(rail, "child")).toEqual(
        expect.arrayContaining(["P16", "1.1", "P15", "2.1", "T1"]),
      );
    } finally {
      setRecordElements(false);
    }
  });
});
