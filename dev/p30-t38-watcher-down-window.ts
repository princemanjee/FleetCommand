// Task P30.SS1.SH1.T38 proof: the real FleetView window, hidden, says when this machine's watcher is not running. It has
// a Herdr home, a fleet home and a herdr-core of its own; the owner's window, core and watcher are never touched.
//   bun dev/p30-t38-watcher-down-window.ts <out folder>
//   1. A lock whose last heartbeat is 2 h 45 min old and no watcher: every page says since when, and for how long.
//   2. The timer's own command (`fleetctl watch --ensure`) starts a watcher: the page says it is back, and how long
//      it was down.
//   3. `fleetctl watch stop`: the page says it was stopped by hand.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { markBeat } from "../src/watch-outage.ts";
import { watcherPaths } from "../src/watcher.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t38-shots");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be on this machine");
const src = resolve(import.meta.dir, "..", "src");
const tree = mkdtempSync(join(tmpdir(), "fc-t38w-"));
const home = join(tree, "fleet");
const appHome = join(tree, "herdr");
mkdirSync(home);
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
};
let failed = 0;
const core = startCore(hc, home);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const call = (program: string, args: string[]) => {
  const r = spawnSync(program, args, {
    env,
    cwd: tree,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const fleetctl = (...args: string[]) =>
  note(
    `$ fleetctl ${args.join(" ")}: ${call(process.execPath, [join(src, "cli.ts"), ...args]).text}`,
  );
const said = (): { kind?: string; text?: string } | null => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
      "mp.watcher"
    ];
  } catch {
    return null;
  }
};
async function says(kind: string, words: string, shot: string) {
  const from = Date.now();
  while (said()?.kind !== kind && Date.now() - from < 30_000) await sleep(250);
  const n = said();
  const ok = n?.kind === kind && Boolean(n.text?.includes(words));
  note(`${ok ? "PASS" : "FAIL"} the window says: ${n?.text}`);
  if (!ok) throw new Error("stopped at the first step that failed");
  await sleep(1500);
  call(app as string, ["shot", join(out, `${shot}.png`)]);
}

let win: ProofWindow | undefined;
try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: src,
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: "fleet-view",
      "mp.view": { kind: "dashboard" },
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  const paths = watcherPaths(home);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(
    paths.pid,
    JSON.stringify({ pid: 2 ** 30, token: "gone", started: "x" }),
  );
  const beat = new Date(Date.now() - 165 * 60_000);
  utimesSync(paths.pid, beat, beat);
  markBeat(paths.dir, beat.getTime());

  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t38-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; call(app, ["status"]).code !== 0; i++) {
    if (i > 60) throw new Error("no window");
    await sleep(500);
  }
  call(app, ["do", "layout.switch", "--name", "fleet-view"]);
  await says("down", "2 h 45 min", "1-dashboard-down");
  call(app, ["do", "fleet-view.go:decisions"]);
  await sleep(1500);
  call(app, ["shot", join(out, "2-decisions-down.png")]);
  fleetctl("watch", "--ensure");
  await says("back", "2 h 45 min", "3-decisions-back");
  fleetctl("watch", "stop");
  await says("stopped", "stopped by hand", "4-decisions-stopped");
  const errors = call(app, ["status"]).text.match(/"errors": \[[^\]]*\]/)?.[0];
  if (errors !== '"errors": []') failed++;
  note(`the window reports ${errors}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  fleetctl("watch", "stop");
  win?.close();
  await sleep(1000);
  core.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
