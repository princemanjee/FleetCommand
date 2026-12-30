// Task P31.SS1.SH1.T5: the side list was worked out again at every draw, for nothing said that no agent had changed. Now the
// agents' statuses have a number that moves when one of them does (lib.js statusRev), and the list is kept until that or
// anything else it shows moves. These count how often the list is worked out, not how long it takes.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { bigFleet, machineNames } from "./big-fleet.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mock: Any = await import("./herdr-mod-mock.ts");
const mod = (f: string) =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib: Any = await mod("lib.js");
const bar: Any = await mod("sidebar.js");
const restore = mock.keepModState();
afterAll(restore);

const G = globalThis as Any;
let P: Any[] = [];
let T: Any[] = [];
let later: { ms: number; f: (cx: Any) => void }[] = [];
let told = 0;
const cx: Any = {
  spawn: () => {},
  notify: () => told++,
  timer: {
    after: (ms: number, f: (cx: Any) => void) => later.push({ ms, f }),
    every: () => {},
  },
};
const agentsOf = (terminals: Any[]) =>
  terminals.map((t) => ({
    address: t.address,
    status: t.status,
    tab_name: t.name,
    title: "claude",
    space: "s1",
    space_name: "Harbor",
    focused: false,
  }));

beforeEach(() => {
  const fleet = bigFleet();
  P = fleet.projects;
  T = fleet.terminals;
  G.__fvLastAll.list = P;
  mock.setMachinesList(
    machineNames.slice(1).map((name) => ({ name, layout: "ready" })),
  );
  mock.setTerminalsList(T);
  mock.setAgentsList(agentsOf(T));
  mock.sharedStore.set("mp.view", {
    kind: "project",
    slug: P[0].slug,
    tab: "overview",
  });
  mock.sharedStore.set(
    "mp.expanded",
    P.map((p) => p.slug),
  );
  mock.sharedStore.set(
    "mp.treeOpen",
    P.map((p) => `p:${p.slug}/agents`),
  );
  later = [];
  told = 0;
});
afterEach(() => {
  mock.setTerminalsList([]);
  mock.setAgentsList([]);
  mock.setMachinesList([]);
  for (const k of ["mp.view", "mp.expanded", "mp.treeOpen", "mp.waiting"])
    mock.sharedStore.delete(k);
  G.__fvLastAll.list = [];
  G.__fvCrewSeen.clear();
});

/** The side list, with how often its rows were worked out and what they were at the last draw. */
function sideList() {
  const s = new bar.Sidebar();
  Object.assign(s, {
    projects: P,
    machines: [],
    detail: {},
    expanded: new Set(P.map((p) => p.slug)),
    q: "",
    listsRead: true,
  });
  const seen = { built: 0, rows: [] as Any[] };
  const build = s.build.bind(s);
  s.build = (...a: Any[]) => {
    seen.built++;
    const group = build(...a);
    seen.rows = group.rows;
    return group;
  };
  /** One draw, in a turn of its own: the window's lists are read once a turn. */
  const draw = async () => {
    await Bun.sleep(1);
    s.render(cx);
  };
  return { s, seen, draw };
}
const dotOf = (rows: Any[], key: string) =>
  rows.find((r) => r.key === key)?.right.dot;

test("the list is worked out once while nothing it shows changes", async () => {
  const { seen, draw } = sideList();
  for (let i = 0; i < 5; i++) await draw();
  expect(seen.built).toBe(1);
  expect(seen.rows.length).toBeGreaterThan(40);
});

test("an agent whose state changed has its new sign at the very next draw", async () => {
  const { seen, draw } = sideList();
  await draw();
  const key = `a:${P[1].slug}:${T[1].name}`;
  const was = dotOf(seen.rows, key);
  expect(was).toBeDefined();
  const now = T.map((t, i) => (i === 1 ? { ...t, status: "blocked" } : t));
  mock.setTerminalsList(now);
  mock.setAgentsList(agentsOf(now));
  await draw();
  expect(seen.built).toBe(2);
  expect(dotOf(seen.rows, key)).not.toBe(was);
});

test("the statuses' number moves with a state, a new agent and one that is gone, and not with a title", async () => {
  const rev = async () => {
    await Bun.sleep(1);
    return lib.statusRev();
  };
  const first = await rev();
  expect(await rev()).toBe(first);
  // A harness turns its title several times a second; a named tab does not show it.
  mock.setAgentsList(agentsOf(T).map((a) => ({ ...a, title: "* claude" })));
  expect(await rev()).toBe(first);
  mock.setAgentsList(
    agentsOf(T).map((a, i) => (i ? a : { ...a, status: "blocked" })),
  );
  const second = await rev();
  expect(second).toBeGreaterThan(first);
  mock.setTerminalsList(T.slice(1));
  const third = await rev();
  expect(third).toBeGreaterThan(second);
  mock.setTerminalsList(T);
  expect(await rev()).toBeGreaterThan(third);
});

// Each of these is something a row shows or is chosen by: a kept list would be wrong at once.
const CHANGES: [string, (s: Any) => void][] = [
  ["the filter", (s) => Object.assign(s, { q: "harbor" })],
  ["a branch opened or closed", () => mock.sharedStore.set("mp.treeOpen", [])],
  [
    "a project folded",
    () => mock.sharedStore.set("mp.expanded", [P[0].slug, P[1].slug]),
  ],
  [
    "another page",
    () =>
      mock.sharedStore.set("mp.view", {
        kind: "project",
        slug: P[1].slug,
        tab: "tasks",
      }),
  ],
  [
    "the list of projects read again",
    (s) => Object.assign(s, { projects: [...P] }),
  ],
  [
    "a project's count of Tasks",
    (s) => Object.assign(s.detail, { [P[0].slug]: { tasks: 7, epics: 1 } }),
  ],
  [
    "an agent that waits for the owner",
    () =>
      mock.sharedStore.set("mp.waiting", [
        { slug: P[0].slug, name: P[0].agents[0].name },
      ]),
  ],
];
for (const [what, change] of CHANGES)
  test(`the list is worked out again after: ${what}`, async () => {
    const { s, seen, draw } = sideList();
    await draw();
    await draw();
    expect(seen.built).toBe(1);
    change(s);
    await draw();
    expect(seen.built).toBe(2);
  });

test("a kept list that is old is drawn anew once, for what gives no sign of a change", async () => {
  const { seen, draw } = sideList();
  await draw();
  expect(later.filter((x) => x.ms > 1000)).toHaveLength(0);
  await draw();
  await draw();
  const due = later.filter((x) => x.ms > 1000);
  expect(due).toHaveLength(1);
  expect(due[0]?.ms).toBeLessThanOrEqual(bar.LIST_KEEP_MS + 1);
  told = 0;
  due[0]?.f(cx);
  expect(told).toBe(1);
  const real = Date.now;
  try {
    Date.now = () => real() + bar.LIST_KEEP_MS + 1;
    await draw();
  } finally {
    Date.now = real;
  }
  expect(seen.built).toBe(2);
});
