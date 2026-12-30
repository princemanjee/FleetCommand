// The Ship's Log screen: the pure parts (tree rows, one conversation, who a reply goes to).
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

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
    expect(init).toContain("shipslogInput(this)");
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
    expect(sl).toContain("track_scroll(scroll)");
    // The reply row is above the scrolling lines, not inside them (newest first, P1.SS2.SH1.T11).
    expect(sl.indexOf('id("mp-sl-in")')).toBeLessThan(
      sl.indexOf('scrollY("mp-sl-lines"'),
    );
    // Scrolled to the newest line, the first, from a timer, never during render.
    expect(sl).toMatch(
      /cx\.timer\.after\(1, \(cx\) => \{ try \{ scroll\.scroll_to_item\(0\)/,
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
      sl.indexOf("Input.new(input)"),
    );
    // The handler also makes a released field again (bug B31), so it is a block; it still stops the press first.
    expect(field).toContain('.on_mouse_down("left", (_e, cx) => {');
    expect(field).toContain("cx.stop_propagation();");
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

describe("fleet-view: Ship's Log shows the whole fleet and names every scope honestly (bug B10)", () => {
  let m: Mod;
  let lib: Mod;
  beforeAll(async () => {
    m = await import(pathToFileURL(joinPath(p, modDir, "shipslog.js")).href);
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
  });
  afterEach(() => {
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    resetSharedStore();
    lib.resetStore();
    lib.resetReads();
    if ((globalThis as Mod).__fvFleetList) {
      (globalThis as Mod).__fvFleetList.at = 0;
      (globalThis as Mod).__fvFleetList.busy = 0;
    }
    m.resetShipsLogState();
  });

  const sdLocalClaire = {
    slug: "local:Claire-s",
    name: "Claire-s",
    path: "C:/work/Claire-s",
    fleet: "local",
    fleetLabel: "This fleet",
    local: true,
  };
  const sdLocalFc = {
    slug: "local:FleetCommand",
    name: "FleetCommand",
    path: "C:/work/FleetCommand",
    fleet: "local",
    fleetLabel: "This fleet",
    local: true,
  };
  const sdMacFc = {
    slug: "macstudios-mac-studio:FleetCommand",
    name: "FleetCommand",
    path: "/work/repos/FleetCommand",
    fleet: "macstudios-mac-studio",
    fleetLabel: "macstudios-mac-studio",
    local: false,
  };

  const mergedSample = () =>
    m.mergeLogs([
      {
        sd: sdLocalClaire,
        log: {
          nodes: [
            node("admiral", "fleet-admiral", null, 0),
            node("first-mate", "first-mate", "admiral", 1),
            node("P1.SS1.SH1.T1", "commander", "first-mate", 1),
          ],
          entries: [
            {
              id: "c1",
              ts: "2026-12-01T08:00:00Z",
              kind: "report",
              from: "P1.SS1.SH1.T1",
              to: "first-mate",
              text: "claire line",
            },
          ],
        },
      },
      {
        sd: sdLocalFc,
        log: {
          nodes: [
            node("admiral", "fleet-admiral", null, 1),
            node("first-mate", "first-mate", "admiral", 1),
            node("P1.SS1.SH1.T1", "commander", "first-mate", 2),
          ],
          entries: [
            {
              id: "f1",
              ts: "2026-12-02T09:00:00Z",
              kind: "say",
              from: "P1.SS1.SH1.T1",
              to: "admiral",
              text: "local question",
            },
            {
              id: "f2",
              ts: "2026-12-02T09:05:00Z",
              kind: "say",
              from: "admiral",
              to: "P1.SS1.SH1.T1",
              text: "local answer",
            },
          ],
        },
      },
      {
        sd: sdMacFc,
        log: {
          nodes: [
            node("admiral", "fleet-admiral", null, 1),
            node("first-mate", "first-mate", "admiral", 0),
            node("P1.SS1.SH1.T1", "commander", "first-mate", 1),
          ],
          entries: [
            {
              id: "m1",
              ts: "2026-12-02T10:00:00Z",
              kind: "say",
              from: "P1.SS1.SH1.T1",
              to: "admiral",
              text: "mac question",
            },
          ],
        },
      },
    ]);

  it("merges multiple spacedocks across both fleets, keeps colliding task ids distinct, and routes replies to the right spacedock and fleet", () => {
    const merged = mergedSample();
    expect(merged.multi).toBe(true);
    // Chronological oldest-first across all spacedocks and both fleets.
    expect(merged.entries.map((e: Mod) => e.text)).toEqual([
      "claire line",
      "local question",
      "local answer",
      "mac question",
    ]);

    // Collapsed tree shows Fleet Admiral + spacedocks sorted newest-activity first (Mac FC -> Local FC -> Claire-s).
    const collapsed = m.visibleTreeRows(merged.nodes, new Set());
    expect(
      collapsed.map((r: Mod) => [r.rank, r.spacedock ?? r.id, r.fleet ?? ""]),
    ).toEqual([
      ["fleet-admiral", "admiral", ""],
      ["spacedock", "FleetCommand", "macstudios-mac-studio"],
      ["spacedock", "FleetCommand", "local"],
      ["spacedock", "Claire-s", "local"],
    ]);

    // Expanding Mac FleetCommand reveals its chain of command without mixing local FleetCommand's same-named T1.
    const macSdNode = collapsed[1];
    const expanded = m.visibleTreeRows(merged.nodes, new Set([macSdNode.id]));
    const macCmdNode = expanded.find(
      (r: Mod) =>
        r.agentId === "P1.SS1.SH1.T1" && r.fleet === "macstudios-mac-studio",
    );
    expect(macCmdNode).toBeTruthy();
    expect(
      m.conversation(merged, macSdNode.id).map((e: Mod) => e.text),
    ).toEqual(["mac question"]);
    expect(
      m.conversation(merged, macCmdNode.id).map((e: Mod) => e.text),
    ).toEqual(["mac question"]);
    expect(m.conversation(merged, "admiral")).toHaveLength(4);

    // Local answer to P1.SS1.SH1.T1 does not clear Mac's P1.SS1.SH1.T1 waiting question.
    const waiting = m.waitingOnOwner(merged);
    expect(waiting.map((e: Mod) => `${e.fleet}:${e.text}`)).toEqual([
      "macstudios-mac-studio:mac question",
    ]);

    // Replies route to the right spacedock & fleet.
    const fromAll = m.replyDestination(merged, "admiral");
    expect(fromAll.to).toBe("P1.SS1.SH1.T1");
    expect(fromAll.sd.fleet).toBe("macstudios-mac-studio");
    expect(fromAll.sd.path).toBe(sdMacFc.path);

    const localSdNode = collapsed[2];
    const fromLocalSd = m.replyDestination(merged, localSdNode.id);
    expect(fromLocalSd.to).toBe("P1.SS1.SH1.T1");
    expect(fromLocalSd.sd.fleet).toBe("local");
    expect(fromLocalSd.sd.path).toBe(sdLocalFc.path);

    const fromMacCmd = m.replyDestination(merged, macCmdNode.id);
    expect(fromMacCmd.to).toBe("P1.SS1.SH1.T1");
    expect(fromMacCmd.sd.fleet).toBe("macstudios-mac-studio");
  });

  it("shows 'Everything in the fleet' only when every fleet and spacedock is loaded without errors", () => {
    const merged = mergedSample();
    const choices = [
      { value: "local", label: "This fleet", local: true, reachable: true },
      {
        value: "macstudios-mac-studio",
        label: "macstudios-mac-studio",
        local: false,
        reachable: true,
      },
      { value: "all", label: "All fleets", all: true, reachable: true },
    ];
    expect(
      m.conversationHeading({
        log: merged,
        selected: "admiral",
        fleetSel: "all",
        pickedSd: null,
        fleetChoices: choices,
        partial: false,
      }),
    ).toBe("Everything in the fleet");

    // Partial (unreachable or errored fleet) must never claim "Everything in the fleet".
    expect(
      m.conversationHeading({
        log: merged,
        selected: "admiral",
        fleetSel: "all",
        pickedSd: null,
        fleetChoices: choices,
        partial: true,
      }),
    ).toBe("Partial fleet log");

    // Narrowed to one fleet names that fleet, not the whole fleet.
    expect(
      m.conversationHeading({
        log: merged,
        selected: "admiral",
        fleetSel: "local",
        pickedSd: null,
        fleetChoices: choices,
        partial: false,
      }),
    ).toBe("Everything in This fleet");
    expect(
      m.conversationHeading({
        log: merged,
        selected: "admiral",
        fleetSel: "macstudios-mac-studio",
        pickedSd: null,
        fleetChoices: choices,
        partial: false,
      }),
    ).toBe("Everything in macstudios-mac-studio");

    // Picked spacedock names both spacedock and fleet.
    expect(
      m.conversationHeading({
        log: merged,
        selected: "admiral",
        fleetSel: "all",
        pickedSd: sdMacFc,
        fleetChoices: choices,
        partial: false,
      }),
    ).toBe("FleetCommand · macstudios-mac-studio");

    // Selecting a spacedock or agent node names it with its spacedock and fleet.
    const macSdNode = merged.nodes.find(
      (n: Mod) => n.rank === "spacedock" && n.fleet === "macstudios-mac-studio",
    );
    expect(
      m.conversationHeading({
        log: merged,
        selected: macSdNode.id,
        fleetSel: "all",
        pickedSd: null,
        fleetChoices: choices,
      }),
    ).toBe("FleetCommand · macstudios-mac-studio");

    const macAgentNode = merged.nodes.find(
      (n: Mod) =>
        n.agentId === "P1.SS1.SH1.T1" && n.fleet === "macstudios-mac-studio",
    );
    expect(
      m.conversationHeading({
        log: merged,
        selected: macAgentNode.id,
        fleetSel: "all",
        pickedSd: null,
        fleetChoices: choices,
      }),
    ).toBe("P1.SS1.SH1.T1 · FleetCommand · macstudios-mac-studio");
  });

  it("loadShipsLog reads every spacedock on both fleets even with no spacedock open, falling back when a remote fleetctl lacks --all", async () => {
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args = []) => {
      const a = args.map(String);
      calls.push(a);
      if (a[0] === "fleet" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify({
            fleets: [
              {
                name: "local",
                local: true,
                reachable: true,
                compatible: true,
              },
              {
                name: "macstudios-mac-studio",
                local: false,
                reachable: true,
                compatible: true,
              },
            ],
            unreachable: [],
          }),
          stderr: "",
        };
      }
      if (a[0] === "spacedock" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              name: "Claire-s",
              path: "C:/work/Claire-s",
              exists: true,
            },
            {
              name: "FleetCommand",
              path: "C:/work/FleetCommand",
              exists: true,
            },
          ]),
          stderr: "",
        };
      }
      if (
        a[0] === "--fleet" &&
        a[1] === "macstudios-mac-studio" &&
        a[2] === "spacedock" &&
        a[3] === "ls"
      ) {
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              name: "FleetCommand",
              path: "/work/repos/FleetCommand",
              exists: true,
            },
            {
              name: "ToolManager",
              path: "/work/repos/ToolManager",
              exists: true,
            },
          ]),
          stderr: "",
        };
      }
      // Local supports --all in one call.
      if (a[0] === "shipslog" && a.includes("--all")) {
        return {
          code: 0,
          stdout: JSON.stringify({
            spacedocks: [
              {
                spacedock: "Claire-s",
                path: "C:/work/Claire-s",
                nodes: [
                  node("admiral", "fleet-admiral", null, 0),
                  node("first-mate", "first-mate", "admiral", 1),
                  node("P1.SS1.SH1.T1", "commander", "first-mate", 1),
                ],
                entries: [
                  {
                    id: "cl1",
                    ts: "2026-12-01T08:00:00Z",
                    kind: "report",
                    from: "P1.SS1.SH1.T1",
                    to: "first-mate",
                    text: "claire report",
                  },
                ],
              },
              {
                spacedock: "FleetCommand",
                path: "C:/work/FleetCommand",
                nodes: [
                  node("admiral", "fleet-admiral", null, 1),
                  node("first-mate", "first-mate", "admiral", 1),
                  node("P10.SS1.SH1.T14", "commander", "first-mate", 1),
                ],
                entries: [
                  {
                    id: "fc1",
                    ts: "2026-12-02T09:00:00Z",
                    kind: "say",
                    from: "P10.SS1.SH1.T14",
                    to: "admiral",
                    text: "local fc waiting",
                  },
                ],
              },
            ],
          }),
          stderr: "",
        };
      }
      // Remote Mac runs an older fleetctl without --all -> rejects --all, answers per-spacedock --root.
      if (
        a[0] === "--fleet" &&
        a[1] === "macstudios-mac-studio" &&
        a[2] === "shipslog"
      ) {
        if (a.includes("--all")) {
          return {
            code: 1,
            stdout: "",
            stderr: "fleetctl shipslog: unknown option --all",
          };
        }
        const rootIdx = a.indexOf("--root");
        const root = rootIdx >= 0 ? a[rootIdx + 1] : "";
        if (root === "/work/repos/FleetCommand") {
          return {
            code: 0,
            stdout: JSON.stringify({
              nodes: [
                node("admiral", "fleet-admiral", null, 1),
                node("first-mate", "first-mate", "admiral", 0),
                node("P9.SS1.SH1.T2", "commander", "first-mate", 1),
              ],
              entries: [
                {
                  id: "mac1",
                  ts: "2026-12-02T10:00:00Z",
                  kind: "say",
                  from: "P9.SS1.SH1.T2",
                  to: "admiral",
                  text: "mac fc waiting",
                },
              ],
            }),
            stderr: "",
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({
            nodes: [node("admiral", "fleet-admiral", null, 0)],
            entries: [],
          }),
          stderr: "",
        };
      }
      return { code: 0, stdout: "[]", stderr: "" };
    });

    // No spacedock open (just Ship's Log from the activity bar).
    sharedStore.set("mp.view", { kind: "shipslog" });
    await m.loadShipsLog();

    const st = m.shipslogState();
    expect(st.failed).toBeNull();
    expect(st.partial).toBe(false);
    expect(st.errors).toEqual([]);
    // Contains Claire-s, local FleetCommand, AND Mac FleetCommand (not Claire-s alone!).
    expect(
      st.log.entries.map((e: Mod) => `${e.fleet}:${e.spacedock}:${e.text}`),
    ).toEqual([
      "local:Claire-s:claire report",
      "local:FleetCommand:local fc waiting",
      "macstudios-mac-studio:FleetCommand:mac fc waiting",
    ]);
    // Both unanswered lines (local + Mac) are read; the header's number is not made from them (P31.SS1.SH1.T9).
    expect(m.waitingOnOwner(st.log)).toHaveLength(2);
    // Remote fleet fell back from --all to per-spacedock --root reads.
    expect(
      calls.some(
        (c) =>
          c[0] === "--fleet" &&
          c[1] === "macstudios-mac-studio" &&
          c.includes("--root") &&
          c.includes("/work/repos/FleetCommand"),
      ),
    ).toBe(true);
  });

  it("marks the log partial when a fleet is unreachable and renders scope controls cleanly", async () => {
    setExecHandler(async (_cmd, args = []) => {
      const a = args.map(String);
      if (a[0] === "fleet" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify({
            fleets: [
              {
                name: "local",
                local: true,
                reachable: true,
                compatible: true,
              },
            ],
            unreachable: [{ name: "macstudios-mac-studio", reason: "offline" }],
          }),
          stderr: "",
        };
      }
      if (a[0] === "spacedock" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              name: "FleetCommand",
              path: "C:/work/FleetCommand",
              exists: true,
            },
          ]),
          stderr: "",
        };
      }
      if (a[0] === "shipslog" && a.includes("--all")) {
        return {
          code: 0,
          stdout: JSON.stringify({
            spacedocks: [
              {
                spacedock: "FleetCommand",
                path: "C:/work/FleetCommand",
                nodes: [
                  node("admiral", "fleet-admiral", null, 0),
                  node("first-mate", "first-mate", "admiral", 1),
                  node("P10.SS1.SH1.T14", "commander", "first-mate", 1),
                ],
                entries: [
                  {
                    id: "fc1",
                    ts: "2026-12-02T09:00:00Z",
                    kind: "report",
                    from: "P10.SS1.SH1.T14",
                    to: "first-mate",
                    text: "local working",
                  },
                ],
              },
            ],
          }),
          stderr: "",
        };
      }
      return { code: 0, stdout: "[]", stderr: "" };
    });

    sharedStore.set("mp.view", { kind: "shipslog" });
    await m.loadShipsLog();
    const st = m.shipslogState();
    expect(st.partial).toBe(true);
    expect(st.errors.join(" ")).toContain("macstudios-mac-studio");
    expect(st.errors.join(" ")).toContain("offline");
    expect(
      m.conversationHeading({
        log: st.log,
        selected: st.selected,
        fleetSel: "all",
        pickedSd: st.pickedSd,
        fleetChoices: st.choices,
        partial: st.partial,
      }),
    ).toBe("Partial fleet log");

    // Rendering the screen with the mock theme succeeds and mounts the scope bar.
    const t = {
      surface: "#111",
      border: "#333",
      foreground: "#fff",
      muted: "#aaa",
      dim: "#777",
      accent: "#4af",
      hover: "#222",
      raised: "#1a1a1a",
      popover: "#1c1c1c",
      input: "#444",
      background: "#000",
    };
    const cx = {
      spawn: () => {},
      notify: () => {},
      timer: { after: () => {} },
    };
    const rendered = m.shipslogView({}, t, cx);
    expect(rendered).toBeTruthy();

    // Switching to "local" clears the unreachable remote fleet warning immediately on render.
    lib.chooseFleet("local"); // chosen in this session (bug B27)
    m.shipslogView({}, t, cx);
    expect(st.partial).toBe(false);
    expect(st.errors).toEqual([]);
    expect(
      m.conversationHeading({
        log: st.log,
        selected: st.selected,
        fleetSel: "local",
        pickedSd: st.pickedSd,
        fleetChoices: st.choices,
        partial: st.partial,
      }),
    ).toBe("Everything in This fleet");
  });

  it("renders First Mate and watcher supervisor lines with their reasons, sent text and rule, without inflating waitingOnOwner (P15.SS1.SH1.T2, D3)", async () => {
    setExecHandler(async (_cmd, args = []) => {
      const a = args.map(String);
      if (a[0] === "fleet" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify({
            fleets: [
              {
                name: "local",
                local: true,
                reachable: true,
                compatible: true,
              },
            ],
            unreachable: [],
          }),
          stderr: "",
        };
      }
      if (a[0] === "spacedock" && a[1] === "ls") {
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              name: "FleetCommand",
              path: "/work/FleetCommand",
              exists: true,
            },
          ]),
          stderr: "",
        };
      }
      if (a[0] === "shipslog" && a.includes("--all")) {
        return {
          code: 0,
          stdout: JSON.stringify({
            spacedocks: [
              {
                spacedock: "FleetCommand",
                path: "/work/FleetCommand",
                nodes: [
                  node("admiral", "fleet-admiral", null, 0),
                  node("first-mate", "first-mate", "admiral", 3),
                  node("P15.SS1.SH1.T2", "commander", "first-mate", 3),
                ],
                entries: [
                  {
                    id: "s1",
                    ts: "2026-12-18T10:00:00Z",
                    kind: "supervisor",
                    from: "first-mate",
                    to: "P15.SS1.SH1.T2",
                    action: "checked",
                    task: "P15.SS1.SH1.T2",
                    why: "branch clean and tests passing",
                    source: "first-mate",
                    text: "branch clean and tests passing",
                  },
                  {
                    id: "s2",
                    ts: "2026-12-18T10:05:00Z",
                    kind: "supervisor",
                    from: "first-mate",
                    to: "P15.SS1.SH1.T2",
                    action: "nudged",
                    task: "P15.SS1.SH1.T2",
                    why: "stopped after formatting error",
                    sent: "run bun run format",
                    rule: "L-4",
                    source: "first-mate",
                    text: 'stopped after formatting error — sent: "run bun run format" (rule L-4)',
                  },
                  {
                    id: "s3",
                    ts: "2026-12-18T10:10:00Z",
                    kind: "supervisor",
                    from: "first-mate",
                    to: "P15.SS1.SH1.T2",
                    action: "restart",
                    task: "P15.SS1.SH1.T2",
                    why: "open tasks (attempt 1/3)",
                    source: "watcher",
                    text: "open tasks (attempt 1/3)",
                  },
                ],
              },
            ],
          }),
          stderr: "",
        };
      }
      return { code: 0, stdout: "[]", stderr: "" };
    });

    sharedStore.set("mp.view", { kind: "shipslog" });
    await m.loadShipsLog();
    const st = m.shipslogState();
    expect(st.log.entries).toHaveLength(3);
    expect(m.waitingOnOwner(st.log)).toEqual([]);
    expect(m.conversation(st.log, "first-mate")).toHaveLength(3);
    expect(m.conversation(st.log, "P15.SS1.SH1.T2")).toHaveLength(3);
    expect(m.supervisorActionLabel("left_for_owner")).toBe("left for owner");
    expect(m.supervisorActionLabel("gave_up")).toBe("gave up on");
    // The Director's starts (task P10.SS1.SH1.T165).
    expect(m.supervisorActionLabel("started")).toBe("started");
    // The Director's review of blocked Tasks (task P10.SS1.SH1.T172).
    expect(m.supervisorActionLabel("unblocked")).toBe("unblocked");
    expect(m.supervisorActionLabel("raised")).toBe("raised to the First Mate");

    const t = {
      surface: "#111",
      border: "#333",
      foreground: "#fff",
      muted: "#aaa",
      dim: "#777",
      accent: "#4af",
      hover: "#222",
      raised: "#1a1a1a",
      popover: "#1c1c1c",
      input: "#444",
      background: "#000",
    };
    const cx = {
      spawn: () => {},
      notify: () => {},
      timer: { after: () => {} },
    };
    setRecordElements(true);
    let tree: unknown;
    try {
      tree = m.shipslogView({}, t, cx);
    } finally {
      setRecordElements(false);
    }
    const texts: string[] = [];
    const collect = (node: unknown) => {
      if (typeof node === "string") texts.push(node);
      else if (Array.isArray(node)) for (const x of node) collect(x);
      else if (
        node &&
        (typeof node === "object" || typeof node === "function")
      ) {
        const ops = (node as { __ops?: [string, unknown[]][] }).__ops;
        if (Array.isArray(ops)) {
          for (const [name, args] of ops) {
            if (name === "child" || name === "children") collect(args);
          }
        }
      }
    };
    collect(tree);
    expect(texts).toContain("checked");
    expect(texts).toContain("branch clean and tests passing");
    expect(texts).toContain("nudged");
    expect(texts).toContain("stopped after formatting error");
    expect(texts).toContain("Sent: run bun run format");
    expect(texts).toContain("rule L-4");
    expect(texts).toContain("restarted");
    expect(texts).toContain("open tasks (attempt 1/3)");
    expect(texts).toContain("auto");
  });
});

describe('Ship\'s Log: no "all" in the chain, a file is a chip (task P30.SS2.SH6.T2)', () => {
  let m: Mod;
  beforeAll(async () => {
    m = await import(pathToFileURL(joinPath(p, modDir, "shipslog.js")).href);
  });
  const sd = { name: "demo", path: "demo", fleet: "local" };
  const team = {
    nodes: [
      node("admiral", "fleet-admiral", null, 1),
      node("first-mate", "first-mate", "admiral", 0),
      node("all", "agent", "first-mate", 2),
      node("P1.SS1.SH1.T1", "commander", "first-mate", 1),
    ],
    entries: [
      {
        id: "a",
        ts: "2026-12-01T08:00:00Z",
        kind: "say",
        from: "P1.SS1.SH1.T1",
        to: "all",
        text: "to the team",
      },
    ],
  };

  it("lists no agent called all, in one spacedock or several, and keeps the line", () => {
    for (const sources of [
      [{ sd, log: team }],
      [
        { sd, log: team },
        { sd: { ...sd, name: "other", path: "other" }, log: team },
      ],
    ]) {
      const merged = m.mergeLogs(sources);
      const ids = merged.nodes.map(
        (n: { agentId?: string; id: string }) => n.agentId ?? n.id,
      );
      expect(ids).not.toContain("all");
      expect(ids).toContain("P1.SS1.SH1.T1");
      expect(m.conversation(merged, "admiral")).toHaveLength(sources.length);
    }
  });

  it("lists no agent called team either", () => {
    const merged = m.mergeLogs([
      {
        sd,
        log: {
          nodes: [...team.nodes, node("team", "agent", "first-mate", 1)],
          entries: team.entries,
        },
      },
    ]);
    expect(merged.nodes.map((n: { id: string }) => n.id)).not.toContain("team");
  });

  it("leaves out a First Mate that was there only for all", () => {
    const only = {
      nodes: [
        node("admiral", "fleet-admiral", null, 1),
        node("first-mate", "first-mate", "admiral", 0),
        node("all", "agent", "first-mate", 1),
      ],
      entries: [],
    };
    expect(
      m.mergeLogs([{ sd, log: only }]).nodes.map((n: { id: string }) => n.id),
    ).toEqual(["admiral"]);
  });

  it("draws an attached file as its name and size, never its path", () => {
    const t = new Proxy({}, { get: () => "#000000" });
    const text =
      "see this [attached] notes.txt (17 B): /tmp/fleet/chat-files/ab12/notes.txt";
    setRecordElements(true);
    let tree: unknown;
    try {
      tree = m.line(
        t,
        { id: "x", from: "a", to: "b", kind: "say", text },
        0,
        new Set(),
        false,
      );
    } finally {
      setRecordElements(false);
    }
    const shown: string[] = [];
    const tips: string[] = [];
    const walk = (n: unknown) => {
      if (typeof n === "string") shown.push(n);
      else if (Array.isArray(n)) for (const x of n) walk(x);
      else if (n && (typeof n === "object" || typeof n === "function")) {
        for (const [name, args] of (n as { __ops?: [string, unknown[]][] })
          .__ops ?? []) {
          if (name === "child" || name === "children") walk(args);
          if (name === "tooltip") tips.push(String(args[0]));
        }
      }
    };
    walk(tree);
    expect(shown).toContain("see this");
    expect(shown).toContain("notes.txt");
    expect(shown).toContain("17 B");
    expect(shown.join(" ")).not.toContain("chat-files");
    expect(shown.join(" ")).not.toContain("[attached]");
    // The path stays one hover away, as in the chat.
    expect(tips).toContain("/tmp/fleet/chat-files/ab12/notes.txt");
  });
});

describe("Ship's Log header: the shared count of what waits on the owner (task P31.SS1.SH1.T9)", () => {
  let m: Mod;
  beforeAll(async () => {
    m = await import(pathToFileURL(joinPath(p, modDir, "shipslog.js")).href);
  });
  afterEach(() => {
    resetSharedStore();
    m.resetShipsLogState();
  });

  const cx = {
    spawn: () => {},
    notify: () => {},
    timer: { after: () => {} },
  };
  const draw = () =>
    m.shipslogView({}, new Proxy({}, { get: () => "#000000" }), cx);
  // Demo mode reads a log that holds one unanswered line to the owner, without a program or a disk.
  const read = async () => {
    sharedStore.set("mp.demo", true);
    await m.loadShipsLog();
    expect(m.waitingOnOwner(m.shipslogState().log)).toHaveLength(1);
  };

  it("before the counts are read the header has no number, not the log's own lines", async () => {
    await read();
    expect(sharedStore.get("mp.shipslogN")).toBeUndefined();
  });

  it("it is the badge's number, not the number of unanswered lines", async () => {
    sharedStore.set("mp.mailboxN", 3);
    sharedStore.set("mp.decisions", { n: 1 });
    await read();
    expect(sharedStore.get("mp.shipslogN")).toBe(4);
  });

  it("follows a count that changes after the log was read, at the next draw", async () => {
    sharedStore.set("mp.mailboxN", 5);
    sharedStore.set("mp.decisions", { n: 1 });
    await read();
    sharedStore.set("mp.mailboxN", 3);
    draw();
    expect(sharedStore.get("mp.shipslogN")).toBe(4);
    // A count that is not known any more is not kept as the old number.
    sharedStore.set("mp.mailboxN", undefined);
    sharedStore.set("mp.decisions", { n: 0 });
    draw();
    expect(sharedStore.get("mp.shipslogN")).toBeUndefined();
  });

  it('a line is marked "waiting for you" only when the count counts it: the Mailbox\'s list', () => {
    const line = (id: string, ts: string) => ({
      id,
      ts,
      kind: "say",
      from: "P1.SS1.SH1.T1",
      to: "admiral",
      text: "May I?",
    });
    const item = (ts: string, more: object = {}) => ({
      id: ts,
      slug: "x",
      kind: "ask",
      from: "P1.SS1.SH1.T1",
      text: "May I?",
      ts,
      auto: false,
      ...more,
    });
    const lines = {
      entries: [
        line("asked", "t1"),
        line("said", "t2"),
        line("answered", "t3"),
        line("done", "t4"),
        line("snoozed", "t5"),
        line("older than the list", "t6"),
      ],
    };
    sharedStore.set("mp.mailboxLast", {
      at: "2026-12-30T00:00:00Z",
      items: [
        item("t1"),
        item("t2", { kind: "msg", text: "The notes are ready." }),
        item("t3", { auto: true }),
        item("t4"),
        item("t5"),
      ],
      done: ["t4"],
      snooze: { t5: "2099-01-01T00:00:00Z" },
    });
    const marked = () => m.countedLines(lines).map((e: { id: string }) => e.id);
    expect(marked()).toEqual([]); // the count is not read: nothing is said to be counted
    sharedStore.set("mp.mailboxN", 1);
    expect(marked()).toEqual(["asked"]);
  });
});
