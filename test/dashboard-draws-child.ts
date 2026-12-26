// Child program of test/dashboard-draws.test.ts (task P4.SS1.SH1.T13): puts the Dashboard on screen in this repo's
// FleetView, drawn by the center view (workspace.js Workspace) as the window draws it, from the screen check's
// fixed fleet, and prints as JSON what the draws showed and what work each draw did. Run in its own process: the
// screen check's host gives the mod its "herdr" module, which must not replace the other test files' mocks.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allText,
  hostShared,
  idOf,
  opsOf,
  walk,
} from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const { m } = await loadFleetView({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "t13-app-")),
  exec: fixtureExec([]),
});
const h = headlessCx();
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
try {
  ws.init(h.cx);
} catch {}
await h.settle(3000);
h.markBackground();

// What one draw showed: its text, the ids of its parts, and the work it did.
const draw = (cx: unknown = h.cx) => {
  const series = m.dash.seriesCount();
  const builds = m.dec.buildCount();
  const tree = ws.render(cx);
  return {
    text: allText(tree),
    ids: walk(tree)
      .map(idOf)
      .filter((s) => s.startsWith("mp-dk")),
    series: m.dash.seriesCount() - series,
    builds: m.dec.buildCount() - builds,
  };
};
// Drawn, every load it started run, drawn again, until a draw shows what the one before showed.
const settleDraws = async () => {
  let last = "";
  let d = draw();
  for (let i = 0; i < 40; i++) {
    await h.settle(30000);
    d = draw();
    const sig = JSON.stringify(d.text);
    if (sig === last && !h.takeDirty()) break;
    last = sig;
  }
  return d;
};

hostShared.set("mp.view", { kind: "dashboard" });
const arrived = await settleDraws();
// Five more draws with nothing new: what each did.
const redraws = Array.from({ length: 5 }, () => draw());

// A new load (the Dashboard reads again 6 s after its last read): the clock is moved on, the draw starts the read
// and the read runs. The next draw is made with a context that keeps the work it spawns: what that draw did
// itself, then the work run, then the draw after it.
const realNow = Date.now;
Date.now = () => realNow() + 10_000;
draw();
await h.settle(30000);
const kept: Array<(cx: unknown) => unknown> = [];
const holding = {
  ...h.cx,
  spawn: (fn: (cx: unknown) => unknown) => {
    kept.push(fn);
    return { cancel: () => {}, detach: () => {} };
  },
  // Work put off until the draw is over (pagerefresh.js afterDraw) is kept as well: the timer's callback spawns it.
  timer: {
    ...(h.cx as Mod).timer,
    after: (_ms: number, fn: (cx: unknown) => unknown) => {
      kept.push(() => fn(holding));
      return { cancel: () => {} };
    },
  },
};
const afterLoad = draw(holding);
const before = m.dash.seriesCount();
for (let i = 0; i < 3; i++) for (const fn of kept.splice(0)) await fn(h.cx);
const ranApart = m.dash.seriesCount() - before;
const next = draw();
Date.now = realNow;

// Short draws (drawpace.js, task P30.SS1.SH1.T64): the top half, the other half after a click on its link, the whole page.
ws.shortDraw = true;
const top = draw();
const half = walk(ws.render(h.cx)).find((n) => idOf(n) === "mp-dk-half");
const click = opsOf(half).find(([n]) => n === "on_click") as Mod;
click[1][0]({}, h.cx);
const lower = draw();
ws.shortDraw = false;
const whole = draw();

process.stdout.write(
  JSON.stringify({
    arrived,
    redraws,
    afterLoad,
    ranApart,
    next,
    top,
    lower,
    whole,
  }),
);
process.exit(0);
