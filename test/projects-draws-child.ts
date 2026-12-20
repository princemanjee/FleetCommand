// Child program of test/projects-draws.test.ts (task P4.SS1.SH1.T16): puts the Projects page on screen in this repo's
// FleetView, drawn by the center view (workspace.js Workspace) as the window draws it, from the screen check's fixed
// fleet, and prints as JSON what the draws showed, how long each took and whether any worked the summaries out.
// Run in its own process: the screen check's host gives the mod its "herdr" module (see dashboard-draws-child.ts).
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allText, hostShared, idOf, walk } from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";
import { fixtureExec } from "./screen-check-fixture.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const calls: string[][] = [];
const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
// The fleet home's files (the spacedock registry, the plan home setting) are the fixture's, never this machine's: the
// page reads them itself (task P10.SS1.SH1.T183), and here there are none. Another machine's plan file: none either
// (the machine is reached; its copy is the fixture's snapshot).
const norm = (p: string) => p.replace(/\\/g, "/");
const { m } = await loadFleetView({
  modDir,
  appHome: mkdtempSync(join(tmpdir(), "t16-app-")),
  exec: fixtureExec(calls),
  hcProgram: null,
  hc: async (a: string[]) =>
    a[0] === "file" && a.includes("--on")
      ? {
          code: 3,
          stdout: JSON.stringify({
            error: { kind: "not_found", message: `no file ${a.at(-1)}` },
          }),
          stderr: "",
        }
      : null,
  readTextFile: async (p: string) => {
    // No fleet home of this machine's, old or in a repository, is ever read.
    if (/\/fleetcommand\/(\.fleet\/home\/)?[^/]+\.json$/i.test(norm(p)))
      return null;
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
});
const pv: Mod = await import(
  pathToFileURL(join(modDir, "projectsview.js")).href
);
const h = headlessCx();
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
try {
  ws.init(h.cx);
} catch {}
await h.settle(3000);
h.markBackground();

const draw = (cx: unknown = h.cx) => {
  const computes = pv.computeCount();
  const t0 = performance.now();
  const tree = ws.render(cx);
  const ms = performance.now() - t0;
  return {
    text: allText(tree),
    ids: walk(tree)
      .map(idOf)
      .filter((s) => s.startsWith("mp-pj")),
    computes: pv.computeCount() - computes,
    ms,
  };
};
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

hostShared.set("mp.view", { kind: "projects-page" });
const arrived = await settleDraws();
const redraws = Array.from({ length: 5 }, () => draw());
const statusCalls = calls
  .filter((a) => a.includes("status"))
  .map((a) => a.join(" "));
process.stdout.write(
  JSON.stringify({
    arrived,
    redraws,
    statusCalls,
    header: pv.projectsHeader(),
  }),
);
process.exit(0);
