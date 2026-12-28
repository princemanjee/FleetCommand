// Bug B46 (task P10.SS1.SH1.T59): the owner, 4 Dec 2026: "the side bar says 25 decisions needed but when i click
// in it says 2". The activity-bar badge, the page header, the page's rows, the Dashboard tile and the Mailbox each
// counted "decisions waiting" their own way: the page render and the refresh both wrote shared "mp.decisions"
// (over every fleet, B44), "mp.decisionsN" held the open holds alone, and the page listed only the fleet the
// selector shows. Now decisions.js `decisionsWaiting` is the one definition. This test renders the activity-bar
// badge and the Decisions page from one fixture (two fleets, holds open / deferred / answered, blocked and review
// tasks, one fleet filtered) and fails if any two of the numbers differ.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const url = (f: string) => pathToFileURL(joinPath(p, modDir, f)).href;
const mod: Mod = await import(url("decisions.js"));
const sel: Mod = await import(url("fleetsel.js"));
const sb: Mod = await import(url("sidebar.js"));
const lib: Mod = await import(url("lib.js"));
const mailbox: Mod = await import(url("mailbox.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;

const MAC = "b46-mac";
const MAC_DOCK = "/b46/mac/Orchard";
const PC_DOCK = "C:\\b46\\pc\\Lantern";
const item = (
  id: string,
  level: string,
  parent: string | null,
  extra = {},
) => ({
  id,
  level,
  parent,
  // Outward work: a blocked task with only the fixed options is listed only then (task P10.SS1.SH1.T74).
  title: `Release ${id}`,
  status: "doing",
  desc: "",
  ...extra,
});
const plan = (tasks: Record<string, string>) => [
  item("P1", "epic", null),
  item("P1.SS1", "feature", "P1"),
  item("P1.SS1.SH1", "sprint", "P1.SS1"),
  ...Object.entries(tasks).map(([id, status]) =>
    item(id, "task", "P1.SS1.SH1", { status }),
  ),
];
const snap = (tasks: Record<string, string>) => ({
  plan: plan(tasks),
  show: {},
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: null,
  reservations: [],
});
const hold = (id: string, state: string, extra = {}) => ({
  id,
  prompt: `${id}?`,
  options: ["Yes", "No"],
  reasons: "",
  state,
  ...extra,
});
// Task P10.SS1.SH1.T110: an answer recorded on the PC that never reached origin (bearings `unsynced`).
const UNSYNCED = { on: false };
// Each fleet: one open hold, one deferred hold, one answered hold, two blocked tasks, one task in review, one
// task still going. The PC has one more blocked task, so the two fleets' numbers differ.
const fleetJson = () => ({
  fleets: {
    fleets: [
      { name: "local", local: true, reachable: true, compatible: true },
      { name: MAC, local: false, reachable: true, compatible: true },
    ],
    unreachable: [],
  },
  groups: [
    {
      fleet: "local",
      ok: true,
      err: "",
      spacedocks: [{ name: "Lantern", path: PC_DOCK }],
      agents: [],
      bearings: {
        decisions: [
          {
            spacedock: "Lantern",
            path: PC_DOCK,
            holds: [
              hold("P9.D1", "open"),
              hold("P9.D2", "deferred", { until: "2026-12-31" }),
            ],
          },
        ],
        answered: [
          {
            spacedock: "Lantern",
            path: PC_DOCK,
            holds: [hold("P9.D3", "answered", { option: "Yes" })],
          },
        ],
        work: [],
        ...(UNSYNCED.on
          ? {
              unsynced: [
                {
                  spacedock: "Lantern",
                  path: PC_DOCK,
                  answers: [
                    {
                      id: "P9.D3",
                      at: "2026-12-16T19:00:00Z",
                      option: "Yes",
                      reason: "not committed: index.lock exists",
                    },
                  ],
                },
              ],
            }
          : {}),
      },
    },
    {
      fleet: MAC,
      ok: true,
      err: "",
      spacedocks: [{ name: "Orchard", path: MAC_DOCK }],
      agents: [],
      bearings: {
        decisions: [
          {
            spacedock: "Orchard",
            path: MAC_DOCK,
            holds: [
              hold("P8.D1", "open"),
              hold("P8.D2", "deferred", { until: "2026-12-31" }),
            ],
          },
        ],
        answered: [
          {
            spacedock: "Orchard",
            path: MAC_DOCK,
            holds: [hold("P8.D3", "answered", { option: "No" })],
          },
        ],
        work: [],
      },
    },
  ],
  snapshots: {
    local: {
      Lantern: snap({
        "P1.SS1.SH1.T1": "blocked",
        "P1.SS1.SH1.T2": "blocked",
        "P1.SS1.SH1.T3": "blocked",
        "P1.SS1.SH1.T4": "review",
        "P1.SS1.SH1.T5": "doing",
      }),
    },
    [MAC]: {
      Orchard: snap({
        "P1.SS1.SH1.T1": "blocked",
        "P1.SS1.SH1.T2": "blocked",
        "P1.SS1.SH1.T4": "review",
        "P1.SS1.SH1.T5": "doing",
      }),
    },
  },
  terminals: [],
});

// ------------------------------------------------------------ reading a recorded render
const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? [...(a[0] as unknown[])] : [],
  );
const walk = (e: unknown, out: unknown[] = []): unknown[] => {
  if (!e || typeof e === "string" || out.includes(e)) return out;
  out.push(e);
  for (const c of kids(e)) walk(c, out);
  return out;
};
const idOf = (e: unknown) =>
  String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
const textOf = (e: unknown) =>
  kids(e)
    .filter((c) => typeof c === "string")
    .join("");

const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#00aaff",
  accent_foreground: "#000",
  border: "#333",
  selected: "#222",
  hover: "#111",
  raised: "#1a1a1a",
  chrome: "#0a0a0a",
};
const cx = {
  spawn: () => {},
  notify: () => {},
  timer: { after: () => {} },
  stop_propagation: () => {},
};

// The activity bar's Decisions cell: the number on its badge and the one its tooltip names.
function sidebarBadge(): { badge: number; tip: number } {
  const view = Object.create(sb.Sidebar.prototype);
  const bar = sb.Sidebar.prototype.activityBar.call(view, theme, {
    kind: "decisions",
  });
  const cell = walk(bar).find((e) => idOf(e) === "mp-act-decisions");
  const tip = String(ops(cell).find(([n]) => n === "tooltip")?.[1][0] ?? "");
  const badge = walk(cell)
    .map(textOf)
    .find((s) => /^\d+$/.test(s));
  return {
    badge: Number(badge ?? 0),
    tip: Number(/: (\d+) waiting on you/.exec(tip)?.[1] ?? 0),
  };
}

// The Decisions page: its rows waiting, the "All spacedocks" chip and the header. A row waits when it has a
// Decide button and is not marked "Deferred until ..." (a deferred hold is listed, decidable early, not counted).
function page(): { rows: number; chip: number; header: number } {
  sharedStore.set("mp.view", { kind: "decisions", at: 1 });
  const el = mod.decisionsView({ projects: [] }, theme, cx, () => {});
  const all = walk(el);
  const decide = (e: unknown) => /^mp-dec-(b|pd)-/.test(idOf(e));
  const rowEls = all.filter(
    (e) =>
      /^mp-dec-p-/.test(idOf(e)) || kids(e).some((k) => kids(k).some(decide)),
  );
  expect(rowEls.length).toBe(all.filter(decide).length);
  const rows = rowEls.filter(
    (r) => !walk(r).some((x) => textOf(x).startsWith("Deferred until")),
  ).length;
  const chipEl = all.find((e) => idOf(e) === "mp-dec-c-all");
  const chip = walk(chipEl)
    .map(textOf)
    .find((s) => /^\d+$/.test(s));
  const header = String(mod.decisionsHeader?.() ?? "");
  return {
    rows,
    chip: Number(chip ?? 0),
    header: Number(/^(\d+) waiting on you$/.exec(header)?.[1] ?? 0),
  };
}

// Every number the owner can see for "decisions waiting", read from one fixture.
function numbers() {
  const s = sidebarBadge();
  const pg = page();
  const dash = Number(mod.decisionsWaiting?.().n ?? Number.NaN);
  const mail = Number(
    /(\d+) decisions? waiting/.exec(
      String(mod.mailboxHeader?.(3) ?? ""),
    )?.[1] ?? Number.NaN,
  );
  return {
    sidebarBadge: s.badge,
    sidebarTooltip: s.tip,
    pageHeader: pg.header,
    pageRows: pg.rows,
    pageAllChip: pg.chip,
    dashboardTile: dash,
    mailboxHeader: mail,
  };
}
const allEqual = (n: Record<string, number>) =>
  expect(new Set(Object.values(n)).size, JSON.stringify(n)).toBe(1);

beforeAll(() => setRecordElements(true));
afterAll(() => setRecordElements(false));
beforeEach(() => {
  UNSYNCED.on = false;
  resetSharedStore();
  G.at = 0;
  G.busy = 0;
  G.raw = [];
  G.projects = [];
  G.sug = {};
  G.filter = null;
  G.lastSlug = undefined;
  G.sugAt = Date.now();
  G.done?.clear?.();
  setExecHandler(
    async (_c, args = []) => {
      if (args.includes("screen") && args.includes("fleet"))
        return { code: 0, stdout: JSON.stringify(fleetJson()), stderr: "" };
      if (args[0] === "fleet" && args[1] === "ls")
        return {
          code: 0,
          stdout: JSON.stringify(fleetJson().fleets),
          stderr: "",
        };
      if (args.includes("suggest"))
        return { code: 0, stdout: "null", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    { raw: true },
  );
});

async function load(choice: string) {
  await sel.loadFleetChoices(true);
  sel.setSelectedFleet(choice);
  await mod.loadDecisions(true);
  G.sugAt = Date.now();
}

describe("bug B46: one count of decisions waiting, everywhere", () => {
  test("every fleet shown: badge, tooltip, header, rows, chip, Dashboard and Mailbox agree", async () => {
    await load(sel.ALL);
    const n = numbers();
    allEqual(n);
    // PC: 1 open hold + 3 blocked; Mac: 1 + 2. Deferred and answered holds and tasks in review never count.
    expect(n.pageRows).toBe(7);
  });

  test("one fleet filtered (the Mac): every number is the Mac's, none counts the PC", async () => {
    await load(MAC);
    const n = numbers();
    allEqual(n);
    expect(n.pageRows).toBe(3);
    // What the filter hides is said on the page, not added to the badge.
    expect(mod.hiddenByFleet(G.projects, MAC)?.n).toBe(4);
  });

  test("three waiting: the Mailbox's header and its Needs you tab both say 3 (P30.SS2.SH4.T6)", async () => {
    await load(MAC);
    sharedStore.set("mp.mailboxN", 0);
    expect(mod.mailboxHeader(0)).toBe("3 need you · 3 decisions waiting");
    const el = mailbox.mailboxView({ navMark: (e: unknown) => e }, theme, cx);
    const tab = walk(el).find((e) => idOf(e) === "mp-mb-f-needs");
    expect(walk(tab).map(textOf).filter(Boolean)).toEqual(["Needs you", "3"]);
  });

  test("one fleet filtered (this PC)", async () => {
    await load("local");
    const n = numbers();
    allEqual(n);
    expect(n.pageRows).toBe(4);
  });

  test("an answer not on origin: the badge still counts the decisions the page lists (T110)", async () => {
    // The owner's fleet, 16 Dec 2026: GambitFighters' answer could not be committed (index.lock), so the
    // badge showed "!" while the tooltip, header and page said 2, and the screen check read the badge as 0.
    UNSYNCED.on = true;
    await load(sel.ALL);
    expect(mod.unsyncedRows()).toHaveLength(1);
    const n = numbers();
    allEqual(n);
    expect(n.pageRows).toBe(7);
    // Still loud: the badge is red and the tooltip names the unsent answer.
    const view = Object.create(sb.Sidebar.prototype);
    const bar = sb.Sidebar.prototype.activityBar.call(view, theme, {
      kind: "decisions",
    });
    const cell = walk(bar).find((e) => idOf(e) === "mp-act-decisions");
    expect(
      String(ops(cell).find(([o]) => o === "tooltip")?.[1][0] ?? ""),
    ).toContain("Warning: 1 answer not on origin");
    const badgeEl = walk(cell).find((e) => textOf(e) === "7");
    expect(ops(badgeEl).find(([o]) => o === "bg")?.[1][0]).toBe(lib.BAD);
    // Nothing waiting but an unsent answer: "!" alone says it.
    expect(sb.decBadgeText({ n: 0, unsynced: 1 })).toBe("!");
    expect(sb.decBadgeText({ n: 2, unsynced: 1 })).toBe("2");
    expect(sb.decBadgeText({ n: 0 })).toBe("");
  });

  test("a spacedock chip picked earlier does not outlive a new opening of the page", async () => {
    await load(sel.ALL);
    page();
    G.filter = [...mod.decisionsWaiting().groups][0].key;
    // Opened again from the activity bar: a new mp.view.
    sharedStore.set("mp.view", { kind: "decisions", at: 2 });
    mod.decisionsView({ projects: [] }, theme, cx, () => {});
    expect(G.filter).toBeNull();
  });

  test("one publisher: only the refresh writes the badge's number; no second key", () => {
    const d = readFileSync(joinPath(p, modDir, "decisions.js"), "utf8");
    expect(d.match(/setShared\("mp\.decisions"/g)).toHaveLength(1);
    expect(d).not.toContain("mp.decisionsN");
    for (const f of ["toolbar.js", "sidebar.js"])
      expect(readFileSync(joinPath(p, modDir, f), "utf8"), f).not.toContain(
        "mp.decisionsN",
      );
    expect(readFileSync(joinPath(p, modDir, "dashboard.js"), "utf8")).toContain(
      "waitingCount()", // the published number itself (decisions.js), so the draw builds no groups for it
    );
  });
});
