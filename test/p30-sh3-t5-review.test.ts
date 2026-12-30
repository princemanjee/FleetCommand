// Messages 0046 and 0047 of P30.SS2.SH3.T5, the review of the branch: a machine that was off before the store went is
// still off, one machine is said once, and the store being away paints nothing red.
import { describe, expect, it, setSystemTime } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const t: Any = new Proxy({}, { get: (_o, k) => String(k) });
const mod = (name: string): Promise<Any> =>
  import(`../mods/fleet-view/${name}`);

const NOW = Date.parse("2026-12-29T12:00:00Z");
const HOUR = 3_600_000;

/** The store gone a minute ago; `gone` was silent for three hours before that, `fine` was heard to the end. */
async function away<T>(run: (lib: Any) => T | Promise<T>): Promise<T> {
  const lib = await mod("lib.js");
  const LIVE = (globalThis as Any).__fvLive;
  const was = { ...LIVE };
  const silent = new Map([
    ["gone", NOW - 3 * HOUR],
    ["fine", NOW - 90_000],
  ]);
  setSystemTime(new Date(NOW));
  Object.assign(LIVE, {
    here: "here",
    state: { phase: "down", liveAt: NOW - 60_000 },
    pending: false,
    silent: null,
  });
  // silentNow is worked out from the values: these are the two machines' last passes.
  const values = new LIVE.values.constructor();
  for (const [m, at] of silent)
    values.set("fleet", `${m}._.machine`, {
      watcher: { lastPassAt: new Date(at).toISOString() },
    });
  values.asOf = NOW - 60_000;
  Object.assign(LIVE, { values, downAt: NOW - 60_000 });
  try {
    return await run(lib);
  } finally {
    for (const k of Object.keys(LIVE)) if (!(k in was)) delete LIVE[k];
    Object.assign(LIVE, was);
    setSystemTime();
  }
}

/** The calls made on an element and its children, and every text in them. */
function walk(el: Any, out: string[] = []) {
  for (const [name, args] of el?.__ops ?? []) {
    if (name === "bg" || name === "text_color") out.push(`${name}:${args[0]}`);
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push(c);
      else walk(c, out);
    }
  }
  return out;
}
const recorded = <T>(make: () => T) => {
  mock.setRecordElements(true);
  try {
    return make();
  } finally {
    mock.setRecordElements(false);
  }
};

describe("A machine off before the store went", () => {
  it("is told apart from one the store's going hid", async () => {
    await away((lib) => {
      expect(lib.offBefore("gone")).toBe(true);
      expect(lib.offBefore("GONE")).toBe(true);
      expect(lib.offBefore("fine")).toBe(false);
    });
  });

  it("stays 'not heard from' in Topology and on a project card", async () => {
    const topo = await mod("topologyview.js");
    const pj = await mod("projectsview.js");
    await away(() => {
      const [gone, fine] = topo.topologyRows([
        {
          name: "gone",
          reachable: false,
          unheard: true,
          reason: "not heard from since 09:00",
        },
        { name: "fine", reachable: false, reason: "x" },
      ]);
      expect(gone.note).toContain("not heard from since 09:00");
      expect(fine.note).toBe("not known while the live store is away");
      const row = {
        machines: [
          { machine: "gone", reach: "offline" },
          { machine: "fine", reach: "offline" },
          { machine: "gone", reach: "offline", hosted: true },
          { machine: "fine", reach: "offline", hosted: true },
        ],
      };
      const said = recorded(() =>
        pj.machineLines(t, "x", row).flatMap((e: Any) => walk(e)),
      ).join("|");
      expect(said).toContain("offline: gone");
      expect(said).not.toContain("offline: gone, fine");
      expect(said).toContain("not known: fine");
    });
  });

  it("is counted offline in the status bar, and the other one paints no red dot", async () => {
    const v = await mod("status.js");
    const items = (names: string[]) =>
      v.Status.prototype.items.call(
        {
          projects: [],
          machines: [
            { name: "here", local: true, here: true },
            ...names.map((name) => ({ name, online: false })),
          ],
          machinesRead: true,
          local: { cpu: [], ram: [], disk: [] },
          history: {},
          stats: {},
          s: null,
        },
        t,
      );
    await away(() => {
      const both = items(["gone", "fine"]).find((x: Any) => x.id === "vms");
      expect(both.text).toStartWith("1 online · 1 not known · 1 offline");
      const fine = items(["fine"]).find((x: Any) => x.id === "vms");
      expect(fine.dot).not.toBe("#e5534b");
      expect(fine.dot).toBe("dim");
    });
  });
});

describe("The Machines header", () => {
  it("says each machine once", async () => {
    const v = await mod("vmview.js");
    await away(() => {
      expect(v.machineCounts(1, ["gone", "fine"])).toEqual({
        unknown: 1,
        off: 1,
      });
    });
    expect(v.machineCounts(1, ["gone"])).toEqual({ unknown: 0, off: 1 });
  });
});

describe("Spend of a machine still silent once the store is back", () => {
  it("keeps its own last time", async () => {
    await away((lib) => {
      const LIVE = (globalThis as Any).__fvLive;
      Object.assign(LIVE, {
        state: { phase: "live" },
        downAt: null,
        backAt: NOW - 1000,
        silent: null,
      });
      LIVE.silent = {
        values: LIVE.values,
        rev: 1,
        own: LIVE.own,
        downAt: null,
        phase: "live",
        here: "here",
        at: NOW,
        out: new Map([["gone", NOW - 3 * HOUR]]),
      };
      expect(lib.lastKnown("gone").spendAt).toBe(NOW - 3 * HOUR);
    });
  });
});

describe("The crew kept for the store being away", () => {
  it("holds no project's plan", async () => {
    const lib = await mod("lib.js");
    lib.agentsKnown([
      {
        name: "Orchard",
        slug: "local:Orchard",
        fleet: "local",
        planItems: [{ id: "WHOLE-PLAN" }],
        agents: [{ name: "cmd-S1", asleep: true, sleptAt: "2026-12-29" }],
      },
    ]);
    const kept = [...(globalThis as Any).__fvCrewHeard.by.values()];
    expect(kept.map((r: Any) => r.name)).toContain("cmd-S1");
    expect(JSON.stringify(kept)).not.toContain("WHOLE-PLAN");
  });
});

describe("A dot between two parts of a line", () => {
  it("has a space on both sides, in every file this Task changed", async () => {
    const files =
      "activityview agentsview artifacts boardview bugsview chat clipboard decisions editorpick form lcars lib limitsview mapview palette projectactivity projectsmodel projectsview prs secretwizard servicesview shipslog sidebar spendview status templatesview toolbar topologyview vmview";
    // decisions.js joins a Task's ids into one word with a dot: no line of parts.
    const ids = /\}·\$\{(m\[2\]|parts\[parts)/;
    const bad: string[] = [];
    for (const f of files.split(" ")) {
      const text = await Bun.file(
        `${import.meta.dir}/../mods/fleet-view/${f}.js`,
      ).text();
      text.split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line) || ids.test(line)) return;
        if (/[^ "'`](·|\\u00b7)|(·|\\u00b7)[^ "'`]/.test(line))
          bad.push(`${f}.js:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe("Words", () => {
  it("have their spaces", async () => {
    const read = (f: string) =>
      Bun.file(`${import.meta.dir}/../mods/fleet-view/${f}`).text();
    expect(await read("spendview.js")).toContain(
      "is not known: not every spend read worked",
    );
    expect(await read("vmview.js")).toContain("} · ${crew.working.length}");
    // The big "Not connected" figure counts those off, not the ones only the store's going hid.
    expect(await read("vmview.js")).toContain(
      'big("Not connected", counted(off), off ? BAD : null)',
    );
  });
});
