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

describe("Projects while machines are still coming", () => {
  it("says the count is not all of them", async () => {
    const v = await mod("projectsview.js");
    const P = (globalThis as Any).__fvProjectsPage;
    const counts = {
      total: 1,
      idle: 1,
      admiral: 0,
      working: 0,
      waiting: 0,
      unread: 0,
    };
    await coming(() =>
      having(P, { rows: null, counts, errors: [], listNote: null }, () =>
        expect(v.projectsHeader()).toBe(
          "1 project so far, the rest still being read",
        ),
      ),
    );
    await coming(() =>
      having(
        P,
        {
          rows: null,
          counts: { ...counts, total: 0, idle: 0 },
          errors: [],
          listNote: null,
        },
        () => expect(v.projectsHeader()).toBe("Reading the projects"),
      ),
    );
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

describe("The other machines' lists", () => {
  it("are coming until the store's first read has ended", async () => {
    const lib = await mod("lib.js");
    const live = {
      pending: false,
      here: "rog",
      pages: { baseReady: () => true, ready: () => true },
      state: { phase: "live" },
      values: { complete: false, size: () => 1 },
      stepper: null,
      own: null,
    };
    await having((globalThis as Any).__fvLive, live, () =>
      expect(lib.fleetsComing()).toBe(true),
    );
    await having(
      (globalThis as Any).__fvLive,
      { ...live, values: { complete: true, size: () => 1 } },
      () => expect(lib.fleetsComing()).toBe(false),
    );
    await coming(() => expect(lib.fleetsComing()).toBe(true));
    expect(lib.fleetsComing()).toBe(false);
  });
});
