// P30.SS2.SH3.T5: the agent strip's names and a Templates row are whole, and Activity says what it could not read in plain words.
import { afterEach, describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });

type Node = { ops: [string, unknown[]][] };
/** Every text drawn, with the element that holds it. */
function texts(el: Any, out: [string, Node][] = []) {
  if (!el?.__ops) return out;
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push([c, { ops: el.__ops }]);
      else texts(c, out);
    }
  }
  return out;
}
const draw = (make: () => Any) => {
  mock.setRecordElements(true);
  try {
    return texts(make());
  } finally {
    mock.setRecordElements(false);
  }
};
const opsOf = (drawn: [string, Node][], want: (s: string) => boolean) => {
  const found = drawn.find(([s]) => want(s));
  expect(found).toBeDefined();
  return found?.[1].ops.map(([name]) => name) ?? [];
};

describe("the agent strip", () => {
  it("draws the lines of an agent's name whole, on one line each", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const chat = await import("../mods/fleet-view/chat.js");
    const drawn = draw(() => chat.labelLines(t, false, ["P1.2.1", "T1"], "x"));
    for (const line of ["P1.2.1", "T1"]) {
      const ops = opsOf(drawn, (s) => s === line);
      expect(ops).not.toContain("truncate");
      expect(ops).not.toContain("max_w");
      expect(ops).toContain("whitespace_nowrap");
    }
  });
});

describe("Agents, Templates", () => {
  const S = () => (globalThis as Any).__fvTemplates;
  let was: Any;
  afterEach(() => Object.assign(S(), was));

  it("a row's rank, program, model and effort wrap and are whole", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/templatesview.js");
    // Another test file may leave the builder open, and the page then draws that.
    // @ts-expect-error plain JS module of the FleetView mod
    (await import("../mods/fleet-view/builderview.js")).closeBuilder();
    was = { ...S() };
    const slug = view.templatesProject() ?? "sample";
    Object.assign(S(), {
      first: slug,
      slug,
      listAt: Date.now(),
      listErr: "",
      draft: null,
      sel: null,
      rows: [
        {
          slug: "planner",
          rank: "commander",
          class: "claude-code",
          model: "opus",
          effort: "high",
          source: "built-in",
          ok: true,
        },
      ],
    });
    const drawn = draw(() => view.templatesView({}, t, { spawn() {} }));
    const ops = opsOf(
      drawn,
      (s) => s === "commander · claude-code · opus · high",
    );
    expect(ops).toContain("whitespace_normal");
    expect(ops).not.toContain("truncate");
  });
});

describe("an agent's tokens, when the session logs could not be read", () => {
  let was: Any;
  afterEach(() => {
    (globalThis as Any).__fvActivity.err = was;
  });

  it("says why in plain words", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const ws = await import("../mods/fleet-view/workspace.js");
    const state = (globalThis as Any).__fvActivity;
    was = state.err;
    const err = "`/x/activity-resp.txt` is outside every granted read root";
    state.err = err;
    expect(ws.logsWhy()).toBe(
      "FleetView is not allowed to open the folder it is kept in",
    );
  });
});

/** The bar's cells as the live window had them (the pictures of 29 Dec). */
const bar = () =>
  [
    ["proj", "l", "sample-shop", "git-branch"],
    ["work", "l", "2 working in sample-shop"],
    ["fleet", "l", "5 agents · 3 working", "users"],
    ["live", "l", "Live · 79 values · as of 17:52"],
    ["wait", "r", "1 waiting for orders"],
    ["cpu", "r", "CPU 23%"],
    ["ram", "r", "RAM 40%"],
    ["disk", "r", "Disk 50%"],
    ["vms", "r", "2/2 online", "server"],
    ["lim-claude", "r", "Claude 5 h 62% left"],
    ["lim-codex", "r", "Codex week 80% left"],
    ["keys", "r", "F6", "list"],
  ].map(([id, side, text, icon]) => ({
    id,
    side,
    text,
    icon,
    ...(["cpu", "ram", "disk"].includes(id as string)
      ? { bars: [[1, 2], "#000"] }
      : {}),
  }));

describe("the status bar in a narrow window", () => {
  const load = () =>
    // @ts-expect-error plain JS module of the FleetView mod
    import("../mods/fleet-view/status.js") as Promise<Any>;
  const ids = (xs: Any[]) => xs.map((x) => x.id);

  it("changes nothing while there is room", async () => {
    const s = await load();
    expect(s.fitBar(bar(), 1900, 0)).toEqual(bar());
    expect(s.fitBar(bar(), 0, 0)).toEqual(bar()); // not measured yet
  });

  it("keeps every cell that stays inside the window, and the ones that matter", async () => {
    const s = await load();
    for (const width of [1100, 900, 700]) {
      const out = s.fitBar(bar(), width, 0);
      expect(s.barNeeds(out)).toBeLessThanOrEqual(width);
      for (const id of ["proj", "fleet", "live", "wait", "vms"])
        expect(ids(out)).toContain(id);
    }
  });

  it("gives up graphs before words, and words before cells", async () => {
    const s = await load();
    const full = s.barNeeds(bar());
    const out = s.fitBar(bar(), full - 20, 0);
    expect(ids(out)).toEqual(ids(bar()));
    expect(out.some((x: Any) => x.bars)).toBe(false);
    expect(out.find((x: Any) => x.id === "wait").text).toBe(
      "1 waiting for orders",
    );
  });

  it("keeps the limits as long as anything of F6, disk, RAM, CPU or the project's count stands", async () => {
    const s = await load();
    const rest = ["keys", "disk", "ram", "cpu", "work"];
    for (let width = s.barNeeds(bar()); width > 300; width -= 10) {
      const out = ids(s.fitBar(bar(), width, 0));
      if (!out.includes("lim-claude"))
        expect(out.filter((id: string) => rest.includes(id))).toEqual([]);
    }
    expect(ids(s.fitBar(bar(), 900, 0))).toContain("lim-claude");
  });

  it("keeps the word online at every width, and waiting for orders until only the limits could go", async () => {
    const s = await load();
    for (let width = s.barNeeds(bar()); width > 300; width -= 10) {
      const out = s.fitBar(bar(), width, 0);
      const text = (id: string) => out.find((x: Any) => x.id === id)?.text;
      expect(text("vms")).toBe("2/2 online");
      if (out.some((x: Any) => ["keys", "disk", "ram", "cpu"].includes(x.id)))
        expect(text("wait")).toBe("1 waiting for orders");
    }
  });

  it("is drawn with the cells that fit the window", async () => {
    const s = await load();
    const herdr = (await import("herdr" as string)) as Any;
    const was = herdr.shared("mp.winW");
    herdr.setShared("mp.winW", 700);
    const self = Object.assign(Object.create(s.Status.prototype), {
      items: () => bar().map((x) => ({ ...x, tip: "", go() {} })),
      watchLink() {},
      freshen() {},
    });
    mock.setRecordElements(true);
    try {
      const el = self.render({ timer: { after() {} }, notify() {} });
      expect(byId(el, "mp-sb-vms")).not.toBeNull();
      expect(byId(el, "mp-sb-keys")).toBeNull();
    } finally {
      mock.setRecordElements(false);
      herdr.setShared("mp.winW", was);
    }
  });

  it("leaves Herdr's Updated note its room inside the window", async () => {
    const s = await load();
    // @ts-expect-error plain JS module of the FleetView mod
    const note = await import("../mods/fleet-view/updatenote.js");
    const room = note.NOTE_ROOM;
    const out = s.fitBar(bar(), 1200, room);
    expect(s.barNeeds(out)).toBeLessThanOrEqual(1200 - room);
  });
});

/** The element of a drawing that was given this id. */
function byId(el: Any, id: string): Any {
  if (!el?.__ops) return null;
  for (const [name, args] of el.__ops) {
    if (name === "id" && args[0] === id) return el;
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      const found = byId(c, id);
      if (found) return found;
    }
  }
  return null;
}
const has = (el: Any, op: string) =>
  el.__ops.some(([name]: [string]) => name === op);

describe("the Board in a window made narrow by the LCARS frame", () => {
  const slug = "t5-board";
  afterEach(() => {
    delete (globalThis as Any).__fvBoard.by[slug];
  });

  it("wraps a ship's chips and the four figures rather than cutting the last", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/boardview.js");
    (globalThis as Any).__fvBoard.by[slug] = {
      at: Date.now(),
      busy: false,
      err: "",
      board: {
        counts: {
          planets: 1,
          readyPlanets: 0,
          stations: 1,
          readyStations: 0,
          targets: 1,
          doneTargets: 0,
          lockedTargets: 0,
          ships: 1,
          readyShips: 0,
        },
        planets: [
          {
            id: "P1",
            title: "Planet",
            ready: false,
            stations: [
              {
                id: "P1.SS1",
                title: "Station",
                ready: false,
                ships: [
                  {
                    id: "P1.SS1.SH1",
                    title: "Ship",
                    ready: false,
                    gate: { review: "pass", proof: "not-run" },
                    velocity: { perDay: 1, done: 1, total: 3 },
                    targets: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    let el: Any;
    draw(() => {
      el = view.boardTab({ rcx: { notify() {} } }, t, { slug, fleet: "local" });
      return el;
    });
    for (const id of ["mp-board-sums", "mp-board-shrow-P1.SS1.SH1"])
      expect(has(byId(el, id), "flex_wrap")).toBe(true);
    const last = byId(el, "mp-board-n-sh");
    expect(has(last, "min_w")).toBe(true);
    // The four go onto two rows as two and two, never three and one.
    const pairs = byId(el, "mp-board-sums")
      .__ops.filter(([n]: [string]) => n === "child" || n === "children")
      .flatMap(([, args]: [string, Any[]]) => args.flat());
    expect(pairs.length).toBe(2);
    for (const pair of pairs)
      expect(
        pair.__ops
          .filter(([n]: [string]) => n === "child" || n === "children")
          .flatMap(([, args]: [string, Any[]]) => args.flat()).length,
      ).toBe(2);
  });
});

describe("a station's name on the Map", () => {
  it("stands clear of the planet", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    const item = (id: string, level: string, parent: string | null) => ({
      id,
      level,
      parent,
      title: "The order page and everything it shows",
      status: level === "task" ? "blocked" : "doing",
    });
    const items = [
      item("P1", "epic", null),
      item("P1.SS1", "feature", "P1"),
      item("P1.SS1.SH1", "sprint", "P1.SS1"),
      item("P1.SS1.SH1.T1", "task", "P1.SS1.SH1"),
    ];
    let el: Any;
    draw(() => {
      el = art.planMap(t, items, "t5-label", null, 900);
      return el;
    });
    const all: Any[] = [];
    const walk = (e: Any) => {
      if (!e?.__ops) return;
      all.push(e);
      for (const [n, args] of e.__ops)
        if (n === "child" || n === "children")
          for (const c of (args as Any[]).flat()) walk(c);
    };
    walk(el);
    const of = (e: Any, op: string) =>
      e.__ops.find(([n]: [string]) => n === op)?.[1]?.[0];
    const planet = byId(el, "mp-pm-t5-label-p-P1");
    // The name's box: the innermost thing placed on the sky that holds the station's title.
    const label = all
      .filter(
        (e) =>
          of(e, "left") !== undefined &&
          texts(e).some(([s]) => s.startsWith("The order page")),
      )
      .at(-1);
    expect(label).toBeDefined();
    // Nor over its own top Task (task P36.SS12.SH1.T2): the box ends above that Task's ring (8 round the ship), a wrapped
    // name grows upward, and the label is wide enough for this name to stay on one line.
    const task = byId(el, "mp-pm-t5-label-t-P1.SS1.SH1.T1");
    expect(of(label, "top") + of(label, "h")).toBeLessThanOrEqual(
      of(task, "top") - 8,
    );
    expect(label.__ops.map(([n]: [string]) => n)).toContain("items_end");
    expect(of(label, "w")).toBeGreaterThanOrEqual(400);
    const beside =
      of(label, "left") >= of(planet, "left") + of(planet, "w") ||
      of(label, "left") + 230 <= of(planet, "left");
    // Or above it: a station directly over its planet has its name above the station (task P36.SS9.SH1.T2). This long
    // name, with a blocked count, may wrap onto four lines of 18.
    const above = of(label, "top") + 4 * 18 <= of(planet, "top");
    expect(beside || above).toBe(true);
  });
});

/** The boxes of the Blocked rings drawn on a Map's sky. */
function rings(el: Any) {
  const out: { x: number; y: number; w: number; h: number }[] = [];
  const walk = (e: Any) => {
    if (!e?.__ops) return;
    const of = (op: string) =>
      e.__ops.find(([n]: [string]) => n === op)?.[1]?.[0];
    if (has(e, "border_2") && of("border_color") === "#f062b0")
      out.push({ x: of("left"), y: of("top"), w: of("w"), h: of("h") });
    for (const [n, args] of e.__ops)
      if (n === "child" || n === "children")
        for (const c of (args as Any[]).flat()) walk(c);
  };
  walk(el);
  return out;
}

/** The middles of the "!" marks drawn on a Map's sky. */
function marks(el: Any) {
  const out: { x: number; y: number }[] = [];
  const walk = (e: Any) => {
    if (!e?.__ops) return;
    const of = (op: string) =>
      e.__ops.find(([n]: [string]) => n === op)?.[1]?.[0];
    if (of("child") === "!" && of("bg") === "#f062b0" && of("left") != null)
      out.push({ x: of("left") + of("w") / 2, y: of("top") + of("h") / 2 });
    for (const [n, args] of e.__ops)
      if (n === "child" || n === "children")
        for (const c of (args as Any[]).flat()) walk(c);
  };
  walk(el);
  return out;
}

/** How far a point is from the edge of a fully rounded box. */
function offEdge(
  p: { x: number; y: number },
  b: { x: number; y: number; w: number; h: number },
) {
  const r = Math.min(b.w, b.h) / 2;
  const dx = Math.max(Math.abs(p.x - b.x - b.w / 2) - (b.w / 2 - r), 0);
  const dy = Math.max(Math.abs(p.y - b.y - b.h / 2) - (b.h / 2 - r), 0);
  return Math.abs(Math.hypot(dx, dy) - r);
}

describe("the Map of a plan with many blocked Tasks", () => {
  for (const count of [1, 3, 8, 14])
    it(`draws the rings of ${count} blocked Tasks apart`, async () => {
      // @ts-expect-error plain JS module of the FleetView mod
      const art = await import("../mods/fleet-view/artifacts.js");
      const item = (id: string, level: string, parent: string | null) => ({
        id,
        level,
        parent,
        title: id,
        status: level === "task" ? "blocked" : "doing",
      });
      const items = [
        item("P1", "epic", null),
        item("P1.SS1", "feature", "P1"),
        item("P1.SS1.SH1", "sprint", "P1.SS1"),
        ...Array.from({ length: count }, (_, i) =>
          item(`P1.SS1.SH1.T${i + 1}`, "task", "P1.SS1.SH1"),
        ),
      ];
      let el: Any;
      draw(() => {
        el = art.planMap(t, items, `t5-${count}`, null, 900);
        return el;
      });
      const found = rings(byId(el, `mp-pm-t5-${count}-sky`));
      expect(found.length).toBe(count);
      for (const [i, a] of found.entries())
        for (const b of found.slice(i + 1)) {
          const apart =
            a.x + a.w <= b.x ||
            b.x + b.w <= a.x ||
            a.y + a.h <= b.y ||
            b.y + b.h <= a.y;
          expect(apart).toBe(true);
        }
      // Each Task's mark sits on the edge of its own ring, whatever size the ring is drawn.
      const signs = marks(byId(el, `mp-pm-t5-${count}-sky`));
      expect(signs.length).toBe(count);
      for (const [i, sign] of signs.entries())
        expect(offEdge(sign, found[i] as Any)).toBeLessThanOrEqual(1.5);
    });
});

describe("the Map, pressed again before it is drawn again", () => {
  it("opens the item pressed last, going by what is open now", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    const item = (id: string, level: string, parent: string | null) => ({
      id,
      level,
      parent,
      title: id,
      status: "todo",
    });
    const items = [
      item("P1", "epic", null),
      item("P1.SS1", "feature", "P1"),
      item("T1", "task", "P1.SS1"),
      item("T2", "task", "P1.SS1"),
    ];
    const picked = (globalThis as Any).__fvArt.pick;
    picked["t5-press"] = "T1";
    let el: Any;
    draw(() => {
      el = art.planMap(t, items, "t5-press", null, 900);
      return el;
    });
    const press = (id: string) =>
      byId(el, `mp-pm-t5-press-t-${id}`).__ops.find(
        ([n]: [string]) => n === "on_click",
      )[1][0](null, {
        notify() {},
      });
    press("T2");
    press("T1");
    expect(picked["t5-press"]).toBe("T1");
    press("T1");
    expect(picked["t5-press"]).toBeUndefined();
    delete picked["t5-press"];
  });
});

describe("Artifacts, a plan's heading", () => {
  it("keeps room for the title, so the tabs go onto the next line rather than cut it", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    let el: Any;
    draw(() => {
      el = art.planHeading(t, "sample-shop plan", "Project sample-shop");
      return el;
    });
    expect(el.__ops.find(([n]: [string]) => n === "min_w")?.[1]).toEqual([220]);
  });
});

describe("the Map, of a breakdown that is not read", () => {
  it("says blocked and attacked are not known, with no count of tasks", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    const extra = { held: [], readAt: "", src: "", unread: true };
    const said = draw(() =>
      art.planMap(t, [], "t5-unread", null, 900, extra),
    ).map(([s]) => s);
    expect(said).not.toContain("Nothing blocked");
    expect(said).not.toContain("Nothing under attack right now");
    expect(said).not.toContain("0 of 0 tasks done");
    expect(said).toContain("Blocked: not known");
    expect(said).toContain("Under attack: not known");
  });
});

describe("Artifacts, a report that could not be read", () => {
  it("is not said to have no breakdown", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    const A = (globalThis as Any).__fvArt;
    const was = { ...A };
    const report = {
      key: "t5-report",
      id: "r1",
      title: "A report",
      project: "",
      h: { machine: null },
      mtime: "2026-12-29",
      spacedock: true,
      body: { text: "", tree: [] },
      err: "no answer",
    };
    Object.assign(A, {
      at: Date.now(),
      list: [report],
      sel: report.key,
      wantPlan: false,
      err: null,
    });
    try {
      const said = draw(() =>
        art.artifactsView({ contentW: () => 1300 }, t, { spawn() {} }),
      )
        .map(([s]) => s)
        .join(" | ");
      expect(said).toContain("could not be read");
      expect(said).not.toContain("no breakdown");
    } finally {
      Object.assign(A, was);
    }
  });
});

describe("the chat of one agent, while what was sent to it is read", () => {
  it("says it is reading, not that nobody has written", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const chat = await import("../mods/fleet-view/chat.js");
    const box = Object.assign(Object.create(chat.Chat.prototype), {
      project: { slug: "t5-shop", name: "t5-shop", agents: [] },
      fmLeft: true,
      filter: "T1",
      convCopies: [],
      boxInbox: { T1: { busy: true, own: null, failed: false, lines: [] } },
    });
    const said = box.emptyText(box.note([]));
    expect(said).toBe("Reading what was sent to T1…");
  });
});

describe("a machine's Services, before the list is read", () => {
  it("counts none and does not say the machine hosts none", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/servicesview.js");
    const SV = (globalThis as Any).__fvServices;
    const was = { ...SV };
    const said = (state: Any) => {
      Object.assign(SV, { rows: [], err: "", loading: 0, ...state });
      return draw(() =>
        view.machineServices({}, t, { name: "t5-m" }, { spawn() {} }),
      )
        .map(([s]) => s)
        .join(" | ");
    };
    try {
      expect(said({ at: 0 })).not.toContain("| 0 |");
      // A list kept from before stands while the new one is read, or after it failed.
      for (const state of [{ at: 1 }, { at: Date.now(), err: "no answer" }]) {
        const page = said({ ...state, rows: [{ name: "x", host: "other" }] });
        expect(page).not.toContain("hosts no service");
        expect(page).not.toContain("| 0 |");
        expect(page).toContain("is not known");
      }
    } finally {
      Object.assign(SV, was);
    }
  });
});

describe("Topology, when the live store cannot be reached", () => {
  it("does not say there are no fleets", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/topologyview.js");
    const S = (globalThis as Any).__fvTopology;
    // `down` is named: the state has no such key until a read sets it, and a key not there is not restored.
    const was = { down: false, ...S };
    Object.assign(S, {
      at: Date.now(),
      loading: 0,
      fleets: [],
      error: null,
      down: true,
    });
    try {
      const said = draw(() => view.topologyView({}, t, { spawn() {} }))
        .map(([s]) => s)
        .join(" | ");
      expect(said).not.toContain("No fleets");
      expect(said).not.toContain("0 agents working");
      expect(said).toContain("is not known");
    } finally {
      Object.assign(S, was);
    }
  });
});

describe("the Agents card, before the agents are read", () => {
  it("does not count 0 agents", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/agentsview.js");
    const p = { slug: "t5-none", name: "t5-none", agents: [] };
    const ws = { projects: [p], machines: [], navMark: (el: Any) => el };
    // As in a window that does not know yet whether it has a live store.
    const live = (globalThis as Any).__fvLive;
    const pending = live.pending;
    live.pending = true;
    let said = "";
    try {
      said = draw(() => view.agentsSummary(ws, t, p))
        .map(([s]) => s)
        .join(" | ");
    } finally {
      live.pending = pending;
    }
    expect(said).not.toContain("Agents | 0");
    expect(said).toContain("Agents (–)");
  });
});

describe("Bugs, when a machine's list could not be read", () => {
  it("states no nought and no 'no match' of what it lacks", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/bugsview.js");
    const B = (globalThis as Any).__fvBugs;
    const was = { ...B };
    const bug = {
      key: "local:B1",
      id: "B1",
      project: "x",
      fleet: "local",
      title: "A bug",
      happens: "",
      severity: "low",
      state: "closed",
      task: "T1",
      task_status: "done",
    };
    Object.assign(B, {
      at: Date.now(),
      busy: false,
      reading: false,
      rows: [bug],
      missing: [],
      errors: ["pc: no answer"],
      unsent: [],
      waits: [],
      late: [],
      err: null,
      project: null,
      state: "open",
    });
    try {
      const said = draw(() => view.bugsView({}, t, { spawn() {} }, () => {}))
        .map(([s]) => s)
        .join(" | ");
      expect(said).toContain("Closed | 1"); // what was read is counted
      expect(said).not.toContain("Open | 0");
      expect(said).not.toContain("No bug matches");
      expect(view.bugsHeader().sub).not.toContain("0 open");
    } finally {
      Object.assign(B, was);
    }
  });
});

describe("the check, reading a whole row in two boxes", () => {
  const below = "commander · claude-code · opus · high";
  const words = [below, "commander · claude-code · sonnet · medium"];
  // As the reader boxed the saved picture of Templates, dark (templates-dark-10s.png).
  const line = (text: string, x: number, y: number, w: number) => ({
    text,
    x,
    y,
    w,
    h: 8,
    sure: 1,
  });
  const start = line("commander • claude-code", 305, 616, 153);
  const rest = line("* claude-code • sonnet • medium", 372, 617, 204);
  const cut = async (lines: ReturnType<typeof line>[]) => {
    const proof = await import("../src/window-check-proof.ts");
    return proof.textsInPicture({ width: 1900, height: 1000, lines }, words)
      .cut;
  };

  it("does not take its first box for the start of a text below the window", async () => {
    // The other row of that kind stands whole further down.
    const whole = line(
      "commander • claude-code • sonnet • medium",
      303,
      729,
      273,
    );
    expect(await cut([start, rest, whole])).toEqual([]);
  });

  it("still sees a text that is cut, alone or with another column beside it", async () => {
    expect(await cut([start])).toContain(below);
    expect(await cut([start, line("check fails", 466, 617, 76)])).toContain(
      below,
    );
  });
});

describe("the header, after its height was changed", () => {
  /** A header on a set clock, drawn again each time it asks to be, as render does: by asking for its height. */
  async function onAClock(takes: boolean) {
    // @ts-expect-error plain JS module of the FleetView mod
    const bar = await import("../mods/fleet-view/toolbar.js");
    const layoutOf = (px: number) =>
      mock.setLayoutTree({ root: { id: "mp-header", size: { px } } });
    layoutOf(40);
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    const header = Object.create(bar.Header.prototype);
    const timers: { at: number; run: (cx: Any) => void }[] = [];
    const draws: number[] = [];
    let px = 76;
    const start = now;
    const cx: Any = {
      timer: {
        after: (ms: number, run: (cx: Any) => void) =>
          timers.push({ at: now + ms, run }),
      },
      notify: () => {
        draws.push(now - start);
        header.fit(cx, px);
      },
    };
    /** Ask for `want`, then let every timer run. */
    const ask = (want: number) => {
      px = want;
      now += 5000;
      header.fit(cx, px);
      for (let i = 0; timers.length > 0 && i < 50; i++) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift() as (typeof timers)[number];
        now = Math.max(now, next.at);
        next.run(cx);
        if (takes) layoutOf(px);
      }
      return { draws: draws.splice(0).length, waiting: timers.length };
    };
    const end = () => {
      Date.now = real;
      mock.setLayoutTree({});
    };
    return { ask, end, layoutOf, draws, start, at: () => now };
  }

  it("is drawn once more about a second after each change", async () => {
    const c = await onAClock(true);
    try {
      expect(c.ask(76)).toEqual({ draws: 1, waiting: 0 });
      expect(c.ask(76)).toEqual({ draws: 0, waiting: 0 });
      expect(c.ask(40)).toEqual({ draws: 1, waiting: 0 });
      // The layout went back to its file's height (another look was chosen): that is a change too.
      expect(c.ask(76)).toEqual({ draws: 1, waiting: 0 });
      c.layoutOf(40);
      expect(c.ask(76)).toEqual({ draws: 1, waiting: 0 });
    } finally {
      c.end();
    }
  });

  it("is not drawn again and again where the height is never taken", async () => {
    const c = await onAClock(false);
    try {
      expect(c.ask(76)).toEqual({ draws: 1, waiting: 0 });
      expect(c.ask(76)).toEqual({ draws: 0, waiting: 0 });
    } finally {
      c.end();
    }
  });
});

describe("Activity, when it could not be read", () => {
  let was: Any;
  afterEach(() => {
    (globalThis as Any).__fvActivity.err = was;
  });

  const said = async (err: string) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const page = await import("../mods/fleet-view/projectactivity.js");
    const state = (globalThis as Any).__fvActivity;
    was = state.err;
    state.err = err;
    const p = { slug: "t5-none", name: "t5-none", agents: [] };
    const drawn = draw(() =>
      page.activitySection({ eventsOf: p.slug, events: [] }, t, p),
    );
    const line = drawn.find(([s]) => s.startsWith("Could not read"));
    expect(line).toBeDefined();
    const ops = line?.[1].ops.map(([name]) => name);
    expect(ops).toContain("whitespace_normal");
    expect(ops).not.toContain("truncate");
    expect(drawn.map(([s]) => s).join(" ")).not.toContain(err);
    return line?.[0];
  };

  it("says in plain words that a folder may not be opened", async () => {
    expect(
      await said("`/x/activity-resp.txt` is outside every granted read root"),
    ).toBe(
      "Could not read the agents' activity: FleetView is not allowed to open the folder it is kept in.",
    );
  });

  it("says it for the other failures too", async () => {
    expect(await said("parse: Unexpected token")).toBe(
      "Could not read the agents' activity: a session log holds something that cannot be read.",
    );
    expect(await said("save: EACCES")).toBe(
      "Could not read the agents' activity: what was read could not be saved.",
    );
    expect(await said("helper: exit 1")).toBe(
      "Could not read the agents' activity: fleetctl could not read this computer's session logs.",
    );
    expect(await said("boom")).toBe(
      "Could not read the agents' activity: reading this computer's session logs failed.",
    );
  });
});

// Message 0027: by the rule of mailbox.js, a nought or a "none" is said only of what was read.
describe("the Board, when a newer one could not be read", () => {
  it("keeps what was read, with no nought and no 'none yet', and says why", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/boardview.js");
    const slug = "t5-board-old";
    (globalThis as Any).__fvBoard.by[slug] = {
      at: Date.now(),
      busy: false,
      err: "no answer",
      board: {
        counts: {
          planets: 0,
          readyPlanets: 0,
          stations: 2,
          readyStations: 1,
          targets: 0,
          doneTargets: 0,
          lockedTargets: 0,
          ships: 0,
          readyShips: 0,
        },
        planets: [],
      },
    };
    const said = draw(() =>
      view.boardTab({ rcx: { notify() {} } }, t, { slug, fleet: "local" }),
    ).map(([s]) => s);
    expect(said).toContain("1/2"); // what was read stays
    expect(said).not.toContain("0/0");
    expect(said).not.toContain("0");
    const all = said.join(" | ");
    expect(all).not.toContain("0/0 ");
    expect(all).not.toContain("in the plan yet");
    expect(all).toContain("could not be read again: no answer");
  });
});

describe("the status bar, when the projects could not be read", () => {
  it("says the agents and the project are not known, never none or 0", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const s = await import("../mods/fleet-view/status.js");
    const status = Object.assign(Object.create(s.Status.prototype), {
      machines: [],
      local: { cpu: [], ram: [], disk: [] },
    });
    await status.readProjects(() => Promise.reject(new Error("no answer")));
    const said = status.items(t).map((x: Any) => x.text);
    expect(said).toContain("agents: not known");
    expect(said.join(" | ")).not.toContain("0 agents");
    expect(said.join(" | ")).not.toContain("0 waiting");
  });
});

describe("Templates, before a read worked", () => {
  const S = () => (globalThis as Any).__fvTemplates;
  let was: Any;
  afterEach(() => Object.assign(S(), was));
  const page = async (state: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/templatesview.js");
    // @ts-expect-error plain JS module of the FleetView mod
    (await import("../mods/fleet-view/builderview.js")).closeBuilder();
    was = { ...S() };
    const slug = view.templatesProject();
    Object.assign(S(), {
      slug,
      first: slug,
      listAt: Date.now(),
      draft: null,
      sel: null,
      rows: [],
      listErr: "",
      projErr: "",
      ...state,
    });
    return draw(() => view.templatesView({}, t, { spawn() {} }))
      .map(([s]) => s)
      .join(" | ");
  };

  it("gives no count of templates after a read that failed", async () => {
    const said = await page({
      slug: "t5-shop",
      first: "t5-shop",
      listErr: "no answer",
    });
    expect(said).not.toContain("0 templates");
    expect(said).toContain("not known");
  });

  it("does not say there is no project when the projects could not be read", async () => {
    const said = await page({ slug: null, first: null, projErr: "no answer" });
    expect(said).not.toContain("There is no project");
    expect(said).toContain("The projects could not be read");
  });
});
