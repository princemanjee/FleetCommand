// Task P4.SS1.SH1.T15: the Fleet Admiral, 12 Dec 2026, in the FleetCommand team chat: "chat messages are
// truncated.. whats the point of having them in this window if it cant be read here" and "also if my replies here
// are not visible that seems pretty stupid too". Two faults in the team chat column (mods/fleet-view/chat.js):
// a Commander's report, a tool line and a system line were drawn as one row cut off with "…", and a conversation
// filtered to one agent (its avatar or name clicked, or its page open) listed that agent's replies to the Admiral
// but never the Admiral's own lines to the team. Here the column's rows are drawn
// with recording elements at a narrow width: every line's whole text is drawn wrapped (nothing cuts it off, and
// every row and box it sits in lets it shrink to the column's width), and the Admiral's lines stay in the thread.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  childrenOf,
  type Drawn,
  type Op,
  walk,
} from "../src/screen-check-host.ts";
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

const LONG =
  "Fleet Admiral, you're right: a chat message you can't read in full is useless here. The team chat window cuts long messages off instead of wrapping them or letting you open them, and that's a FleetCommand bug. I'll keep my replies here short until it's fixed, and the full version is always in the First Mate window. END-OF-LONG-REPLY";
const REPORT =
  "Linux desktops come back after a restart: entrypoint clears stale X locks/sockets, Weston sockets and xrdp pid/session files (the root cause in all six), fleet-desktop restarts a stopped Xvnc/Weston. Rebuilt all six; 6/6 pass. bun run check PASS. END-OF-REPORT";
// The FleetCommand ledger of 12 Dec as the chat reads it (the Admiral is "admiral" in the ledger, "ty" on screen).
const LEDGER = [
  ["ty", "all", "chat messages are truncated.. whats the point"],
  ["first-mate", "admiral", LONG],
  [
    "ty",
    "all",
    "also if my replies here are not visible that seems pretty stupid too",
  ],
  ["first-mate", "admiral", "Agreed, Fleet Admiral."],
  ["admiral", "all", "go"],
].map(([from, to, text], i) => ({
  v: 1,
  id: `m${i}`,
  ts: `2026-12-12T14:2${i}:00.000Z`,
  kind: "message.say",
  actor: from,
  data: { from, to, text },
}));
const REPORT_REC = {
  v: 1,
  id: "r1",
  ts: "2026-12-12T14:30:00.000Z",
  kind: "ship.report",
  actor: "cmd-p4.ss1.sh1.t14",
  data: { state: "done", line: REPORT, task: "P4.SS1.SH1.T14" },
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
const PROJECT = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  agents: [{ name: "first-mate" }, { name: "cmd-p4.ss1.sh1.t14" }],
};
// A Chat as the column holds it, without init (no window): its project, its events, a narrow width.
function chatWith(events: unknown[], o: Record<string, unknown> = {}): Any {
  const c = Object.create(chatMod.Chat.prototype);
  Object.assign(c, {
    project: PROJECT,
    events,
    tab: "chat",
    filter: null,
    pair: null,
    hoverMsg: null,
    w: 240, // a narrow column
    draft: "",
    ...o,
  });
  return c;
}

const opsOf = (e: unknown): Op[] => (e as Drawn).__ops ?? [];
const has = (e: unknown, name: string) => opsOf(e).some(([n]) => n === name);
const own = (e: unknown) =>
  childrenOf(e).filter((x) => typeof x === "string") as string[];
// Ops that cut a text off or fix its size, so it could not grow to the lines it needs.
const CUTS = [
  "truncate",
  "text_ellipsis",
  "line_clamp",
  "whitespace_nowrap",
  "overflow_hidden",
  "h",
  "max_h",
  "max_w",
  "w",
];
// The chain of elements from `root` down to the one that draws `text` itself.
function pathTo(root: unknown, text: string): unknown[] | null {
  if (own(root).some((x) => x.includes(text))) return [root];
  for (const c of childrenOf(root)) {
    if (typeof c !== "function") continue;
    const sub = pathTo(c, text);
    if (sub) return [root, ...sub];
  }
  return null;
}
// The whole text is drawn, by an element that wraps it, and nothing between the row and that element stops it
// from shrinking to the column's width or growing to as many lines as it needs.
function expectWrapped(row: unknown, text: string) {
  const path = pathTo(row, text);
  expect(path, `"${text.slice(0, 40)}…" is drawn in the row`).not.toBeNull();
  const box = (path as unknown[]).at(-1);
  expect(has(box, "whitespace_normal")).toBe(true);
  expect(has(box, "min_w")).toBe(true);
  expect(has(box, "w_full")).toBe(true);
  for (const el of path as unknown[]) {
    const cut = CUTS.filter((n) => has(el, n));
    expect(cut, `an element around the text calls ${cut.join(", ")}`).toEqual(
      [],
    );
    // A box in a row of other parts takes the room they leave (flex_1) and may be narrower than its words (min_w 0).
    if (el !== row && has(el, "flex_1")) expect(has(el, "min_w")).toBe(true);
  }
  expect(has(row, "w_full")).toBe(true);
}

describe("team chat: every line in full, wrapped (P4.SS1.SH1.T15)", () => {
  it("a long first-mate reply is drawn whole and wrapped in a narrow column", () => {
    setRecordElements(true);
    try {
      const ev = lib.mapLedgerEvents(LEDGER);
      const c = chatWith(ev);
      const list = c.visible();
      const i = list.findIndex((e: Any) => e.text === LONG);
      expect(i).toBeGreaterThan(-1);
      const row = c.item(T, list[i], i, list[i - 1], list);
      expectWrapped(row, LONG);
    } finally {
      setRecordElements(false);
    }
  });

  it("a Commander's report, a tool line and a system line wrap too (they were one row cut off with …)", () => {
    setRecordElements(true);
    try {
      const [report] = lib.mapLedgerEvents([REPORT_REC]);
      expect(report.type).toBe("task");
      const tool = {
        type: "tool",
        from: "first-mate",
        to: "all",
        ts: REPORT_REC.ts,
        text: `bash: ${REPORT}`,
      };
      const sys = {
        type: "system",
        from: "ty",
        to: "all",
        ts: REPORT_REC.ts,
        text: `Approved: ${REPORT}`,
      };
      const c = chatWith([report, tool, sys]);
      for (const e of [report, tool, sys])
        expectWrapped(c.item(T, e, 0, null, [e]), e.text);
    } finally {
      setRecordElements(false);
    }
  });

  it("no row of the column cuts a message's words off", async () => {
    const src = await Bun.file(joinPath(p, modDir, "chat.js")).text();
    const item = src.slice(
      src.indexOf("  item(t, e, i, prev"),
      src.indexOf("  filterTo(name, cx)"),
    );
    expect(item).not.toMatch(/truncate\(\)[^\n]*child\((e|att)\.text\)/);
    // The four kinds of row (system, inbox line, task or tool, message) each draw their words through wrapText. A
    // message's words are `att.text`: its text without the "[attached]" lines, which are drawn as chips (task
    // P4.SS1.SH1.T21). The inbox line of an agent's box came with task P10.SS1.SH1.T136.
    expect(item.match(/\be\.text\b/g)?.length).toBe(5);
    expect(item.match(/wrapText\([^)]*\)[^\n]*\be\.text\b/g)?.length).toBe(3);
    expect(item).toContain("splitAttachments(e.text)");
    expect(item.match(/wrapText\([^)]*\)[^\n]*\batt\.text\b/g)?.length).toBe(1);
  });
});

describe("team chat: the Fleet Admiral's own lines show in the thread (P4.SS1.SH1.T15)", () => {
  const order = (list: Any[]) =>
    list.map((e) => `${e.from}: ${e.text}`.slice(0, 24));
  const want = [
    "ty: chat messages are tr",
    "first-mate: Fleet Admira",
    "ty: also if my replies h",
    "first-mate: Agreed, Flee",
    "ty: go",
  ];

  it("the whole team's chat lists them in order with the team's replies, drawn as yours", () => {
    setRecordElements(true);
    try {
      const c = chatWith(lib.mapLedgerEvents(LEDGER));
      const list = c.visible();
      expect(order(list)).toEqual(want);
      const row = c.item(T, list[0], 0, null, list);
      const text = walk(row).flatMap(own);
      expect(text).toContain("You");
      expect(text).toContain("chat messages are truncated.. whats the point");
    } finally {
      setRecordElements(false);
    }
  });

  it("filtered to first-mate (its avatar clicked, or its page open), the Admiral's lines stay between its replies", () => {
    const c = chatWith(lib.mapLedgerEvents([...LEDGER, REPORT_REC]), {
      filter: "first-mate",
    });
    expect(order(c.visible())).toEqual(want);
  });

  it("in the First Mate conversation, what the Admiral typed there shows in order with its answers", () => {
    // Lines typed in that conversation go to its terminal and are kept here (logLocalChat), not in the ledger.
    const name = "first-mate-t15";
    lib.logLocalChat(`fm:${name}`, {
      to: name,
      text: "where are we?",
      ts: "2026-12-12T14:20:30.000Z",
    });
    const answer = {
      v: 1,
      id: "fa",
      ts: "2026-12-12T14:21:30.000Z",
      kind: "message.say",
      actor: name,
      data: { from: name, to: "admiral", text: "Two tasks in flight." },
    };
    lib.logLocalChat(`fm:${name}`, {
      to: name,
      text: "and the chat fix?",
      ts: "2026-12-12T14:22:30.000Z",
    });
    const c = chatWith(lib.mapLedgerEvents([answer]), {
      fmTo: { name, label: "First Mate", address: "t7r" },
    });
    expect(c.visible().map((e: Any) => `${e.from}: ${e.text}`)).toEqual([
      "ty: where are we?",
      `${name}: Two tasks in flight.`,
      "ty: and the chat fix?",
    ]);
  });

  it("a filter still leaves out what other agents said to each other", () => {
    const other = {
      v: 1,
      id: "x",
      ts: "2026-12-12T14:40:00.000Z",
      kind: "message.say",
      actor: "cmd-a",
      data: { from: "cmd-a", to: "cmd-b", text: "between them" },
    };
    const otherAll = {
      ...other,
      id: "y",
      data: { from: "cmd-a", to: "all", text: "to everyone" },
    };
    const c = chatWith(lib.mapLedgerEvents([...LEDGER, other, otherAll]), {
      filter: "first-mate",
    });
    expect(order(c.visible())).toEqual(want);
  });
});
