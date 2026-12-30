// Task P30.SS2.SH1.T11: the owner's window (29 Dec 2026, 19:19) said "8 asleep" on the Dashboard and ASLEEP 03 in the LCARS side
// list. An agent asleep whose Task is done is over: the list left it out and the tile counted it. Both now read the crew.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { allText } from "../src/screen-check-host.ts";
import {
  keepModState,
  resetSharedStore,
  setAgentsList,
  setMachinesList,
  setRecordElements,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lcars = await load("lcars.js");
const dash = await load("dashboard.js");
const G = globalThis as Any;

const restore = keepModState();
const last = G.__fvLastAll.list;
afterAll(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setAgentsList([]);
  setMachinesList([]);
  G.__fvLastAll.list = last;
  restore();
});

const labels = (task: string) => ({
  "fleet.class": "claude-code",
  "fleet.role": "commander",
  "fleet.task": task,
  "fleet.spacedock": "Shop",
});
const row = (n: number, more = {}) => ({
  name: `cmd-p1.ss1.sh1.t${n}`,
  address: `t${n}`,
  task: `P1.SS1.SH1.T${n}`,
  commander: true,
  role: "commander",
  class: "claude-code",
  ...more,
});
/** One works, `open` sleep with their Task open, `over` sleep with their Task done. */
function fleet(open: number, over: number) {
  const slept = Array.from({ length: open + over }, (_, i) =>
    row(i + 2, { asleep: true, asleepSince: "2026-12-28T10:00:00Z" }),
  );
  const agents = [row(1), ...slept];
  const tasks = agents.map((a, i) => ({
    id: a.task,
    ref: i + 1,
    level: "task",
    title: `Task ${i + 1}`,
    status: i > open ? "done" : "doing",
    agent: a.name,
  }));
  const project = {
    name: "Shop",
    slug: "local:Shop",
    fleet: "local",
    local: true,
    agents,
    tasks,
    machines: [],
  };
  setTerminalsList([
    {
      address: "t1",
      name: "cmd-p1.ss1.sh1.t1",
      state: "live",
      status: "working",
      argv: ["claude"],
      cwd: "/w",
      labels: labels("P1.SS1.SH1.T1"),
    },
  ]);
  G.__fvLastAll.list = [project];
  return [project];
}
/** What the LCARS side list says of the sleeping ones. */
const panel = () => {
  const text = allText(new lcars.LcarsSide().render() as Any).join("|");
  return Number(/asleep (\d+)/i.exec(text)?.[1] ?? 0);
};

beforeEach(() => {
  resetSharedStore();
  setRecordElements(true);
  setAgentsList([]);
  setMachinesList([]);
});

for (const [open, over] of [
  [3, 5],
  [3, 0],
  [0, 2],
] as const)
  test(`${open} asleep and ${over} asleep with a finished Task: tile and side list say ${open}`, async () => {
    const projects = fleet(open, over);
    await Bun.sleep(1); // the window's lists are read once per turn
    expect(panel()).toBe(open);
    expect(dash.agentsSub(projects)).toContain(` · ${open} asleep`);
  });

test("the tile follows the side list where its own projects were read earlier", async () => {
  const earlier = fleet(5, 0);
  fleet(3, 2);
  await Bun.sleep(1);
  expect(panel()).toBe(3);
  expect(dash.agentsSub(earlier)).toContain(" · 3 asleep");
});
