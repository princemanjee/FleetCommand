// The Ship's Log screen: the pure parts (tree rows, one conversation, who a reply goes to).
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const node = (id: string, rank: string, parent: string | null, count = 1) => ({
  id,
  rank,
  label: rank,
  parent,
  count,
});
const log = {
  nodes: [
    node("admiral", "fleet-admiral", null),
    node("first-mate", "first-mate", "admiral"),
    node("captain-P1.SS1.SH1", "captain", "first-mate"),
    node("P1.SS1.SH1.T1", "commander", "captain-P1.SS1.SH1"),
    node("P1.SS1.SH2.T2", "commander", "first-mate"),
  ],
  entries: [
    {
      id: "a",
      ts: "2026-11-25T10:00:00Z",
      kind: "report",
      from: "P1.SS1.SH2.T2",
      to: "first-mate",
      text: "working",
    },
    {
      id: "b",
      ts: "2026-11-25T10:01:00Z",
      kind: "say",
      from: "P1.SS1.SH1.T1",
      to: "P1.SS1.SH2.T2",
      text: "which file?",
    },
    {
      id: "c",
      ts: "2026-11-25T10:02:00Z",
      kind: "say",
      from: "P1.SS1.SH2.T2",
      to: "admiral",
      text: "may I delete it?",
    },
  ],
};

describe("Ship's Log screen", () => {
  let m: Mod;
  beforeAll(async () => {
    m = await import(pathToFileURL(joinPath(p, modDir, "shipslog.js")).href);
  });

  it("the tree is one row per agent, depth first, children indented under their rank", () => {
    const rows = m.treeRows(log.nodes);
    expect(
      rows.map((r: { id: string; depth: number }) => [r.id, r.depth]),
    ).toEqual([
      ["admiral", 0],
      ["first-mate", 1],
      ["captain-P1.SS1.SH1", 2],
      ["P1.SS1.SH1.T1", 3],
      ["P1.SS1.SH2.T2", 2],
    ]);
  });

  it("the Fleet Admiral row shows the whole log; another agent shows what it sent or was sent", () => {
    expect(m.conversation(log, "admiral")).toHaveLength(3);
    expect(
      m.conversation(log, "P1.SS1.SH2.T2").map((e: { id: string }) => e.id),
    ).toEqual(["a", "b", "c"]);
    expect(
      m.conversation(log, "first-mate").map((e: { id: string }) => e.id),
    ).toEqual(["a"]);
    expect(m.conversation(log, "nobody")).toEqual([]);
  });

  it("a reply goes to the selected agent; on the Fleet Admiral row, to whoever wrote to the owner last", () => {
    expect(m.replyTarget(log, "P1.SS1.SH1.T1")).toBe("P1.SS1.SH1.T1");
    expect(m.replyTarget(log, "admiral")).toBe("P1.SS1.SH2.T2");
    expect(m.replyTarget({ nodes: log.nodes, entries: [] }, "admiral")).toBe(
      "first-mate",
    );
  });

  it("a question to the owner is one the owner has not answered", () => {
    expect(m.waitingOnOwner(log).map((e: { id: string }) => e.id)).toEqual([
      "c",
    ]);
    const answered = {
      ...log,
      entries: [
        ...log.entries,
        {
          id: "d",
          ts: "2026-11-25T10:03:00Z",
          kind: "say",
          from: "admiral",
          to: "P1.SS1.SH2.T2",
          text: "yes",
        },
      ],
    };
    expect(m.waitingOnOwner(answered)).toEqual([]);
  });

  it("the calls are fleetctl shipslog with the spacedock's path", () => {
    const sd = { path: "C:/work/app", fleet: "local" };
    expect(m.readCall(sd)).toEqual([
      ["shipslog", "--json"],
      { root: "C:/work/app" },
    ]);
    expect(m.sendCall(sd, "P1.SS1.SH2.T2", "use the inbox")).toEqual([
      ["shipslog", "send", "P1.SS1.SH2.T2", "use the inbox"],
      { root: "C:/work/app" },
    ]);
  });

  it("an empty or two-line reply is not sent", () => {
    expect(m.sendCall({ path: "x", fleet: "local" }, "a", "  ")).toBeNull();
    expect(
      m.sendCall({ path: "x", fleet: "local" }, "a", "one\ntwo"),
    ).toBeNull();
  });

  it("is wired in: sidebar, palette, header and a read-only call", () => {
    expect(src("sidebar.js")).toContain('id: "shipslog"');
    expect(src("palette.js")).toContain('cmd: "shipslog"');
    expect(src("toolbar.js")).toContain("shipslog");
    expect(src("workspace.js")).toContain("shipslogView");
    expect(src("lib.js")).toContain('["shipslog", "--json"]');
  });
});

describe("fleet-view: the Ship's Log icon", () => {
  it("the activity bar's Ship's Log entry draws the owner's badge picture", () => {
    const line = src("sidebar.js")
      .split("\n")
      .find((l) => l.includes('id: "shipslog"'));
    expect(line).toContain('img: "ships-log.png"');
    const png = readFileSync(joinPath(p, modDir, "icons", "ships-log.png"));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(128);
    expect(png.readUInt32BE(20)).toBe(128);
    // Colour type 6 (RGBA): the white background is transparent.
    expect(png[25]).toBe(6);
  });
});

describe("fleet-view: the Ship's Log reply field (task P8.SS1.SH1.T36)", () => {
  // InputState.new throws during render; the screen stayed on its loading skeleton with
  // "InputState.new(...) cannot run during render".
  it("is made in Workspace.init, never while the screen renders", () => {
    const sl = src("shipslog.js");
    const made = sl
      .split("\n")
      .filter(
        (l) => !l.trim().startsWith("//") && l.includes("InputState.new("),
      );
    expect(made).toHaveLength(1);
    const view = sl.slice(
      sl.indexOf("function conversationColumn"),
      sl.indexOf("// Demo mode"),
    );
    expect(view).not.toContain("InputState.new(");
    // Nothing the screen draws calls a function that makes the field (the old code called input() here).
    expect(view).not.toMatch(/\b(input|shipslogInput)\(\)/);
    expect(sl).not.toMatch(/function input\(\)/);
    const ws = src("workspace.js");
    const init = ws.slice(ws.indexOf("  init(cx) {"), ws.indexOf("  navPush("));
    expect(init).toContain("shipslogInput()");
  });
});

describe("fleet-view: the Ship's Log fits the window (task P8.SS1.SH1.T36)", () => {
  // Inside the page scroll the tree was cut off and the reply field sat below all 200 lines.
  it("is drawn outside the page scroll, with its own scrolling columns and the reply field pinned", () => {
    const ws = src("workspace.js");
    expect(ws).toMatch(
      /v\.kind === "shipslog" \? v_flex\(\)\.flex_1\(\)\.min_h\(0\)/,
    );
    const sl = src("shipslog.js");
    expect(sl).toContain('scrollY("mp-sl-tree"');
    expect(sl).toContain('scrollY("mp-sl-lines"');
    expect(sl).toContain("track_scroll(S.scroll)");
    // The reply row is above the scrolling lines, not inside them (newest first, P1.SS2.SH1.T11).
    expect(sl.indexOf('id("mp-sl-in")')).toBeLessThan(
      sl.indexOf('scrollY("mp-sl-lines"'),
    );
    // Scrolled to the newest line, the first, from a timer, never during render.
    expect(sl).toMatch(
      /cx\.timer\.after\(1, \(cx\) => \{ try \{ S\.scroll\.scroll_to_item\(0\)/,
    );
  });
});

describe("fleet-view: the Ship's Log shows the newest line first (P1.SS2.SH1.T11)", () => {
  it("reverses the conversation it draws", () => {
    const sl = src("shipslog.js");
    const col = sl.slice(
      sl.indexOf("function conversationColumn"),
      sl.indexOf("export function shipslogView"),
    );
    expect(col).toContain(
      "conversation(S.log, S.selected).slice(-SHOW).reverse()",
    );
    expect(col).toContain("newest first");
  });
});

describe("fleet-view: the Ship's Log reply field takes the click (task P8.SS1.SH1.T36)", () => {
  // The center view focuses itself on mouse down; the field must stop that, as the other reply fields do.
  it("stops the mouse down from reaching the view", () => {
    const sl = src("shipslog.js");
    const field = sl.slice(
      sl.indexOf('id("mp-sl-in")'),
      sl.indexOf("Input.new(S.input)"),
    );
    expect(field).toContain(
      '.on_mouse_down("left", (_e, cx) => cx.stop_propagation())',
    );
  });
});

describe("fleet-view: the chain-of-command rows fit their two lines (P1.SS2.SH1.T11)", () => {
  // A name and its rank in a 28 px dense row: each rank line ran into the next row's name.
  it("each tree row is the tall row, made for two lines of text", () => {
    const sl = src("shipslog.js");
    const at = sl.indexOf("mp-sl-n-");
    const row = sl.slice(at, sl.indexOf(".on_click", at));
    expect(row).toContain(".h(T.h.rowTall)");
    expect(row).not.toContain("rowDense");
  });
});
