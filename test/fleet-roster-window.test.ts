// Task P30.SS1.SH1.T37: FleetView lists every member of the fleet, on every machine, with a live store joined or not, up or
// down; one that is not connected says since when and is not counted online; one that has not joined the store says so; and
// a machine that is back is told once.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctorCommand } from "../src/doctor.ts";
import {
  emptyRoster,
  noteLiveStore,
  observeCore,
  writeRoster,
} from "../src/fleet-roster.ts";
import { notJoinedLine } from "../src/livestore-health.ts";
import {
  fleetHealth,
  memberNames,
  notJoined,
} from "../src/livestore-members.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  notifyCalls,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const roster: any = await import("../mods/fleet-view/fleetroster.js");
// @ts-expect-error plain JS module of the FleetView mod
const lib: any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const beacon: any = await import("../mods/fleet-view/beacon.js");
// @ts-expect-error plain JS module of the FleetView mod
const log: any = await import("../mods/fleet-view/shipslog.js");
// @ts-expect-error plain JS module of the FleetView mod
const topo: any = await import("../mods/fleet-view/topologyview.js");
// @ts-expect-error plain JS module of the FleetView mod
const sel: any = await import("../mods/fleet-view/fleetsel.js");
// @ts-expect-error plain JS module of the FleetView mod
const dash: any = await import("../mods/fleet-view/dashboard.js");
// @ts-expect-error plain JS module of the FleetView mod
const status: any = await import("../mods/fleet-view/status.js");
// @ts-expect-error plain JS module of the FleetView mod
const vm: any = await import("../mods/fleet-view/vmview.js");
// @ts-expect-error plain JS module of the FleetView mod
const work: any = await import("../mods/fleet-view/workspace.js");

const tmp = mkdtempSync(join(tmpdir(), "fc-roster-window-"));
const g = globalThis as any;
const reset = () => {
  Object.assign(g.__fvLive, {
    own: null,
    silent: null,
    downAt: null,
    askedAt: null,
    fleet: null,
    rosterKey: null,
    here: null,
    home: null,
    held: false,
    state: { phase: null, error: null },
  });
  g.__fvFm.sync = undefined;
  g.__fvFm.liveAt = 0;
  lib.liveValues().buckets.clear();
  for (const k of ["mp.returnsSeen", "mp.beacon"]) sharedStore.delete(k);
  notifyCalls.length = 0;
};
beforeEach(reset);
afterAll(() => {
  reset();
  rmSync(tmp, { recursive: true, force: true });
});

const NOW = Date.now();
const MIN = 60_000;
const BOXES = ["arch", "debian", "fedora", "kali", "rocky", "ubuntu", "x64"];
const TEN = ["mac", "pc", "rog", ...BOXES.map((b) => `fc-${b}`)];
const member = (name: string, more: object = {}) => ({
  id: name.toUpperCase(),
  name,
  removed: false,
  reach: name.startsWith("fc-")
    ? { MAC: { target: "ssh://fleet@127.0.0.1:2221", at_ms: 1 } }
    : { OTHER: { target: `me@${name}`, at_ms: 1 } },
  ...more,
});
/** The two files; `down`: the names not connected, last heard from 40 minutes ago. */
const files = (
  o: {
    members?: object[];
    down?: string[];
    returns?: object[];
    self?: string;
  } = {},
) => {
  const self = o.self ?? "pc";
  const peers = Object.fromEntries(
    ["mac", "pc", "rog"]
      .filter((n) => n !== self)
      .map((n) => {
        const up = !o.down?.includes(n);
        return [
          n.toUpperCase(),
          { name: n, connected: up, heard_ms: up ? NOW : NOW - 40 * MIN },
        ];
      }),
  );
  return roster.readFleet(
    JSON.stringify({
      members: o.members ?? TEN.map((n) => member(n)),
      returns: o.returns ?? [],
    }),
    JSON.stringify({
      at_ms: NOW,
      self: { id: self.toUpperCase(), name: self },
      members: peers,
    }),
  );
};
/** The store as the PC holds it: every machine put its value but the ROG. */
const joined = (phase = "live") => {
  lib.setLiveWho({ here: "pc", home: "mac" });
  const v = lib.liveValues();
  for (const n of TEN.filter((x) => x !== "rog"))
    v.set("fleet", `${n}._.machine`, {
      reachable: true,
      os: "linux",
      version: "1",
      watcher: { lastPassAt: new Date(NOW).toISOString() },
    });
  lib.setLiveState({ phase: "live", liveAt: NOW });
  if (phase !== "live") lib.setLiveState({ phase, error: "x", liveAt: NOW });
};
const named = (rows: any[]) => rows.map((m) => m.name).sort();
const online = (rows: any[]) => rows.filter((m) => lib.machineOnline(m, {}));

describe("ten machines, one that never wrote to the live store", () => {
  test("ten rows; it is connected and says it has not joined", async () => {
    joined();
    lib.setFleetRoster(files());
    const rows = await lib.loadMachines();
    expect(named(rows)).toEqual([...TEN].sort());
    expect(named(lib.liveMachinesNow())).toEqual([...TEN].sort());
    expect(online(rows)).toHaveLength(10);
    const rog = rows.find((m: any) => m.name === "rog");
    expect(rog).toMatchObject({ online: true, unjoined: true });
    expect(rog.desc).toContain("not joined to the live store");
    expect(lib.vmHealth(undefined, rog)[0]).toBe("Online");
    expect(rows.filter((m: any) => m.unjoined)).toHaveLength(1);
  });

  test("not connected: still ten, with since when, and one fewer online", async () => {
    joined();
    lib.setFleetRoster(files({ down: ["rog"] }));
    const rows = await lib.loadMachines();
    expect(rows).toHaveLength(10);
    expect(online(rows)).toHaveLength(9);
    const rog = rows.find((m: any) => m.name === "rog");
    expect(rog.state).toBe(lib.heardText(NOW - 40 * MIN));
    expect(rog.state).toMatch(/^not heard from since /);
    expect(lib.vmHealth({ ok: true, cpu: 1 }, rog)[0]).toBe("Not connected");
  });

  test("the store down: still ten rows, and the ones the core is connected to are online", async () => {
    joined("down");
    lib.setFleetRoster(files());
    const rows = await lib.loadMachines();
    expect(named(rows)).toEqual([...TEN].sort());
    expect(rows.find((m: any) => m.name === "mac").online).toBe(true);
  });

  test("a member with a value whose link is cut is silent after two minutes, not ten", () => {
    joined();
    lib.setFleetRoster(files({ down: ["mac"] }));
    const beat = (ago: number) => {
      lib.liveValues().set("fleet", "mac._.machine", {
        reachable: true,
        watcher: { lastPassAt: new Date(NOW - ago).toISOString() },
      });
      g.__fvLive.silent = null;
      g.__fvLive.memo?.clear();
      return lib.liveMachinesNow().find((m: any) => m.name === "mac").online;
    };
    expect(beat(MIN)).toBe(true); // it still puts its values: only the link of this machine is cut
    expect(beat(3 * MIN)).toBe(false);
  });

  // The Dashboard said 10/10 beside the status bar's 9/10: each draws from a list it read before the change.
  for (const [what, down, phase, want] of [
    ["the ROG stopped", ["rog"], "live", "9/10"],
    ["the store away", [], "down", "2/10"],
  ] as const)
    test(`${what}: the Dashboard's card, the status bar and the Machines rows say ${want}, with no new read`, async () => {
      joined();
      lib.setFleetRoster(files());
      const kept = await lib.loadMachines();
      const bar = new status.Status();
      Object.assign(bar, {
        s: null,
        machines: kept,
        machinesRead: true,
        projects: [],
        stats: {},
        history: {},
        local: { cpu: [], ram: [], disk: [] },
      });
      const said = () => [
        dash.machinesTile(kept, { accent: "" }).value,
        bar
          .items({ dim: "", accent: "" })
          .find((i: any) => i.id === "vms")
          .text.replace(" online", ""),
        `${online(lib.machinesNow(kept)).length}/${lib.machinesNow(kept).length}`,
      ];
      expect(said()).toEqual(["10/10", "10/10", "10/10"]);

      // This machine's core is connected to the ROG alone, as in the window proof.
      const f = files({ down: [...down] });
      if (phase === "down") f.presence.peers.get("mac").connected = false;
      lib.setFleetRoster(f);
      if (phase === "down") {
        lib.setLiveState({ phase, error: "x", liveAt: NOW - 60_000 });
        g.__fvLive.downAt = NOW - 60_000;
      }
      g.__fvLive.rosterKey = null;
      g.__fvLive.silent = null;
      // With the store away the bar says the others are not known, not out of so many (task P30.SS2.SH3.T5, message
      // 0043); it counts the same machines online as the card and the rows.
      const barSays = phase === "down" ? "2 · 8 not known" : want;
      expect(said()).toEqual([want, barSays, want]);
    });

  // Task P30.SS1.SH1.T63: an agent's page said Online of a machine that every count beside it had left out.
  test("an agent's page, open while a machine goes: its Machine access says Not connected", async () => {
    joined();
    lib.setFleetRoster(files());
    const ws = new work.Workspace();
    ws.machines = lib.liveMachineRows(); // as the page fills it
    ws.agentAccess = { rog: { on: true, sudo: false } };
    const said = () => {
      setRecordElements(true);
      try {
        return allText(
          ws.agentAccessList({}, { machines: ["rog"] }, () => {}),
        ).join("|");
      } finally {
        setRecordElements(false);
      }
    };
    expect(said()).toContain("Online");
    lib.setFleetRoster(files({ down: ["rog"] }));
    g.__fvLive.rosterKey = null;
    g.__fvLive.silent = null;
    expect(said()).toContain("Not connected");
  });

  // Its Task is the one its terminal names: no Task in the plan is assigned to the agent's own name.
  test("a working agent's page names its Task, as every list does, and a stopped one's says none", () => {
    const p = { slug: "a", tasks: [] };
    const a = { name: "cmd-p1.ss1.sh1.t1" };
    const said = (live: any) => {
      setRecordElements(true);
      try {
        const f = { live, cur: null, now: null, task: "#T1 Paint" };
        return allText(new work.Workspace().agentNow({}, p, a, f)).join("|");
      } finally {
        setRecordElements(false);
      }
    };
    expect(said({ status: "working" })).toContain("#T1 Paint");
    expect(said({ status: "working" })).not.toContain("No task in progress");
    expect(said(null)).toContain("Ended · no task in progress.");
  });

  test("a machine's own page, open while it goes: Not connected with its time, and no old figures", async () => {
    joined();
    lib.setFleetRoster(files());
    sharedStore.set("mp.vmstats", {
      rog: { ok: true, cpu: 37, ram: 41, disk: 43, os: "Windows", uptime: 60 },
      mac: { ok: true, cpu: 37, ram: 41, disk: 43, os: "macOS", uptime: 60 },
    });
    const ws = {
      machines: await lib.loadMachines(),
      projects: [],
      contentW: () => 1200,
      width: 1200,
      metaRow: (_t: any, k: string, v: string) => `${k}: ${v}`,
    };
    const page = (name: string, tab?: string) => {
      setRecordElements(true);
      try {
        const words: string[] = [];
        const seen = new Set();
        const walk = (e: any) => {
          if (typeof e === "string") words.push(e);
          if (!e || typeof e === "string" || seen.has(e)) return;
          seen.add(e);
          for (const [n, a] of e.__ops ?? [])
            if (n === "child") walk(a[0]);
            else if (n === "children") a[0].forEach(walk);
        };
        walk(vm.vmView(ws, {}, { kind: "vm", name, tab }, {}));
        return words.join("|");
      } finally {
        setRecordElements(false);
      }
    };
    expect(page("rog")).toContain(
      "Connection: Terminal core machine · connected · not joined to the live store",
    );
    expect(page("rog")).toContain("37%");

    lib.setFleetRoster(files({ down: ["rog"] }));
    g.__fvLive.rosterKey = null;
    g.__fvLive.silent = null;
    expect(page("rog")).toMatch(
      /Connection: Not connected · not heard from since .*\d\d:\d\d/,
    );
    for (const tab of [undefined, "metrics"])
      expect(page("rog", tab)).not.toMatch(/37%|41%|43%/);
    expect(page("rog", "access")).toContain("Not connected · not heard from");
    expect(page("rog", "access")).not.toContain("is connected through");
    expect(page("mac")).toContain(
      "Connection: Terminal core machine · connected",
    );
    expect(page("mac")).toContain("37%");
    sharedStore.delete("mp.vmstats");
  });

  test("the newest look at the core counts: one from before it went does not keep it connected", () => {
    joined();
    lib.setFleetRoster(files({ down: ["rog"] }));
    const rog = () => {
      g.__fvLive.rosterKey = null;
      return lib.liveMachinesNow().find((m: any) => m.name === "rog");
    };
    // This machine's own records, read until the store answered 20 seconds ago.
    g.__fvLive.own = {
      at: NOW - 20_000,
      machines: [{ name: "rog", connected: true }],
    };
    expect(rog().online).toBe(false);
    // The window's own read of the core, newer than the watcher's look.
    g.__fvFm.sync = {
      "": { machine: null, at: NOW + 1000, ok: true },
      rog: { machine: "rog", at: NOW + 1000, ok: true },
    };
    g.__fvFm.liveAt = NOW + 1000;
    expect(rog().online).toBe(true);
    expect(lib.fleetSize()).toBe(10);
  });

  test("Topology and the fleet selector name it too", () => {
    joined();
    lib.setFleetRoster(files());
    const up = lib.topologyWithFleet(lib.liveTopologyNow());
    expect(up).toHaveLength(10);
    const line = (fleets: any[]) =>
      topo.topologyRows(fleets).find((r: any) => r.key === "f:rog");
    expect(line(up)).toMatchObject({ ok: true });
    expect(line(up).note).toContain("not joined to the live store");
    const choice = () =>
      sel
        .fleetChoices(lib.liveFleetListingNow())
        .find((c: any) => c.value === "rog");
    expect(choice()).toMatchObject({
      reachable: false,
      reason: "not joined to the live store",
    });
    lib.setFleetRoster(files({ down: ["rog"] }));
    expect(line(lib.topologyWithFleet(lib.liveTopologyNow())).note).toMatch(
      /^Not connected · not heard from since /,
    );
    g.__fvLive.rosterKey = null;
    expect(choice().reason).toMatch(/^not heard from since /);
    // The selector follows from "not joined" to "not connected" and back, both not reachable.
    const kept = () =>
      sel
        .useLiveChoices(lib.liveFleetListingNow())
        .find((c: any) => c.value === "rog").reason;
    lib.setFleetRoster(files());
    g.__fvLive.rosterKey = null;
    expect(kept()).toBe("not joined to the live store");
    lib.setFleetRoster(files({ down: ["rog"] }));
    g.__fvLive.rosterKey = null;
    expect(kept()).toMatch(/^not heard from since /);
  });

  test("only sector rm takes one off, also when the store still has its value", async () => {
    joined();
    const members = TEN.map((n) => member(n, { removed: n === "fc-kali" }));
    lib.setFleetRoster(files({ members }));
    expect(named(await lib.loadMachines())).not.toContain("fc-kali");
    expect(lib.topologyWithFleet(lib.liveTopologyNow())).toHaveLength(9);
    // Set up anew under its old name: the old entry is off, the new one is on.
    const again = [...members, member("fc-kali", { id: "KALI2" })];
    lib.setFleetRoster(files({ members: again }));
    g.__fvLive.rosterKey = null;
    expect(await lib.loadMachines()).toHaveLength(10);
  });
});

describe("a machine that has not joined the store", () => {
  const own = [
    { name: "windows", label: "rog", here: true, local: true, state: "here" },
    { name: "mac", label: "mac", state: "connected" },
    { name: "pc", label: "pc", state: "unreachable" },
  ];
  const ctx = (o: object = {}) => ({
    here: ["windows"],
    core: null,
    now: NOW,
    heardText: lib.heardText,
    store: null,
    joined: false,
    ...o,
  });

  test("lists all ten, itself once, with its own reads' values", () => {
    const f = files({ self: "rog", down: ["pc"] });
    const rows = roster.completeRows(own, f, ctx());
    expect(rows).toHaveLength(10);
    expect(rows.filter((m: any) => m.here)).toHaveLength(1);
    expect(rows.find((m: any) => m.name === "pc")).toMatchObject({
      online: false,
      unheard: true,
    });
    // The boxes are behind the Mac: this machine cannot say they run.
    const box = rows.find((m: any) => m.name === "fc-kali");
    expect(box).toMatchObject({ online: false, hostedBox: true });
    expect(box.state).toBe("not heard from");
    expect(rows.some((m: any) => m.unjoined)).toBe(false); // no store in use anywhere
  });

  test("says so of itself and of a member that says so, where another one joined", () => {
    const said = (name: string | null) => ({ live_store: { name, at_ms: 5 } });
    const f = files({
      self: "rog",
      members: [
        member("rog", said(null)),
        member("mac", said("mac")),
        member("pc", said(null)),
        member("old"),
      ],
    });
    const rows = roster.completeRows(own, f, ctx({ store: new Set(["old"]) }));
    expect(
      rows.filter((m: any) => m.unjoined).map((m: any) => m.label),
    ).toEqual(["rog", "pc"]);
  });

  test("before any look at the core nothing is said to be away", () => {
    const f = roster.readFleet(
      JSON.stringify({ members: [member("mac")] }),
      null,
    );
    const [mac] = roster.completeRows([], f, ctx());
    expect(mac.online).toBeUndefined();
    expect(lib.vmHealth(undefined, mac)[0]).toBe("Checking");
    expect(roster.readFleet(null, null)).toBeNull();
    expect(roster.completeRows(own, null, ctx())).toBe(own);
  });

  test("the time of each look alone changes nothing that is drawn", () => {
    const text = JSON.stringify({ members: [member("mac")] });
    const at = (ms: number, connected: boolean) =>
      roster.readFleet(
        text,
        JSON.stringify({
          at_ms: ms,
          self: { name: "pc" },
          members: { MAC: { name: "mac", connected, heard_ms: ms } },
        }),
      ).stamp;
    expect(at(1, true)).toBe(at(2, true));
    expect(at(1, true)).not.toBe(at(1, false));
  });
});

describe("a machine that is back", () => {
  const ret = (name: string, since: number, at: number) => ({
    id: name.toUpperCase(),
    name,
    since_ms: NOW - since * MIN,
    heard_ms: NOW - since * MIN,
    at_ms: NOW - at * MIN,
    by: "mac",
  });
  const tell = (returns: object[], now = NOW) => {
    lib.setFleetRoster(files({ returns }));
    return beacon.tellReturns(now);
  };

  test("is told once, with how long it was away, and not again after a restart", () => {
    expect(tell([])).toBeNull();
    expect(tell([ret("rog", 185, 0)])).toEqual({
      title: "rog is online again",
      body: "It was away for 3 h 5 min.",
    });
    expect(tell([ret("rog", 185, 0)])).toBeNull();
    // Another machine saw the same return a moment earlier, and the merge kept that one.
    expect(tell([ret("rog", 185.2, 0.3)])).toBeNull();
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]?.level).not.toBe("warning");
    // The window starts again: what it told is in its shared values.
    expect(sharedStore.get("mp.returnsSeen")).toEqual({ ROG: NOW });
    // A second return is told.
    const again = {
      ...ret("rog", 0, 0),
      since_ms: NOW + 5 * MIN,
      heard_ms: null,
      at_ms: NOW + 9 * MIN,
    };
    expect(tell([ret("rog", 185, 0), again], NOW + 9 * MIN)?.body).toBe(
      "It was away for 4 min.",
    );
  });

  test("a new window tells nothing of before, nor one opened long after the return", () => {
    expect(tell([ret("rog", 185, 0)])).toBeNull();
    sharedStore.set("mp.returnsSeen", {});
    expect(tell([ret("rog", 185, 30)])).toBeNull();
    expect(notifyCalls).toHaveLength(0);
  });

  test("several at once are one notice", () => {
    sharedStore.set("mp.returnsSeen", {});
    const n = tell([ret("mac", 30, 0), ret("rog", 60 * 27, 0)]);
    expect(n.title).toBe("2 machines are online again");
    expect(n.body).toBe("mac (away for 30 min), rog (away for 1 day 3 h)");
    expect(notifyCalls).toHaveLength(1);
  });

  test("the Ship's Log has a line of each, which waits on nobody and is not whom a reply goes to", () => {
    const lines = roster.returnLines([ret("rog", 185, 0)]);
    const empty = log.mergeLogs([]);
    const l = log.withReturns(empty, lines);
    expect(l.entries).toHaveLength(1);
    expect(l.entries[0]).toMatchObject({
      from: "rog",
      text: "Online again. It was away for 3 h 5 min.",
    });
    expect(l.nodes[0].count).toBe(1);
    expect(log.waitingOnOwner(l)).toEqual([]);
    expect(log.replyDestination(l, "admiral").to).toBe("first-mate");
    expect(roster.returnLines([ret("rog", 9, 0)], () => false)).toEqual([]);
  });
});

describe("fleetctl doctor names the members that are not in the live store", () => {
  const self = { id: "PC", name: "pc" };
  const link = (name: string) => ({
    id: name.toUpperCase(),
    name,
    host: name,
    target: `me@${name}`,
    state: "connected",
    version: "1",
  });
  const list = noteLiveStore(
    observeCore(emptyRoster(), self, [link("mac"), link("rog")], 5),
    self,
    "pc",
    5,
  );

  test("the store's word, a member's own word, and nothing where neither is known", () => {
    expect(memberNames(list, "pc")).toEqual(["mac", "rog"]);
    expect(notJoined(list, "pc")).toEqual([]);
    expect(notJoined(list, "pc", ["rog"])).toEqual(["rog"]);
    const left = noteLiveStore(list, { id: "MAC", name: "mac" }, null, 9);
    expect(notJoined(left, "pc")).toEqual(["mac"]);
    const h = { joined: true, reachable: true, lagSeconds: 1 };
    expect(notJoinedLine(h)).toBeUndefined();
    expect(notJoinedLine({ ...h, notJoined: ["rog"] })).toStartWith(
      "live store: rog has not joined it (run fleetctl livestore join there)",
    );
  });

  test("the command prints it and its exit code stays", async () => {
    const lines: string[] = [];
    const h = { joined: true, reachable: true, lagSeconds: 1 };
    const run = (liveStore: object) =>
      runDoctorCommand([tmp], {
        out: (l) => void lines.push(l),
        err: () => {},
        home: tmp,
        rea: () => null as never,
        liveStore: async () => liveStore as never,
      });
    expect(await run({ ...h, notJoined: ["mac", "rog"] })).toBe(await run(h));
    expect(
      lines.filter((l) => l.includes("mac, rog have not joined it")),
    ).toHaveLength(1);
  });

  test("on a machine that has not joined itself, it does not name itself twice", async () => {
    const home = join(tmp, "home");
    const me = noteLiveStore(list, self, null, 9);
    writeRoster(noteLiveStore(me, { id: "ROG", name: "rog" }, null, 9), home);
    expect(await fleetHealth(home, "pc")).toEqual({
      joined: false,
      reachable: false,
      lagSeconds: null,
      notJoined: ["rog"],
    });
  });
});
