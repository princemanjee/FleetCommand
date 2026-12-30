// Child program of test/p30-t11-draw-calls.test.ts (task P30.SS2.SH1.T11): each page drawn by the center view from a made-up fleet in
// the live store's place, and how many calls one draw makes on its elements. Herdr stops a draw at about 50 ms, and the time
// goes with these calls. Arguments: the Tasks of the first project, then the views as JSON (default: every page).
// In a process of its own: the screen check's host gives the mod its "herdr" module.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import {
  allText,
  childrenOf,
  hostShared,
  idOf,
  opsOf,
  walk,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const tasks = Number(process.argv[2] ?? 40);
const slug = "local:sample-shop";
const VIEWS: Mod[] = process.argv[3]
  ? JSON.parse(process.argv[3])
  : [
      ...[
        "overview",
        "agents",
        "tasks",
        "plan",
        "epics",
        "board",
        "activity",
        "chat",
        "prs",
        "machines",
        "settings",
      ].map((tab) => ({ kind: "project", slug, tab })),
      ...[
        "dashboard",
        "projects-page",
        "tasks-page",
        "map",
        "topology",
        "artifacts",
        "decisions",
        "mailbox",
        "shipslog",
        "bugs",
        "machines",
        "services",
        "secrets",
        "settings",
        "clipboard",
        "spend",
        "assimilations",
        "templates",
        "limits",
      ].map((kind) => ({ kind })),
    ];

const { m } = await loadFleetView({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t11-calls-")),
  exec: async () => ({ code: 1, stdout: "", stderr: "no" }),
  hcProgram: null,
  hc: async () => ({ code: 1, stdout: "", stderr: "no" }),
  readTextFile: async () => null,
});
const lib = m.lib;
lib.setLiveWho({ here: "mac", home: "mac" });
lib.setLiveState({ phase: "live", error: null });
const v = lib.liveValues();
for (const os of ["mac", "pc"])
  v.set("fleet", `${os}._.machine`, { os: "darwin", reachable: true });
for (const [name, n] of [
  ["sample-shop", tasks],
  ["sample-docs", Math.ceil(tasks / 3)],
  ["sample-site", Math.ceil(tasks / 9)],
] as const) {
  v.set("spacedocks", `mac.${name}.listing`, { name, path: `/w/${name}` });
  for (const x of madeUpPlan(name, n).items)
    v.set("tasks", `mac.${name}.${x.id}`, x);
}

const h = headlessCx();
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
ws.width = 1400;
ws.height = 1000;
try {
  ws.init(h.cx);
} catch {}
await h.settle(500);
h.markBackground();
// The reader stands at the top of a page 1000 high.
ws.bandFollowed = true;
ws.pageBand = () => ({ top: 0, bottom: 1000 });
lib.setLivePending(false); // the start read no join record here
lib.setLiveWho({ here: "mac", home: "mac" });
lib.setLiveState({ phase: "live", error: null });

const calls = (e: unknown, by: Map<string, number>): number => {
  if (typeof e !== "function") return 0;
  let n = opsOf(e).length;
  for (const c of childrenOf(e)) n += calls(c, by);
  const id = idOf(e);
  if (id && n >= 60) by.set(id, Math.max(by.get(id) ?? 0, n));
  return n;
};
// The views inside a page (drawpace.js): each is drawn by itself, only when it is told to, in a draw of its own.
interface Held {
  view: Mod;
  cx: Mod;
  dirty: boolean;
}
const held = new Map<unknown, Held>();
let dirty = true;
const cxOf = (o: Held | null): Mod => {
  const cx: Mod = {
    ...h.cx,
    notify: (e?: unknown) => {
      const to = e ? held.get(e) : o;
      if (to) to.dirty = true;
      else dirty = true;
    },
    spawn: (fn: Mod) => (h.cx as Mod).spawn(() => fn(cx)),
    timer: {
      ...(h.cx as Mod).timer,
      after: (ms: number, fn: Mod) =>
        (h.cx as Mod).timer.after(ms, () => fn(cx)),
    },
    new: (Class: Mod, props: unknown) => {
      const c: Held = { view: new Class(), cx: null, dirty: true };
      c.cx = cxOf(c);
      const entity = {};
      held.set(entity, c);
      c.view.init?.(props, c.cx);
      return entity;
    },
  };
  return cx;
};
const page = cxOf(null);
// Each page's own values are in, as after the window has read them: without this a project's tabs were drawn with an empty plan.
(globalThis as Mod).__fvLive.pages = {
  ready: () => true,
  baseReady: () => true,
  planRead: () => true,
  chatReady: () => true,
  opening: () => false,
};
const out: unknown[] = [];
for (const view of VIEWS) {
  hostShared.set("mp.project", slug);
  hostShared.set("mp.view", view);
  // `top`: how far down the reader is; `finished`: the Tasks page lists the finished ones too.
  const top = Number(view.top ?? 0);
  ws.pageBand = () => ({ top, bottom: top + 1000 });
  (globalThis as Mod).__fvTasksPage.shown = {
    has: () => Boolean(view.finished),
  };
  let most = 0;
  let rows: [string, number][] = [];
  let cols: [string, [string, number][]][] = [];
  let treeHigh = 0;
  let words = "";
  let mostBy = new Map<string, number>();
  let last = 0;
  let by = new Map<string, number>();
  const panels = new Map<string, number>();
  let error = "";
  dirty = true;
  for (let i = 0, still = 0; i < 40 && still < 5; i++) {
    let drew = false;
    try {
      if (dirty) {
        dirty = false;
        drew = true;
        by = new Map();
        const tree = ws.render(page);
        last = calls(tree, by);
        words = allText(tree).join(" | ").slice(0, 3000);
        rows = walk(tree)
          .filter((e) => /^mp-tasks-/.test(idOf(e)))
          .map((e) => [
            idOf(e),
            Number(opsOf(e).find(([n]) => n === "h")?.[1][0] ?? 0),
          ]);
        // The board's columns: their blocks of cards, each with its room, and the empty rooms between them.
        cols = walk(tree)
          .filter((e) => /^mp-plan-col-/.test(idOf(e)))
          .map((col) => [
            idOf(col).slice(12),
            childrenOf(col)
              .filter((e) => held.has(e) || /^mp-plan-room-/.test(idOf(e)))
              .map((e): [string, number] => {
                const p = held.get(e)?.view.p;
                return p
                  ? [p.name, p.room]
                  : [
                      idOf(e),
                      Number(opsOf(e).find(([n]) => n === "h")?.[1][0] ?? 0),
                    ];
              }),
          ]);
        // How high the Plan's tree is: its rows and the empty rooms among them.
        const tree1 = walk(tree).find((e) => idOf(e) === "mp-pe-plan-rows");
        treeHigh = (tree1 ? childrenOf(tree1) : []).reduce(
          (n: number, e: Mod) =>
            n +
            Number(
              held.get(e)?.view.p?.room ??
                opsOf(e).find(([k]) => k === "h")?.[1][0] ??
                0,
            ),
          0,
        );
        if (last >= most) mostBy = by;
        most = Math.max(most, last);
      }
      for (const c of [...held.values()])
        if (c.dirty) {
          c.dirty = false;
          drew = true;
          const n = calls(c.view.render(c.cx), new Map());
          const name = String(c.view.c?.p?.name ?? "place");
          panels.set(name, Math.max(panels.get(name) ?? 0, n));
        }
    } catch (e) {
      error = String(e).slice(0, 120);
      break;
    }
    still = drew ? 0 : still + 1;
    await new Promise((r) => setTimeout(r, 25));
  }
  out.push({
    view: view.tab ? `project/${view.tab}` : view.kind,
    calls: last,
    most,
    rows,
    cols,
    treeHigh,
    text: words,
    ...(error ? { error } : {}),
    parts: [...mostBy].sort((a, b) => b[1] - a[1]).slice(0, 24),
    panels: [...panels].sort((a, b) => b[1] - a[1]).slice(0, 7),
  });
}
// All of it out before the end: a pipe takes a long text in parts.
await new Promise<void>((done) =>
  process.stdout.write(JSON.stringify(out), () => done()),
);
process.exit(0);
