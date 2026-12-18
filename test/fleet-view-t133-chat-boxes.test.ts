// Task P10.SS1.SH1.T133: the Fleet Admiral, 18 Dec 2026 11:23: "also i only want to seee reports from first mate or
// director in the chat box not every subagent  for subagent messages i want to be able to click on the subagetnt on
// the right sidfe tool bar and read thoswe messages from individual sub agents in those boxces . also when i expand
// the chat window i should still see icons for the sub agent chats too right now i see no icons   just the chat
// window". The team chat column (mods/fleet-view/chat.js) listed every agent's lines and reports in the main chat,
// and drew the agents' icons only in its collapsed rail, so the open or full-width chat had none.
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

const CMD = "cmd-p10.ss1.sh1.t131";
const rec = (i: number, kind: string, actor: string, data: object) => ({
  v: 1,
  id: `r${i}`,
  ts: `2026-12-18T11:${String(10 + i).padStart(2, "0")}:00.000Z`,
  kind,
  actor,
  data,
});
// One morning of the FleetCommand ledger as the chat reads it ("admiral" in the ledger is "ty" on screen).
const LEDGER = [
  rec(0, "message.say", "admiral", {
    from: "admiral",
    to: "all",
    text: "status?",
  }),
  rec(1, "message.say", "first-mate", {
    from: "first-mate",
    to: "admiral",
    text: "FM: two tasks running.",
  }),
  rec(2, "ship.report", CMD, {
    state: "working",
    line: "CMD: writing fleets.ts",
    task: "P10.SS1.SH1.T131",
  }),
  rec(3, "message.say", CMD, {
    from: CMD,
    to: "admiral",
    text: "CMD: which protocol number?",
  }),
  rec(4, "message.say", CMD, {
    from: CMD,
    to: "first-mate",
    text: "CMD to FM: blocked on ROG",
  }),
  rec(5, "message.say", "director", {
    from: "director",
    to: "admiral",
    text: "DIR: nudged two agents.",
  }),
  rec(6, "message.say", "watcher", {
    from: "watcher",
    to: "admiral",
    text: "WATCH: oMLX is down",
  }),
  rec(7, "message.say", "admiral", {
    from: "admiral",
    to: CMD,
    text: "ADM to CMD: use 3",
  }),
];
const PROJECT = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  agents: [{ name: "first-mate" }, { name: CMD, commander: true }],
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
const texts = (list: Any[]) => list.map((e) => String(e.text).split(":")[0]);
const ids = (root: unknown) =>
  walk(root).flatMap((el) =>
    ((el as Drawn).__ops ?? [])
      .filter(([n]) => n === "id")
      .map(([, v]) => String(v)),
  );

describe("main chat: the First Mate and the Director only (P10.SS1.SH1.T133)", () => {
  it("lists the owner's lines and the First Mate's and Director's lines, and no Commander report or line", () => {
    // Task P10.SS1.SH1.T136: a Commander's line to the First Mate is in its own box only; the owner's own lines stay.
    expect(texts(chatWith().visible())).toEqual([
      "status?",
      "FM",
      "DIR",
      "ADM to CMD",
    ]);
  });

  it("a Commander's own box lists its report and its lines, and not the owner's team lines", () => {
    expect(texts(chatWith({ filter: CMD }).visible())).toEqual([
      "CMD",
      "CMD",
      "CMD to FM",
      "ADM to CMD",
    ]);
  });

  it("a line written in a Commander's box goes to that Commander", () => {
    expect(chatWith({ filter: CMD }).target()).toBe(CMD);
    expect(chatWith().target()).toBe("all");
  });

  it("the side strip has an icon for every other agent, a watcher too, and none for the main voices or the owner", () => {
    expect(chatMod.sideAgents(PROJECT, lib.mapLedgerEvents(LEDGER))).toEqual([
      CMD,
      "watcher",
    ]);
  });
});

describe("the open and full-width chat keep the agents' icons (P10.SS1.SH1.T133)", () => {
  it("the strip draws the main chat icon and one icon per agent, the open box lit; a click opens that box", () => {
    setRecordElements(true);
    try {
      const c = chatWith();
      const strip = c.agentStrip(T);
      expect(ids(strip)).toEqual(
        expect.arrayContaining([
          "mp-chat-side",
          "mp-cs-main",
          `mp-cs-${CMD}`,
          "mp-cs-watcher",
        ]),
      );
      c.openBox(CMD);
      expect(c.filter).toBe(CMD);
      expect(texts(c.visible())[0]).toBe("CMD");
      c.openBox(null);
      expect(c.filter).toBeNull();
    } finally {
      setRecordElements(false);
    }
  });

  it("the open panel's draw puts the strip beside the conversation, at normal and at full width", async () => {
    const src = await Bun.file(joinPath(p, modDir, "chat.js")).text();
    const draw = src.slice(
      src.indexOf("  draw(cx) {"),
      src.indexOf("  conversationBody(t, cx"),
    );
    const after = draw.slice(
      draw.indexOf("if (isCollapsed(RIGHT)) return this.rail(t);"),
    );
    // Past the collapsed rail (the open and full-width panel): the strip is drawn whatever `full` is.
    expect(after).toContain("this.agentStrip(t)");
    expect(after).not.toMatch(/full[^\n]*agentStrip/);
  });

  it("the proof window's every frame is taken after a throwaway one, and the palette's full width is framed before any box is picked (task P10.SS1.SH1.T137)", async () => {
    const src = await Bun.file(
      joinPath(p, "dev", "t133-chat-boxes-window.ts"),
    ).text();
    const shot = src.slice(
      src.indexOf("const shot ="),
      src.indexOf("const desk ="),
    );
    // The throwaway frame comes first, then the kept one.
    expect(shot.indexOf('".settle.png"')).toBeGreaterThan(-1);
    expect(shot.indexOf('".settle.png"')).toBeLessThan(
      shot.indexOf("`${name}.png`"),
    );
    // The palette command runs and is framed before the first agent box is picked.
    const full = src.indexOf('"fleet-view.chat-full"');
    expect(full).toBeGreaterThan(-1);
    expect(full).toBeLessThan(src.indexOf("fleet-view.chat-pick:${agent}"));
    expect(src).toContain('shot("1b-main-chat-full-from-palette")');
  });
});
