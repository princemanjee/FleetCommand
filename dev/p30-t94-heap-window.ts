// Task P30.SS1.SH1.T94: does the window's script heap stay clear of Herdr's 256 MiB ceiling when FleetView is updated in an
// open window? herdr-app 0.1.21 crashes there. A hidden window (dev/proof-window.ts) with a Herdr home, a core and a fleet
// home of its own; the fleet home gets a copy of a saved data copy (--live <folder>), so the window holds as much as the
// owner's does and no store, project or other machine is touched. Then FleetView is saved again as an install does,
// --updates times, and the heap is read all the while (dev/script-heap.ts).
//   bun dev/p30-t94-heap-window.ts --live <fleet home>/live [--updates 5] [--settle 25] [--every 10] [--pages] [--shot <file.png>]
// An update within 65 s of the window's start, or of the last one, is loaded in place (modreg.js), so --settle 66 --every 66
// shows each one getting a new runtime.
// Exits 1 when the window ends, the heap passes --most MiB (default 192), or a step ends with no number because it cannot
// tell which counters are the live runtime's.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { startCore } from "./dev-gate.ts";
import { openProofWindow } from "./proof-window.ts";
import { type HeapReader, mib, openHeap } from "./script-heap.ts";

const opt = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? String(process.argv[i + 1]) : d;
};
const live = opt("live", "");
if (!live)
  throw new Error("name the saved data copy: --live <fleet home>/live");
const updates = Number(opt("updates", "5"));
const settle = Number(opt("settle", "25"));
const every = Number(opt("every", "10"));
const most = Number(opt("most", "192")) * 1024 * 1024;

const app = findHerdrApp({ includeDefault: true }) as string;
const hc = spawnSync("where", ["hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const root = mkdtempSync(join(tmpdir(), "t94-"));
const fleetHome = join(root, "fleet");
const appHome = join(root, "herdr");
mkdirSync(fleetHome);
mkdirSync(appHome);
cpSync(resolve(live), join(fleetHome, "live"), { recursive: true });
writeFileSync(join(fleetHome, "spacedocks.json"), "[]");
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
let win: ReturnType<typeof openProofWindow> | undefined;
let heap: HeapReader | undefined;
let bad = "";
try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(lines.join("\n"));
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: "fleet-view-lcars",
      "fv.copyHome": fleetHome.replaceAll("\\", "/"),
    }),
  );
  win = openProofWindow({ app, env, appHome, name: `fc-t94-${process.pid}` });
  const run = (a: string[]) =>
    spawnSync(app, a, { env, encoding: "utf8", timeout: 20_000 });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await Bun.sleep(250);
  }
  const alive = () => {
    try {
      process.kill(win?.pid as number, 0);
      return true;
    } catch {
      return false;
    }
  };
  let peak = 0;
  const untold: string[] = [];
  const watch = async (what: string, seconds: number) => {
    const until = Date.now() + seconds * 1000;
    let max = 0;
    let last = Number.NaN; // the number at the end of the step, never an earlier one
    while (Date.now() < until && alive()) {
      heap ??= openHeap(win?.pid as number);
      last = heap.bytes();
      if (last > max) max = last;
      await Bun.sleep(20);
    }
    if (max > peak) peak = max;
    const told = !Number.isNaN(last);
    if (!told) untold.push(what);
    console.log(
      `${what}: ${told ? mib(last) : `unknown (${heap?.why()})`}, at most ${max ? mib(max) : "unknown"}${alive() ? "" : "; THE WINDOW ENDED"}`,
    );
    if (!alive()) throw new Error(`the window ended: ${what}`);
  };
  await watch("opened", settle);
  if (process.argv.includes("--pages"))
    for (const p of ["map", "machines", "artifacts", "decisions", "spend"]) {
      run(["do", `fleet-view.go:${p}`]);
      await watch(`page ${p}`, 5);
    }
  // As fleetctl install ui saves an update: the changed file, with a new build id.
  const mod = join(appHome, "mods", "fleet-view");
  const lib = readFileSync(join(mod, "lib.js"), "utf8");
  for (let i = 1; i <= updates; i++) {
    writeFileSync(
      join(mod, "buildid.js"),
      `export const BUILD_ID = "t94-${i}";\n`,
    );
    writeFileSync(join(mod, "lib.js"), `${lib}\n// update ${i}\n`);
    await watch(`update ${i}`, every);
  }
  const shot = opt("shot", "");
  if (shot) run(["shot", resolve(shot)]); // whether the window still draws after the last update
  const errors = /"errors": \[[\s\S]*?\]/.exec(run(["status"]).stdout)?.[0];
  console.log(`window's ${errors}`);
  if (peak > most) bad = `the heap reached ${mib(peak)}, over ${mib(most)}`;
  else if (untold.length) bad = `no number after: ${untold.join(", ")}`;
} catch (e) {
  bad = String((e as Error).message ?? e);
} finally {
  heap?.close();
  win?.close();
  core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
console.log(bad ? `FAIL ${bad}` : "PASS");
process.exit(bad ? 1 : 0);
