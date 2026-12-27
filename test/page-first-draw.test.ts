// Task P30.SS1.SH1.T13, the supervisor's messages 28 to 30: a page opened from its cache is filled at once, another machine's
// chat comes from the local copy, and an answer shows decided before fleetctl has written it down.
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const reads: Any = await import(mod("pagereads.js"));
const live: Any = await import(mod("livepages.js"));
const { LiveValues }: Any = await import(mod("livestore.js"));
const lib: Any = await import(mod("lib.js"));
const plan: Any = await import(mod("planview.js"));
const chat: Any = await import(mod("chat.js"));
const decided: Any = await import(mod("decisions.js"));
const spend: Any = await import(mod("spendview.js"));
const decisions: Any = await import(mod("decisions.js"));

// A live-store test file before this one in the process leaves its store joined, with its machines and values: here none is
// joined, as when the file runs alone (task P30.SS1.SH1.T97). The mod holds this object, so it is emptied in place.
beforeAll(() => {
  const store = (globalThis as Any).__fvLive;
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, {
    values: new LiveValues(),
    state: { phase: null, error: null },
    pending: false,
  });
});

const line = (id: string, ts: string, over: object = {}) => ({
  id,
  ts,
  kind: "message.say",
  from: "P1.SS1.SH1.T1",
  to: "admiral",
  text: `line ${id}`,
  ...over,
});

describe("the chat of a project on another machine", () => {
  test("every page asks for the project in view's newest lines, on every machine", () => {
    expect(reads.chatReads({ project: "Alpha" })).toEqual([
      { bucket: "log", filter: "*.Alpha.>", last: reads.CHAT_LINES },
    ]);
    expect(reads.chatReads({ project: null })).toEqual([]);
  });

  test("the lines are the records the chat reads: that machine's copy only, oldest first, and no other kinds", () => {
    const v = new LiveValues();
    v.set("log", "pc.Alpha.b", line("b", "2026-12-23T02:00:00Z"));
    v.set("log", "pc.Alpha.a", line("a", "2026-12-23T01:00:00Z"));
    v.set("log", "mac.Alpha.c", line("c", "2026-12-23T03:00:00Z"));
    v.set(
      "log",
      "pc.Alpha.d",
      line("d", "2026-12-23T04:00:00Z", { kind: "supervisor.nudge" }),
    );
    v.set(
      "log",
      "pc.Alpha.e",
      line("e", "2026-12-23T05:00:00Z", {
        kind: "ship.report",
        task: "P1.SS1.SH1.T1",
      }),
    );
    const got = lib.mapLedgerEvents(
      live.liveLogRecords(v, { here: "mac" }, { name: "Alpha", fleet: "pc" }),
    );
    expect(got.map((e: Any) => e.id)).toEqual(["a", "b", "e"]);
    expect(got[0]).toMatchObject({ type: "message", to: "ty", text: "line a" });
    expect(got[2]).toMatchObject({ type: "task", text: "line e" });
  });
});

describe("agents of another machine", () => {
  test("a bare terminal address is that machine's, never one of this machine's own", () => {
    const row = (terminal: string, fleet: string) =>
      live.liveAgentRow({ name: "cmd-a", terminal }, fleet).address;
    expect(row("t1", "mac")).toBe("mac/t1");
    expect(row("t1", "local")).toBe("t1");
    expect(row("rog/t33", "mac")).toBe("rog/t33");
  });

  test("a terminal that took an ended agent's address is not that agent", () => {
    const a = { name: "cmd-a", task: "P1.SS1.SH1.T1", address: "t1" };
    const other = lib.othersTerminal;
    expect(other({ address: "t1", name: "t1" }, a)).toBe(true);
    expect(
      other({ name: "cmd-a", labels: { "fleet.task": "P1.SS1.SH1.T2" } }, a),
    ).toBe(true);
    expect(
      other({ name: "x", labels: { "fleet.task": "P1.SS1.SH1.T1" } }, a),
    ).toBe(false);
    expect(other({ name: "cmd-a" }, a)).toBe(false);
    expect(other({ address: "t1" }, a)).toBe(true);
    expect(other({ name: "x" }, { name: "first-mate" })).toBe(false);
    const ix = {
      terminalAt: () => ({ address: "t1", state: "live" }),
      agentAt: () => ({ address: "t1", status: "working" }),
      agentInNamedTab: () => undefined,
      spaceNamed: () => undefined,
    };
    const p = { name: "Alpha", slug: "local:Alpha", agents: [a] };
    expect(lib.liveAgent(p, "cmd-a", ix)).toBeNull();
  });

  test("a task's berth is found in another machine's copy of the project", () => {
    const berth = { task: "P1.SS1.SH1.T1", branch: "fleet/x", path: "/b" };
    const mac = { name: "Alpha", fleet: "local", berths: [] };
    const pc = { name: "Alpha", fleet: "pc", berths: [berth] };
    const beta = { name: "Beta", fleet: "pc", berths: [berth] };
    expect(lib.berthHome(mac, "P1.SS1.SH1.T1", [mac, beta, pc])).toEqual({
      p: pc,
      berth,
    });
    expect(lib.berthHome(mac, "P1.SS1.SH1.T2", [mac, beta, pc])).toBeNull();
  });

  test("the Director's limits come with the machine whose charter has them", () => {
    const doc = { caps: { "claude-code": 20 } };
    expect(
      lib.liveDirector([
        { fleet: "local", director: null },
        { fleet: "pc", director: doc },
      ]),
    ).toEqual({ doc, fleet: "pc" });
    expect(lib.liveDirector([{ fleet: "local" }])).toBeNull();
  });

  test("Topology lists the running ones: the First Mate by its name, a Commander by its template's rank, no ended one", () => {
    const v = new LiveValues();
    v.set("fleet", "pc._.machine", { version: "1" });
    v.set("spacedocks", "pc.Alpha.listing", { name: "Alpha" });
    const agent = (id: string, over: object) =>
      v.set("agents", `pc.Alpha.${id}`, { task: id, terminal: id, ...over });
    agent("first-mate", { live: { status: "working" } });
    agent("first-mate_rog", {
      task: "first-mate@rog",
      terminal: "rog/t33",
      live: { status: "idle" },
    });
    agent("T1", { rank: "build", live: { status: "working" } });
    agent("T2", { rank: "build", state: "blocked" });
    const [f] = live.liveTopology(v, { here: "pc" });
    expect(f.first_mate).toMatchObject({ address: "first-mate" });
    expect(
      f.spacedocks[0].loose.map((a: Any) => [a.address, a.rank]).sort(),
    ).toEqual([
      ["T1", "commander"],
      ["rog/t33", "first-mate"],
    ]);
    expect(f.counts.commanders).toBe(1);
  });
});

describe("an answer just given on the Decisions page", () => {
  const input = { id: "none", kind: "decision" };
  test("is being saved, then recorded; only a failed send is an alarm", () => {
    expect(decided.waitingAnswers([{ input }])).toMatchObject({
      bad: false,
      title: "Saving 1 answer",
    });
    const copying = { input, delivered: "x", copyErr: "copy: mac is off" };
    const w = decided.waitingAnswers([copying]);
    expect(w).toMatchObject({
      bad: false,
      title: "1 answer recorded, backup copy still being sent",
    });
    expect(w.mark(copying)).toBe("Recorded; copy: mac is off");
    expect(decided.waitingAnswers([{ input, err: "no" }])).toMatchObject({
      bad: true,
      title: "1 answer: not yet delivered, retrying",
    });
  });
});

describe("the chat", () => {
  const list = Array.from({ length: 200 }, (_, i) => i);
  test("one draw builds a page of lines, the newest first shown, and every line can be reached", () => {
    const newest = chat.chatPage(list);
    expect(newest.lines.length).toBe(chat.PAGE);
    expect(newest.lines.at(-1)).toBe(199);
    expect([newest.earlier, newest.newer]).toEqual([200 - chat.PAGE, 0]);
    const seen = new Set<number>();
    for (let back = 0; back < 400; back += chat.PAGE)
      for (const x of chat.chatPage(list, back).lines) seen.add(x);
    expect(seen.size).toBe(200);
    expect(chat.chatPage([1, 2]).lines).toEqual([1, 2]);
  });
});

describe("spend that was not read yet", () => {
  const panel = { total: { requests: 0, cost_usd: 0 } };
  test("is being read, never $0; a real nothing is $0", () => {
    expect(spend.spendTile({ panel, usageMissing: true }).value).toBe("…");
    expect(spend.spendTile({ panel, usageMissing: false }).value).toBe("$0");
    expect(
      spend.spendTile({ panel, usageMissing: true, outside: { costUsd: 97 } })
        .value,
    ).toContain("97");
  });
});

describe("the Plan page", () => {
  const items = [
    { id: "P1", level: "epic", title: "Planet" },
    { id: "P1.SS1", level: "feature", parent: "P1", title: "Station" },
    { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1", title: "Ship" },
    ...Array.from({ length: 1400 }, (_, i) => ({
      id: `P1.SS1.SH1.T${i + 1}`,
      level: "task",
      parent: "P1.SS1.SH1",
      title: `Task ${i + 1}`,
      status: i < 1300 ? "done" : "backlog",
    })),
  ];

  test("the plan of the local copy is built after the draw, waits for no program, and a column draws its first cards", async () => {
    const calls: string[][] = [];
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      calls.push([...args]);
      return new Promise(() => {}); // no program ever answers
    });
    const host: Any = {};
    const cx: Any = {
      notify() {},
      timer: { after() {} },
      spawn: (f: Any) => f(cx),
    };
    const p = {
      slug: "local:Alpha",
      name: "Alpha",
      path: "/a",
      planItems: items,
    };
    const t = new Proxy({}, { get: () => "#000000" });
    plan.planTab(host, t, p, cx);
    expect(calls).toEqual([]);
    expect(host.planStates["local:Alpha"].model).toBeNull();
    const s = host.planStates["local:Alpha"];
    // The build pauses on a real timer every 10 ms of work, so a slow computer takes several turns.
    const end = Date.now() + 4000;
    while (s.model === null && Date.now() < end) await Bun.sleep(5);
    expect(s.model.levelCount.task).toBe(1400);
    plan.planTab(host, t, p, cx);
    expect(s.cols.find((c: Any) => c.status === "done").tasks).toHaveLength(
      1300,
    );
    expect(plan.CARDS).toBeLessThanOrEqual(25);
  });
});

describe("an answer", () => {
  const G = (globalThis as Any).__fvDec3;
  beforeEach(() => {
    G.raw = [];
    G.done = new Map();
  });

  const given = {
    id: "P1.SS1.SH1.T1.D1",
    key: "P1.SS1.SH1.T1.D1",
    path: "/a",
    fleet: "local",
    options: ["Yes", "No"],
  };

  test("shows decided while fleetctl still writes it down", async () => {
    let end: (r: object) => void = () => {};
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      if (args.includes("answer"))
        return new Promise((r) => {
          end = r;
        });
      return { code: 0, stdout: "[]", stderr: "" };
    });
    const saved = decisions.saveDecision(given, "Yes", "");
    for (let i = 0; i < 50 && G.done.size === 0; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect([...G.done.values()][0]?.answer.text).toBe("Yes");
    end({ code: 0, stdout: "answered", stderr: "" });
    expect(await saved).toBeNull();
    expect(G.done.size).toBe(1);
  });

  test("is open again when fleetctl refused it", async () => {
    mock.setExecHandler(async (_c: string, args: string[] = []) =>
      args.includes("answer")
        ? { code: 1, stdout: "", stderr: "fleetctl answer: no such decision" }
        : { code: 0, stdout: "[]", stderr: "" },
    );
    expect(await decisions.saveDecision(given, "Yes", "")).toContain(
      "no such decision",
    );
    expect(G.done.size).toBe(0);
  });
});

describe("the bars of every page before anything was read", () => {
  const words = (node: Any, out: string[] = []): string[] => {
    if (typeof node === "string") out.push(node);
    else if (Array.isArray(node)) for (const c of node) words(c, out);
    else
      for (const [name, args] of node?.__ops ?? [])
        if (name === "child" || name === "children") words(args, out);
    return out;
  };
  const wait = (on: boolean) => lib.setLivePending(on);

  test("the money is not read until what every page shares is in, and says so", () => {
    wait(true);
    try {
      let started = 0;
      const cx: Any = {
        spawn: () => void started++,
        notify() {},
        timer: { after() {} },
      };
      spend.ensureSpend(cx, true);
      spend.ensureHistory(cx, true);
      expect(started).toBe(0);
      expect(spend.moneyLine({}, {})).toBe(
        "… TODAY · … THIS WEEK · … THIS MONTH",
      );
    } finally {
      wait(false);
    }
  });

  test("what waits for the shared values starts when they are in, not at the next round", async () => {
    wait(true);
    const cx: Any = {
      timer: { after: (ms: number, f: () => void) => void setTimeout(f, ms) },
    };
    expect(await lib.sharedReady(cx, 60)).toBe(false);
    setTimeout(() => wait(false), 60);
    // Told to wait ten minutes, longer than this test may run: that it answers at all shows it did not wait them out.
    expect(await lib.sharedReady(cx, 600_000)).toBe(true);
  });

  test("a gateway total of nothing waits for the session logs", () => {
    const panel = { total: { requests: 0, cost_usd: 0 } };
    expect(spend.usageUnread([], [{ fleet: "local" }], null)).toBe(true);
    expect(spend.usageUnread([], [{ fleet: "local" }], [null])).toBe(false);
    expect(spend.spendTile({ panel, usageMissing: true }).value).toBe("…");
  });

  test("the LCARS bar shows no 00 for a count not read, and a real 00 once it was", async () => {
    const lcars: Any = await import(mod("lcars.js"));
    // Another test file in this process may have left its terminals and projects: here none was read.
    mock.setTerminalsList([]);
    mock.setAgentsList([]);
    const last = (globalThis as Any).__fvLastAll;
    if (last) last.list = [];
    await Bun.sleep(1); // the lists are kept for one turn
    wait(true);
    mock.setRecordElements(true);
    try {
      const bar = new lcars.LcarsBottom();
      const text = words(bar.render()).join("|");
      expect(text).toContain("– WORKING");
      expect(text).toContain("– NEED YOU");
      expect(text).toContain("– FINISHED");
      bar.fleet = { working: 0, waiting: 0, blocked: 0, review: 0 };
      wait(false);
      expect(words(bar.render()).join("|")).toContain("00 WORKING");
    } finally {
      mock.setRecordElements(false);
      wait(false);
    }
  });

  test("the status bar says the waiting ships and the machines are being read", async () => {
    const status: Any = await import(mod("status.js"));
    const bar = new status.Status();
    Object.assign(bar, {
      s: null,
      machines: [{ name: "pc", local: true }],
      projects: [],
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    const text = (id: string) =>
      bar.items({ dim: "", accent: "" }).find((i: Any) => i.id === id)?.text;
    wait(true);
    try {
      // One state (task P30.SS2.SH4.T5, message 1): "agents: reading…" alone says it, with no second cell beside it.
      expect(text("wait")).toBe(undefined);
      expect(text("fleet")).toBe("agents: reading…");
      expect(text("vms")).toBe("machines: reading…");
    } finally {
      wait(false);
    }
    bar.machinesRead = true;
    expect(text("wait")).toBe("0 waiting for orders");
    expect(text("vms")).toBe("1/1 online");
  });
});
