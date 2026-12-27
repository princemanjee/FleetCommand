// Task P28.SS5.SH1.T1: the Decisions page opens on what waits for the owner, and shows what the levels below hold one
// click away, with who holds it. Made-up decisions only.
import { beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const dec: Mod = await import(url("decisions.js"));
const spec: Mod = await import(url("decisionspec.js"));
const model: Mod = await import(url("projectsmodel.js"));
const pages: Mod = await import(url("livepages.js"));
const read: Mod = await import(url("livestore-read.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const hold = (id: string, extra = {}) => ({
  id,
  prompt: `${id}?`,
  options: ["Yes", "No"],
  reasons: "",
  state: "open",
  ...extra,
});
const captain = { with: "captain", holder: "P1.SS1.SH1" };
const HOLDS = [
  hold("P1.SS1.SH1.T1.D1"), // from before this Task: no holder
  hold("P1.SS1.SH1.T1.D2", { with: "owner", since: ago(1) }),
  hold("P1.SS1.SH1.T1.D3", { ...captain, since: ago(90), woken: ago(90) }),
  hold("P1.SS1.SH1.T1.D4", { with: "orchestrator", since: ago(1) }),
  hold("P1.SS1.SH1.T1.D5", { ...captain, since: ago(5) }), // no watcher told the Captain
];
const doc = (holds: object[], fleet = "local") => ({
  decisions: [{ fleet, spacedock: "Orchard", path: `/${fleet}/o`, holds }],
  answered: [],
});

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
const words = (e: unknown) =>
  walk(e)
    .flatMap((x) => kids(x).filter((c) => typeof c === "string"))
    .join(" ");
const theme = new Proxy({}, { get: () => "#888888" });
const cx = {
  spawn: () => {},
  notify: () => {},
  timer: { after: () => {} },
  stop_propagation: () => {},
};
const draw = () =>
  walk(dec.decisionsView({ projects: [] }, theme, cx, () => {}));
const rowsOf = (all: unknown[]) =>
  all
    .map((e) => /^mp-dec-holder-.*(D\d)$/.exec(idOf(e))?.[1])
    .filter(Boolean)
    .sort();
const click = (all: unknown[], id: string) => {
  const el = all.find((e) => idOf(e) === id);
  const on = ops(el).find(([n]) => n === "on_click")?.[1][0] as (
    e: unknown,
    c: unknown,
  ) => void;
  on({}, cx);
};

let at = 0;
beforeEach(() => {
  resetSharedStore();
  setRecordElements(true);
  sharedStore.set("mp.view", { kind: "decisions", at: ++at });
  Object.assign(G, { at: Date.now(), sel: "all", busy: 0, projects: [] });
  G.sugAt = Date.now();
  G.tab = "decisions";
  G.filter = null;
  G.raw = dec.bearingsToRaw(doc(HOLDS));
  G.sel = "all";
});

describe("the Decisions page", () => {
  test("opens on what waits for the owner, old holds and holders nobody told among it", () => {
    const all = draw();
    expect(rowsOf(all)).toEqual(["D1", "D2", "D5"]);
    expect(dec.decisionsWaiting([], "all").n).toBe(3);
    expect(dec.waitingRows()).toHaveLength(3);
  });

  test("the others are one click away, with their count, and back again on opening the page", () => {
    const all = draw();
    const others = all.find((e) => idOf(e) === "mp-dec-whose-others");
    expect(words(others)).toBe("Held by other levels 2");
    click(all, "mp-dec-whose-others");
    expect(rowsOf(draw())).toEqual(["D3", "D4"]);
    sharedStore.set("mp.view", { kind: "decisions", at: ++at });
    expect(rowsOf(draw())).toEqual(["D1", "D2", "D5"]);
  });

  test("every open question is on one of the two lists, and with none for the owner it says who has them", () => {
    G.raw = dec.bearingsToRaw(doc([HOLDS[2] as object]));
    const all = draw();
    expect(rowsOf(all)).toEqual([]);
    expect(dec.decisionsWaiting([], "all").n).toBe(0);
    expect(all.map(words).join(" ")).toContain("Other levels hold 1 question.");
  });

  test("a copy not brought up to date does not hide what reached the owner on another machine", () => {
    const id = "P1.SS1.SH1.T1.D3";
    const up = hold(id, { with: "owner", since: ago(1) });
    for (const [a, b] of [
      [HOLDS[2], up],
      [up, HOLDS[2]],
    ] as const) {
      G.raw = [
        ...dec.bearingsToRaw(doc([a as object])),
        ...dec.bearingsToRaw(doc([b as object])),
      ];
      expect(dec.decisionsWaiting([], "all").n).toBe(1);
    }
  });
});

describe("what a row says", () => {
  test("who holds it, and who decided it", () => {
    expect(spec.holderNote(HOLDS[0], NOW)).toBe("The owner");
    expect(spec.holderNote(HOLDS[2], NOW)).toBe("The Captain of P1.SS1.SH1");
    expect(spec.holderNote(HOLDS[3], NOW)).toBe(
      "The Orchestrator (First Mate)",
    );
    expect(spec.holderNote(HOLDS[4], NOW)).toContain("not told yet");
    expect(dec.decidedBy({ by: "first-mate", ...captain })).toBe(
      "Decided by the Captain of P1.SS1.SH1",
    );
    expect(dec.decidedBy({ by: "first-mate", with: "orchestrator" })).toBe(
      "Decided by the First Mate",
    );
    expect(dec.decidedBy({ by: "fleet-admiral", ...captain })).toBe(
      "Decided by the Fleet Admiral",
    );
  });
});

describe("the other pages", () => {
  test("a project lists only the owner's as waiting on him", () => {
    const text = JSON.stringify(
      model.projectSummary({ name: "o", path: "/o", plan: [], holds: HOLDS }),
    );
    expect(text).toContain("P1.SS1.SH1.T1.D2");
    expect(text).not.toContain("P1.SS1.SH1.T1.D3");
  });

  test("the live store's values carry the holder", () => {
    const values = new Map<string, Map<string, unknown>>();
    const store = {
      entries: (b: string) => (values.get(b) ?? new Map()).entries(),
      keys: (b: string) => (values.get(b) ?? new Map()).keys(),
      get: (b: string, k: string) => values.get(b)?.get(k),
    };
    const key = `m1.${read.token("Orchard")}.P1.SS1.SH1.T1.D3`;
    values.set(
      "decisions",
      new Map([
        [
          key,
          {
            kind: "hold",
            id: "P1.SS1.SH1.T1.D3",
            state: "open",
            prompt: "q",
            options: ["Yes", "No"],
            origin: "P1.SS1.SH1.T1",
            with: "commodore",
            holder: "P1.SS1",
            asked: ago(9),
            woken: ago(1),
            path: [{ from: "captain", to: "commodore", why: "x", at: ago(2) }],
          },
        ],
      ]),
    );
    const text = JSON.stringify(pages.liveBearings(store, { here: "m1" }));
    expect(text).toContain('"with":"commodore","holder":"P1.SS1"');
    expect(text).toContain(`"since":"${ago(2)}"`);
  });
});
