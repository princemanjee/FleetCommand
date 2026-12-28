// P30.SS2.SH4.T9: the Agent map cuts no words on a chosen agent's card or in the hand-over bar. Long text wraps.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const AGENT = "cmd-P30.SS2.SH4.T9-the-one-with-a-very-long-name";
const OTHER = "another agent with a very long name that gets the Task";
const PROJECT = "A project with a very long name that must be read whole";

const t: Any = new Proxy({}, { get: () => "#000000" });
const cx: Any = {
  notify() {},
  timer: { after() {}, every: () => ({ cancel() {} }) },
  spawn: () => Promise.resolve(),
};

type Node = { ops: [string, unknown[]][]; up: Node | null };
/** Every text drawn, with the element that holds it and that element's parents. */
function texts(el: Any, up: Node | null = null, out: [string, Node][] = []) {
  if (!el?.__ops) return out;
  const node: Node = { ops: el.__ops, up };
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push([c, node]);
      else texts(c, node, out);
    }
  }
  return out;
}
const has = (n: Node, op: string) => n.ops.some(([name]) => name === op);
const idOf = (n: Node) => n.ops.find(([name]) => name === "id")?.[1][0];
const within = (n: Node | null, id: string): boolean =>
  Boolean(n) && (idOf(n as Node) === id || within((n as Node).up, id));

describe("the Agent map cuts no words", () => {
  let map: Any;
  let M: Any;
  beforeAll(async () => {
    mock.resetSharedStore();
    // @ts-expect-error plain JS module of the FleetView mod
    map = await import("../mods/fleet-view/mapview.js");
    M = (globalThis as Any).__fvMap;
  });
  afterAll(() => {
    Object.assign(M, { projects: [], sel: null, confirm: null, at: 0 });
  });

  const draw = () => {
    mock.setRecordElements(true);
    try {
      return texts(map.mapView({ contentW: () => 900 }, t, cx));
    } finally {
      mock.setRecordElements(false);
    }
  };
  const inside = (id: string, text: string) => {
    const found = draw().filter(([s, n]) => s === text && within(n, id));
    expect(found.length).toBeGreaterThan(0);
    return found[0]?.[1] as Node;
  };

  it("card: agent name, project name and state are whole", () => {
    const p = {
      slug: "local:long",
      name: PROJECT,
      local: true,
      fleet: "local",
      agents: [{ name: AGENT }],
      tasks: [],
    };
    Object.assign(M, { projects: [p], taskProjects: null, at: Date.now() });
    mock.sharedStore.set("mp.devMapSel", { at: 1, name: AGENT });
    draw();
    expect(M.sel).toBeTruthy();
    for (const word of [AGENT, PROJECT]) {
      const n = inside("mp-map-card", word);
      expect(has(n, "truncate")).toBe(false);
      expect(has(n, "whitespace_normal")).toBe(true);
    }
    // The project name has a row of its own beside its dot: chips and state do not take its width.
    const projectRow = inside("mp-map-card", PROJECT).up as Node;
    expect(projectRow.ops.filter(([name]) => name === "child").length).toBe(2);
    // The state wraps, and so does the row it stands in.
    const state = draw().find(
      ([, n]) =>
        within(n, "mp-map-card") &&
        has(n, "text_color") &&
        idOf(n.up as Node) === "mp-map-card-state",
    ) as [string, Node];
    expect(state).toBeDefined();
    expect(has(state[1], "whitespace_normal")).toBe(true);
    expect(has(state[1], "flex_none")).toBe(false);
    expect(has((state[1].up as Node).up as Node, "flex_wrap")).toBe(true);
  });

  it("hand-over bar: both names are whole", () => {
    const question = `Hand #7 Repair the map to ${OTHER}?`;
    const names = `${AGENT} → ${OTHER} · with a handoff note, ack requested`;
    M.confirm = { text: question, sub: names, label: "Hand over", go() {} };
    for (const word of [question, names]) {
      const n = inside("mp-map-confirm", word);
      expect(has(n, "truncate")).toBe(false);
      expect(has(n, "whitespace_normal")).toBe(true);
    }
    M.confirm = null;
  });
});
