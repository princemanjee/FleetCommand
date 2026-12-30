// Messages 0039 and 0040 of P30.SS2.SH3.T5, a window trial: while the other machines' lists are still coming
// no page counts them, and nothing is called a failed read before it was read.
import { describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });
const mod = (name: string): Promise<Any> =>
  import(`../mods/fleet-view/${name}`);

/** `run` with these values on kept state, which is put back after. */
async function having<T>(state: Any, values: Any, run: () => T | Promise<T>) {
  const was = { ...state };
  Object.assign(state, values);
  try {
    return await run();
  } finally {
    // A key that was not there goes again: left behind, it reached the next test.
    for (const k of Object.keys(values)) if (!(k in was)) delete state[k];
    Object.assign(state, was);
  }
}
/** With the live store still on its way. */
async function coming<T>(run: () => T | Promise<T>) {
  await mod("lib.js");
  return having((globalThis as Any).__fvLive, { pending: true }, run);
}
/** The calls made on the first element with a text child that begins with `start`. */
function opsOf(el: Any, start: string): [string, Any[]][] | null {
  for (const [name, args] of el?.__ops ?? []) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") {
        if (c.startsWith(start)) return el.__ops;
      } else {
        const found = opsOf(c, start);
        if (found) return found;
      }
    }
  }
  return null;
}
const recorded = <T>(make: () => T) => {
  mock.setRecordElements(true);
  try {
    return make();
  } finally {
    mock.setRecordElements(false);
  }
};

describe("Services header in a narrow page", () => {
  it("gives the subtitle a width of its own, and wraps", async () => {
    const v = await mod("servicesview.js");
    const SV = (globalThis as Any).__fvServices;
    const rows = [
      { name: "a", state: "up", fleet: "local", what: "", candidates: [] },
    ];
    const page = await having(SV, { rows, at: Date.now(), err: "" }, () =>
      recorded(() =>
        v.servicesOverview({}, t, { spawn() {}, notify() {}, timer: {} }),
      ),
    );
    const sub = opsOf(page, "1 services") as [string, Any[]][];
    const minW = sub.find(([n]) => n === "min_w")?.[1][0];
    expect(minW).toBeGreaterThanOrEqual(160);
    expect(sub.map(([n]) => n)).not.toContain("truncate");
    const header = opsOf(page, "Services") as Any;
    expect(header).not.toBeNull();
  });
});

describe("Spend", () => {
  it("joins two failed reads without '.;'", async () => {
    const v = await mod("spendview.js");
    const line = v.spendErrors([
      { fleet: "a", err: "no answer." },
      { fleet: "b", err: "refused." },
    ]);
    expect(line).not.toContain(".;");
    expect(line.endsWith("refused.")).toBe(true);
  });

  it("calls a report not here yet no failed read", async () => {
    const v = await mod("spendview.js");
    const st = { err: null, failed: [], awaited: ["beta"] };
    for (const tile of [v.spendTile(st), v.spendWeek(st), v.spendMonth(st)]) {
      expect(tile.sub).not.toContain("could not be read");
      expect(tile.tone).toBe("wait");
      expect(tile.value).not.toContain("$");
    }
  });
});

describe("Machines while the store is away", () => {
  it("are not known, not offline", async () => {
    const v = await mod("vmview.js");
    await mod("lib.js");
    await having(
      (globalThis as Any).__fvLive,
      { here: "here", state: { phase: "down" } },
      () => {
        expect(v.machineCounts(1, ["a", "b"])).toEqual({ unknown: 2, off: 0 });
        expect(v.machineCounts(11, [])).toEqual({ unknown: 0, off: 0 });
      },
    );
    expect(v.machineCounts(1, ["a"])).toEqual({ unknown: 0, off: 1 });
  });

  it("are not counted against the total in the status bar", async () => {
    const v = await mod("status.js");
    const bar = {
      projects: [],
      machines: [
        { name: "here", local: true, here: true },
        { name: "far", online: false },
      ],
      machinesRead: true,
      local: { cpu: [], ram: [], disk: [] },
      history: {},
      stats: {},
      s: null,
    };
    const items = await having(
      (globalThis as Any).__fvLive,
      { here: "here", state: { phase: "down" } },
      () => v.Status.prototype.items.call(bar, t),
    );
    const vms = items.find((x: Any) => x.id === "vms");
    expect(vms.text).toStartWith("1 online · 1 not known");
  });
});

describe("Topology while the store is away", () => {
  it("calls no machine unreachable", async () => {
    const v = await mod("topologyview.js");
    await mod("lib.js");
    const fleets = [{ name: "far", reachable: false, reason: "no answer" }];
    const note = () => v.topologyRows(fleets)[0].note;
    await having(
      (globalThis as Any).__fvLive,
      { here: "here", state: { phase: "down" } },
      () => expect(note()).toBe("not known while the live store is away"),
    );
    expect(note()).toBe("not reachable: no answer");
  });
});

describe("Projects while the store is away", () => {
  it("calls no machine offline", async () => {
    const v = await mod("projectsview.js");
    await mod("lib.js");
    const row = { machines: [{ machine: "far", reach: "offline" }] };
    const said = () =>
      recorded(
        () =>
          opsOf(
            v.machineLines(t, "x", row)[0],
            "not known while the live store is away",
          ) !== null,
      );
    await having(
      (globalThis as Any).__fvLive,
      { here: "here", state: { phase: "down" } },
      () => expect(said()).toBe(true),
    );
    expect(said()).toBe(false);
  });
});

describe("Status bar before the other machines' lists are in", () => {
  it("counts no agent and no machine", async () => {
    const v = await mod("status.js");
    const bar = {
      projects: [],
      machines: [{ name: "here", local: true, here: true }],
      machinesRead: true,
      projectsFromCopy: false,
      local: { cpu: [], ram: [], disk: [] },
      history: {},
      stats: {},
      s: null,
    };
    const items = await coming(() => v.Status.prototype.items.call(bar, t));
    const said = items.map((x: Any) => x.text).join(" | ");
    expect(said).not.toContain("0 agents");
    expect(said).toContain("agents: reading…");
    expect(said).not.toContain("1/1 online");
  });
});
