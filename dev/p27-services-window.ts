// Task P27.SS1.SH1.T3 proof: the real Herdr window with this checkout's FleetView and fleetctl on the real fleet,
// showing Machines > Services and a machine's Services tab. The window has a Herdr home and a private herdr-core of
// its own, so the owner's window and core are never touched. On the Mac it is placed off every screen; frames come
// from `herdr-app shot`.
//   bun dev/p27-services-window.ts <out folder> [--machine <sector name>] [--wait <s>]
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const opt = (n: string, d: string): string => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] !== undefined ? (args[i + 1] as string) : d;
};
const out = resolve(args[0] ?? "p27-shots");
mkdirSync(out, { recursive: true });
const wait = Number(opt("wait", "12")) * 1000;
const machine = opt("machine", "macos");

const { getFleetHome } = await import("../src/fleet-home.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-p27-"));
// --services <file>: the core (and so every fleetctl the window starts through it) reads that file as services.json,
// through a fleet home made of links to the real one, so the real fleet home is never written (the real one may
// still hold only mac-services.json).
let fleetHomeEnv: Record<string, string> = {};
let useHome = getFleetHome();
if (args.includes("--services")) {
  const fh = mkdtempSync(join(tmpdir(), "fh-p27-home-"));
  for (const n of readdirSync(getFleetHome()))
    if (n !== "mac-services.json" && n !== "services.json")
      symlinkSync(join(getFleetHome(), n), join(fh, n));
  copyFileSync(resolve(opt("services", "")), join(fh, "services.json"));
  fleetHomeEnv = { FLEET_HOME: fh };
  useHome = fh;
}
const core = startCore(hc, useHome);
const env = {
  ...core.env,
  ...fleetHomeEnv,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
let win: ProofWindow | undefined;
try {
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1300] }),
  );
  // Task P10.SS1.SH1.T190: launched hidden, never brought to the front (dev/proof-window.ts).
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p27-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window ${win.how}${win.pid ? ` pid ${win.pid}` : ""}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  run(["do", "fleet-view.services:all"]);
  await sleep(wait);
  shot("1-machines-services");
  run(["do", `fleet-view.services:${machine}`]);
  await sleep(wait);
  shot(`2-${machine}-services-tab`);
} finally {
  win?.close();
  core.stop();
  // The links are removed, never what they point at (rmSync does not follow a link).
  if (fleetHomeEnv.FLEET_HOME)
    rmSync(fleetHomeEnv.FLEET_HOME, { recursive: true, force: true });
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
