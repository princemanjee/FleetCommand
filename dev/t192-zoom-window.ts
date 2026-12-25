// Task P10.SS1.SH1.T192 proof: FleetView's text size in the real Herdr window, hidden, on a private Herdr home and a
// private herdr-core. For each look (layout fleet-view and fleet-view-lcars): bigger, smaller, back to normal, the
// size kept after changing pages, and kept after the window is closed and opened again. Also a frame of the keys
// dialog, which lists the key bound to each zoom action (the keys run these same commands: keys.json maps
// ctrl-=, ctrl-+, ctrl--, ctrl-0 to app.zoom_in, app.zoom_in, app.zoom_out, app.zoom_reset).
//   bun dev/t192-zoom-window.ts <out folder> [--show-window]
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

const out = resolve(process.argv[2] ?? "t192-shots");
mkdirSync(out, { recursive: true });
const { getFleetHome } = await import("../src/fleet-home.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hcPath = which("hc");
const hc =
  process.platform === "win32"
    ? spawnSync("cygpath", ["-w", hcPath], { encoding: "utf8" }).stdout.trim()
    : hcPath;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-t192-"));
const core = startCore(hc, getFleetHome());
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const zoom = (): number => {
  const r = run(["status"]);
  return JSON.parse(r.stdout).zoom as number;
};
const log: string[] = [];
const note = (s: string) => {
  console.log(s);
  log.push(s);
};
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  note(`frame ${name}.png zoom=${zoom()} ${r.status === 0 ? "" : r.stderr}`);
};
let win: ProofWindow | undefined;
const open = async (tag: string) => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t192-${process.pid}-${tag}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  await sleep(9000);
};
const expectZoom = (label: string, want: number) => {
  const got = zoom();
  const ok = Math.abs(got - want) < 0.001;
  note(`${ok ? "OK  " : "FAIL"} ${label}: zoom ${got} (wanted ${want})`);
  if (!ok) process.exitCode = 1;
};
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
  const keys = JSON.parse(readFileSync(join(appHome, "keys.json"), "utf8"));
  for (const layout of ["fleet-view", "fleet-view-lcars"]) {
    const sec = keys[`layout:${layout}`] ?? {};
    note(
      `keys.json layout:${layout}: ctrl-= ${sec["ctrl-="]}, ctrl-+ ${sec["ctrl-+"]}, ctrl-- ${sec["ctrl--"]}, ctrl-0 ${sec["ctrl-0"]}`,
    );
  }
  await open("a");
  for (const layout of ["fleet-view", "fleet-view-lcars"]) {
    const tag = layout === "fleet-view" ? "classic" : "lcars";
    run(["do", "layout.switch", "--name", layout]);
    await sleep(12000);
    run(["do", "app.zoom_reset"]);
    await sleep(1000);
    run(["do", "fleet-view.dashboard"]);
    await sleep(9000);
    expectZoom(`${tag} start`, 1);
    shot(`${tag}-1-normal`);
    run(["do", "app.zoom_in"]);
    run(["do", "app.zoom_in"]);
    await sleep(2500);
    expectZoom(`${tag} bigger (two steps)`, 1.2);
    shot(`${tag}-2-bigger`);
    run(["do", "app.zoom_out"]);
    run(["do", "app.zoom_out"]);
    run(["do", "app.zoom_out"]);
    await sleep(2500);
    expectZoom(`${tag} smaller (three steps back)`, 0.9);
    shot(`${tag}-3-smaller`);
    run(["do", "app.zoom_in"]);
    run(["do", "app.zoom_in"]);
    await sleep(500);
    run(["do", "app.zoom_in"]);
    await sleep(1500);
    run(["do", "fleet-view.mailbox"]);
    await sleep(9000);
    expectZoom(`${tag} kept on the Mailbox page`, 1.2);
    shot(`${tag}-4-kept-mailbox`);
    run(["do", "fleet-view.tokens"]);
    await sleep(9000);
    expectZoom(`${tag} kept on the Tokens page`, 1.2);
    shot(`${tag}-5-kept-tokens`);
    // Restart: close the window and open it again on the same home.
    win?.close();
    await sleep(3000);
    await open(tag);
    run(["do", "layout.switch", "--name", layout]);
    await sleep(12000);
    expectZoom(`${tag} kept after restart`, 1.2);
    shot(`${tag}-6-after-restart`);
    run(["do", "app.zoom_reset"]);
    await sleep(2000);
    expectZoom(`${tag} back to normal`, 1);
    shot(`${tag}-7-reset`);
  }
  run(["do", "app.help"]);
  await sleep(2500);
  shot("keys-dialog");
} finally {
  writeFileSync(join(out, "t192-zoom.log"), `${log.join("\n")}\n`);
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
