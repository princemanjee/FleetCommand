import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setZoom } from "./herdr-mod-mock.ts";

// The agent map must hold still: the same fleet in the same window lands every ship in the same slot on every draw, no
// matter the order the data arrives in, every ship sits inside its own zone, and no two ships' slots (ship, "!" room and
// two label lines) overlap. And the worker / task lookups the map does on every draw are index lookups that give the
// same answers as a plain scan.

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

type Pos = { u: number; v: number; zone: string; lw: number; hidden: boolean };
type MapState = {
  W: number;
  H: number;
  zoom: number;
  pan: { x: number; y: number };
  pos: Record<string, Pos>;
  more: Record<string, { u: number; v: number; lw: number; list: unknown[] }>;
};
const mapState = (): MapState =>
  (globalThis as unknown as { __fvMap: MapState }).__fvMap;

const STATES = ["working", "waiting", "review", "stopped", "blocked"] as const;
const zoneOf = (s: string) => (s === "stopped" ? "idle" : s);
function fleet(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const state = STATES[(i * 7) % STATES.length] as string;
    const name = `fc-t${100 + i}-worker-${String.fromCharCode(97 + (i % 26))}`;
    return { key: `fm-proj/${name}`, state, zone: zoneOf(state), a: { name } };
  });
}
// A deterministic shuffle (the data can arrive in any order after a refresh).
function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe("fleet-view agent map: stable layout", () => {
  it("same input, same positions; every ship in its zone; no overlapping slots", async () => {
    const map = await load("mapview.js");
    const ZONES = map.ZONES as Record<string, { rect: number[] }>;
    // window sizes: chat panel closed, chat panel open, a small window; map zoom 60 %, 100 %, 160 %
    const sizes = [
      [1500, 900],
      [1120, 900],
      [820, 560],
    ];
    for (const n of [12, 34, 60]) {
      const ships = fleet(n);
      for (const [W, H] of sizes) {
        for (const zoom of [0.6, 1, 1.6]) {
          setZoom(1);
          const S = mapState();
          S.W = W as number;
          S.H = H as number;
          S.zoom = zoom;
          S.pan = { x: 0, y: 0 };
          S.pos = {};
          const draw = (list: ReturnType<typeof fleet>) => {
            const G = map.fitShips(list);
            map.packZones(G, list);
            return {
              G,
              pos: JSON.parse(JSON.stringify(S.pos)) as Record<string, Pos>,
              more: JSON.parse(
                JSON.stringify(
                  Object.fromEntries(
                    Object.entries(S.more).map(([z, m]) => [
                      z,
                      { u: m.u, v: m.v, n: m.list.length },
                    ]),
                  ),
                ),
              ),
            };
          };
          const first = draw(ships.map((f) => ({ ...f })));
          // Drawn again (a refresh, a re-render) and with the data in another order: identical.
          for (let k = 0; k < 4; k++) {
            const again = draw(
              shuffled(
                ships.map((f) => ({ ...f })),
                k + 1,
              ),
            );
            expect(again.pos).toEqual(first.pos);
            expect(again.more).toEqual(first.more);
            expect(again.G.g).toBe(first.G.g);
          }

          const G = first.G;
          const top = Math.round(G.g * 0.5) + 2;
          const boxes: Array<{
            z: string;
            x0: number;
            x1: number;
            y0: number;
            y1: number;
            k: string;
          }> = [];
          for (const f of ships) {
            const q = first.pos[f.key] as Pos;
            expect(q).toBeDefined();
            expect(q.zone).toBe(f.zone);
            if (q.hidden) continue;
            boxes.push({
              k: f.key,
              z: f.zone,
              x0: q.u * G.iw - q.lw / 2,
              x1: q.u * G.iw + q.lw / 2,
              y0: q.v * G.ih - G.gh - top,
              y1: q.v * G.ih + 36,
            });
          }
          for (const [z, m] of Object.entries(first.more) as Array<
            [string, { u: number; v: number; n: number }]
          >) {
            const lw = (
              Object.values(first.pos).find((q) => q.zone === z) as Pos
            ).lw;
            boxes.push({
              k: `more:${z}`,
              z,
              x0: m.u * G.iw - lw / 2,
              x1: m.u * G.iw + lw / 2,
              y0: m.v * G.ih - G.gh - top,
              y1: m.v * G.ih + 36,
            });
          }
          // Every ship drawn + "+N more" accounts for every ship of its zone.
          for (const z of Object.keys(ZONES)) {
            const inZone = ships.filter((f) => f.zone === z).length;
            const drawn = ships.filter(
              (f) => f.zone === z && !first.pos[f.key]?.hidden,
            ).length;
            expect(
              drawn + ((first.more[z] as { n: number } | undefined)?.n ?? 0),
            ).toBe(inZone);
          }
          // Inside its own zone (horizontally always; vertically whenever the zone is at least one slot tall).
          for (const b of boxes) {
            const [x0, y0, x1, y1] = ZONES[b.z]?.rect as number[];
            expect(b.x0).toBeGreaterThanOrEqual((x0 as number) * G.iw - 0.5);
            expect(b.x1).toBeLessThanOrEqual((x1 as number) * G.iw + 0.5);
            if (((y1 as number) - (y0 as number)) * G.ih >= top + G.gh + 36) {
              expect(b.y0).toBeGreaterThanOrEqual((y0 as number) * G.ih - 0.5);
              expect(b.y1).toBeLessThanOrEqual((y1 as number) * G.ih + 0.5);
            }
          }
          // No two slots overlap (labels included).
          for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
              const a = boxes[i] as (typeof boxes)[number];
              const b = boxes[j] as (typeof boxes)[number];
              const apart =
                a.x1 <= b.x0 + 0.5 ||
                b.x1 <= a.x0 + 0.5 ||
                a.y1 <= b.y0 + 0.5 ||
                b.y1 <= a.y0 + 0.5;
              if (!apart)
                throw new Error(
                  `n=${n} ${W}x${H} zoom ${zoom}: ${a.k} overlaps ${b.k}`,
                );
            }
          }
        }
      }
    }
  });

  it("settles: 30 draws in a row give one ship size and one set of positions (the old code stepped 0.93-0.96 forever here)", async () => {
    const map = await load("mapview.js");
    setZoom(1);
    for (const [W, H, z] of [
      [700, 560, 1],
      [1180, 900, 0.6],
    ]) {
      const S = mapState();
      S.W = W as number;
      S.H = H as number;
      S.zoom = z as number;
      S.pan = { x: 0, y: 0 };
      const ships = Array.from({ length: 3 }, (_, i) => ({
        key: `k${i}`,
        state: "review",
        zone: "review",
        a: { name: `n${i}` },
      }));
      const seen = new Set<string>();
      for (let d = 0; d < 30; d++) {
        const G = map.fitShips(ships);
        map.packZones(G, ships);
        seen.add(JSON.stringify([G.g, S.pos]));
      }
      expect(seen.size).toBe(1);
    }
  });

  it("the map has no wander, no animated position and no bob", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(joinPath(p, modDir, "mapview.js"), "utf8");
    expect(src).not.toMatch(/Math\.random/);
    expect(src).not.toMatch(/transition\("(left|top)"/);
    expect(src).not.toMatch(/loop\("top"/);
    expect(src).not.toMatch(/S\.shrink/);
  });
});

describe("fleet-view lookups: worker and task index", () => {
  it("workerTasksOf finds a worker's tasks by name, queue id and plan number, from one index per tasks list", async () => {
    const lib = await load("lib.js");
    expect(lib.nameRef("fc-t109-fix")).toBe("109");
    expect(lib.nameRef("fc-t5a-rebase")).toBe("5a");
    expect(lib.nameRef("fc-land-together")).toBeNull();
    expect(lib.refKey("1.2")).toBe("12");

    const tasks = [
      { id: "E1", kind: "epic", title: "Epic", status: "doing", ref: 109 },
      { id: "t109", ref: 109, title: "Tactical board", status: "review" },
      { id: "t110", ref: 110, title: "Fix map", status: "doing" },
      { id: "fc-queue-a", title: "Queue item", status: "doing" },
      { id: 7, title: "Named", status: "todo", agent: "cmd-7" },
    ];
    const fm = { slug: "herdr-fm-x", name: "X", fm: true, tasks, agents: [] };
    const ids = (l: Array<{ id: unknown }>) =>
      l.map((x) => String(x.id)).sort();
    expect(ids(lib.workerTasksOf(fm, { name: "fc-t109-fix" }))).toEqual([
      "t109",
    ]);
    expect(ids(lib.workerTasksOf(fm, { name: "fc-t109-rebase" }))).toEqual([
      "t109",
    ]);
    expect(ids(lib.workerTasksOf(fm, { name: "fc-queue-a" }))).toEqual([
      "fc-queue-a",
    ]);
    expect(ids(lib.workerTasksOf(fm, { name: "cmd-7" }))).toEqual(["7"]);
    expect(lib.workerTasksOf(fm, { name: "fc-bughunt-cli" })).toEqual([]);
    // the queue-id rule is firstmate's only
    const real = { ...fm, fm: false };
    expect(lib.workerTasksOf(real, { name: "fc-queue-a" })).toEqual([]);
    // a dispatched Commander names its Task in its terminal's fleet.task label
    const cmdr = { name: "cmd-p1.ss1.sh1.t1", task: "t110" };
    expect(ids(lib.workerTasksOf(real, cmdr))).toEqual(["t110"]);
    // so a finished Commander docks in Spacedock instead of waiting for orders
    const done = [{ id: "P1.T1", title: "One line", status: "done" }];
    const sd = { slug: "local:acc", name: "acc", tasks: done, agents: [] };
    expect(
      lib.shipState(
        sd,
        { name: "cmd-p1.t1", task: "P1.T1" },
        { status: "idle", address: "t38" },
      ).state,
    ).toBe("review");
    // one index per tasks list, rebuilt when a refresh brings a new list
    expect(lib.taskIndexOf(tasks)).toBe(lib.taskIndexOf(tasks));
    expect(lib.taskIndexOf([...tasks])).not.toBe(lib.taskIndexOf(tasks));
    // a status changed in place is read live (the index keeps the task objects)
    (tasks[1] as { status: string }).status = "done";
    expect(lib.workerTasksOf(fm, { name: "fc-t109-fix" })[0].status).toBe(
      "done",
    );
    (tasks[1] as { status: string }).status = "review";
  });

  it("gives the same answers as a plain scan over a large plan", async () => {
    const lib = await load("lib.js");
    const tasks: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 1500; i++) {
      tasks.push({
        id: i % 3 === 0 ? `fc-q${i}` : `t${i}`,
        ref: i % 3 === 0 ? undefined : i,
        title: `T${i}`,
        status: ["todo", "doing", "review", "done", "blocked"][i % 5],
        agent: i % 7 === 0 ? `cmd-${i}` : undefined,
      });
    }
    const proj = {
      slug: "herdr-fm-big",
      name: "Big",
      fm: true,
      tasks,
      agents: [],
    };
    const scan = (name: string) => {
      const r = /^[a-z0-9]+-t([0-9a-z]+)(?:-|$)/i
        .exec(name)?.[1]
        ?.toLowerCase();
      return tasks.filter(
        (x) =>
          x.kind !== "epic" &&
          (x.agent === name ||
            x.id === name ||
            (r != null &&
              x.ref != null &&
              String(x.ref)
                .replace(/[^0-9A-Za-z]/g, "")
                .toLowerCase() === r)),
      );
    };
    const names = [
      "fc-t3-a",
      "fc-t1499-b",
      "fc-q300",
      "cmd-14",
      "cmd-15",
      "fc-t42-x",
      "loose-1",
    ];
    for (const n of names) {
      const a = lib
        .workerTasksOf(proj, { name: n })
        .map((x: { id: unknown }) => String(x.id))
        .sort();
      const b = scan(n)
        .map((x) => String(x.id))
        .sort();
      expect(a).toEqual(b);
    }
  });

  it("a firstmate worker live but not working: in progress -> working, finished -> Spacedock naming its task", async () => {
    const lib = await load("lib.js");
    const tasks = [
      { id: "t95", ref: 95, title: "Long build", status: "doing" },
      { id: "t127", ref: 127, title: "Fix install", status: "review" },
    ];
    const agents = [
      { name: "fc-t95-build" },
      { name: "fc-t127-fix" },
      { name: "fc-land-together" },
    ];
    const fm = { slug: "herdr-fm-x", name: "X", fm: true, tasks, agents };
    const idle = { status: "idle", address: "t1" };
    const s95 = lib.shipState(fm, agents[0], idle);
    expect(s95.state).toBe("working");
    const s127 = lib.shipState(fm, agents[1], idle);
    expect(s127.state).toBe("review");
    expect(s127.why).toContain("t127 Fix install");
    expect(lib.shipState(fm, agents[2], idle).state).toBe("review");
    // a question still puts it in Federation Space
    expect(
      lib.shipState(fm, agents[1], { status: "blocked", address: "t1" }).state,
    ).toBe("waiting");
    // not firstmate's: unchanged (live, not working, its work not finished -> waiting for orders)
    const real = {
      slug: "r",
      name: "R",
      tasks: [{ id: 1, title: "A", status: "doing", agent: "dev" }],
      agents: [{ name: "dev" }],
    };
    expect(lib.shipState(real, real.agents[0], idle).state).toBe("waiting");
  });
});
