// Child program of test/p30-t11-second-press.test.ts (task P30.SS2.SH1.T11): the Dashboard and the side list from the screen check's
// fixed fleet, in a stand-in for Herdr's runtime where a view keeps its last picture until it is drawn again, as the real one
// does. A press runs the handlers of that picture. Prints as JSON what the presses came to.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  childrenOf,
  hostShared,
  idOf,
  opsOf,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
/** The fixed fleet with six ready Tasks more on this computer: one more than the Dashboard lists before "Show all". */
const withReady =
  (exec: Mod): Mod =>
  async (command: unknown, args: unknown[]) => {
    const r = await exec(command, args);
    const said = JSON.parse(r.stdout);
    for (const s of Object.values(said?.snapshots?.local ?? {}) as Mod[]) {
      const task = s.plan.find((x: Mod) => x.level === "task");
      for (let i = 10; i < 16; i++)
        s.plan.push({ ...task, id: `P1.SS1.SH1.T${i}`, status: "todo" });
    }
    return { ...r, stdout: JSON.stringify(said) };
  };
const { m, modDir } = await loadFleetView({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t11-app-")),
  exec: withReady(fixtureExec([])),
});
const h = headlessCx();
const base = h.cx as Mod;
interface Held {
  view: Mod;
  cx: Mod;
  dirty: boolean;
  tree: unknown;
}
const held = new Map<unknown, Held>();
const add = (view: Mod): Held => {
  const o: Held = { view, cx: null, dirty: true, tree: null };
  o.cx = {
    ...base,
    notify: (e?: unknown) => {
      (e ? (held.get(e) as Held) : o).dirty = true;
    },
    new: (Class: Mod, props: unknown) => {
      const child = new Class();
      const entity = () => {};
      const c = add(child);
      held.set(entity, c);
      child.init?.(props, c.cx);
      return entity;
    },
    spawn: (fn: Mod) => base.spawn(() => fn(o.cx)),
    timer: {
      ...base.timer,
      after: (ms: number, fn: Mod) => base.timer.after(ms, () => fn(o.cx)),
    },
  };
  return o;
};
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
const page = add(ws);
try {
  ws.init(page.cx);
} catch {}
await h.settle(3000);
h.markBackground();

/** One frame: each view that was told to is drawn, the outer ones first. */
function frame() {
  let n = 0;
  const draw = (o: Held) => {
    o.dirty = false;
    o.tree = o.view.render(o.cx);
    n++;
  };
  const go = (x: unknown) => {
    const o = held.get(x);
    if (o) {
      if (o.dirty) draw(o);
      go(o.tree);
    } else if (typeof x === "function") for (const c of childrenOf(x)) go(c);
  };
  if (page.dirty) draw(page);
  go(page.tree);
  return n;
}
/** Frames until nothing is left to do. */
async function run() {
  for (let i = 0, still = 0; i < 400 && still < 6; i++) {
    const n = frame();
    still = n ? 0 : still + 1;
    await new Promise((r) => setTimeout(r, 8));
    if (!n) await h.settle(500);
  }
}
const find = (
  id: string,
  x: unknown = page.tree,
  o = page,
): [Mod, Held] | null => {
  const e = held.get(x);
  if (e) return find(id, e.tree, e);
  if (typeof x !== "function") return null;
  if (idOf(x) === id) return [x, o];
  for (const c of childrenOf(x)) {
    const r = find(id, c, o);
    if (r) return r;
  }
  return null;
};
/** Runs the click of the control as it was drawn last. */
const press = (id: string) => {
  const hit = find(id);
  if (!hit) throw new Error(`no ${id} on the page`);
  const click = opsOf(hit[0]).find(([n]) => n === "on_click") as Mod;
  click[1][0]({}, hit[1].cx);
};

hostShared.set("mp.view", { kind: "dashboard" });
page.dirty = true;
await run();

// ---- the activity chart: a project, All projects, the project again
const act = () => hostShared.get("mp.dashAct") ?? null;
hostShared.set("mp.dashAct", null as Mod);
press("mp-dk-act-l0");
await run();
const name = act();
press("mp-dk-act-all");
await run();
const all = act();
press("mp-dk-act-l0");
await run();
const slow = { first: name, all, again: act() };
press("mp-dk-act-all");
press("mp-dk-act-l0"); // the page still shows the project as chosen
const fast = act();
hostShared.set("mp.dashAct", null as Mod);
page.dirty = true;
await run();

// ---- "Show all" under "Ready", and the tab over the list
const more = () => find("mp-dk-more-ready") !== null;
const none = more();
press("mp-dk-c-ready");
await run();
const chosen = more();
press("mp-dk-c-ready");
await run();
const ready = { none, chosen, back: more() };
press("mp-dk-c-ready");
await run();
press("mp-dk-c-working");
press("mp-dk-c-ready"); // still drawn as chosen
await run();
const tab = { lines: find("mp-dk-g-ready") !== null, more: more() };
const tabbed = !tab.lines && !tab.more;

// ---- the icon of the projects, drawn on the page Decisions and pressed when the project's page is open already
const side: Mod = await import(join(modDir, "sidebar.js"));
const bar: Mod = await import(join(modDir, "toolbar.js"));
const list = new side.Sidebar();
try {
  list.init(base);
} catch {}
const decisions = { kind: "decisions" };
hostShared.set(bar.LEFT.key, false as Mod);
hostShared.set("mp.view", decisions as Mod);
const rail = list.activityBar({}, decisions);
const icon = find("mp-act-projects", rail) as [Mod, Held];
const tip = String(opsOf(icon[0]).find(([n]) => n === "tooltip")?.[1][0]);
const project = (await m.lib.listAllProjects()).find((p: Mod) => !p.loose);
hostShared.set("mp.view", {
  kind: "project",
  slug: project.slug,
  tab: "overview",
} as Mod);
const click = opsOf(icon[0]).find(([n]) => n === "on_click") as Mod;
click[1][0]({}, base);
const railSaid = {
  drawnLit: tip.includes("Again:"),
  folded: Boolean(hostShared.get(bar.LEFT.key)),
};

process.stdout.write(
  JSON.stringify({ name, slow, fast, ready, tabbed, rail: railSaid }),
);
process.exit(0);
