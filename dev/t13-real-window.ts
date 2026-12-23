// Task P30.SS1.SH1.T13 proof on the Mac's REAL fleet home: a VISIBLE herdr-app window with this checkout's FleetView
// (a Herdr home of its own, so the installed FleetView is never touched) reading the Mac's own fleet home, its real
// spacedocks and its real live store. Nothing is seeded.
//   A. store up: every page pictured once the window has read the store; `fleetctl agent ls` written beside the counts.
//   B. store stopped (`fleetctl livestore down`): the window opened again; every page pictured 1 s after it is shown and
//      again a few seconds on: the saved copy, never blank.
//   C. store started again (`fleetctl livestore up`) with the same window open: a click polls; every page pictured again.
// The store is always started again, also when the run fails.
//   bun dev/t13-real-window.ts <out folder>      (run on the Mac)
// The pictures hold real values: never commit them.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.platform !== "darwin") throw new Error("run this on the Mac");
const out = resolve(process.argv[2] ?? "t13-real-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const fleetctl = which("fleetctl");
const app = findHerdrApp({ includeDefault: true }) as string;
const realHome = getFleetHome({});

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s ${new Date().toISOString().slice(11, 23)}] ${s}`;
  log.push(l);
  console.log(l);
};

const PAGES: [string, string][] = [
  ["dashboard", "fleet-view.dashboard"],
  ["agents", "fleet-view.explorer-agents"],
  ["map", "fleet-view.go:map"],
  ["topology", "fleet-view.go:topology"],
  ["machines", "fleet-view.go:machines"],
  ["spend", "fleet-view.go:spend"],
  ["plans", "fleet-view.go:artifacts"],
  ["mailbox", "fleet-view.mailbox"],
  ["shipslog", "fleet-view.go:shipslog"],
  ["decisions", "fleet-view.go:decisions"],
  ["tasks", "fleet-view.tasks-page"],
];

const fc = (a: string[], timeout = 120_000) =>
  spawnSync(fleetctl, a, { encoding: "utf8", timeout });
type Row = { address?: string; name: string; status?: string };
const agentLs = () => {
  const r = fc(["agent", "ls", "--json"], 60_000);
  try {
    const rows = (JSON.parse(r.stdout || "[]") as Row[]).filter(
      (x) => x.address && x.address !== "-",
    );
    return `${rows.length} running, ${rows.filter((x) => x.status === "working").length} working: ${rows.map((x) => `${x.address} ${x.name} ${x.status}`).join("; ")}`;
  } catch {
    return `not read: ${(r.stderr || r.stdout).slice(0, 200)}`;
  }
};

const appHome = mkdtempSync(join(tmpdir(), "fh-t13r-"));
let env: Record<string, string | undefined> = {};
let core: ReturnType<typeof startCore> | undefined;
let kid: ProofWindow | undefined;
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  note(`picture ${name}.png${r.status === 0 ? "" : ` failed: ${r.stderr}`}`);
};
const errors = () =>
  run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0] ?? "?";

async function openWindow(first: boolean) {
  core = startCore(hc, realHome); // the real fleet home: its registry, its join.json, its secrets
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  if (first) {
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
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        layout: "fleet-view",
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [40, 40, 1900, 1100] }),
    );
  }
  const opened = Date.now();
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t13r-${process.pid}`,
    show: true,
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(250);
  }
  note(`window answers after ${Date.now() - opened} ms`);
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1000);
  core?.stop();
  kid = undefined;
  core = undefined;
}

let storeDown = false;
try {
  note(
    `fleet home ${realHome}; store: ${fc(["livestore", "status"]).stdout.trim().split("\n")[0]}`,
  );

  // A. store up
  await openWindow(true);
  await sleep(60_000); // the first poll of the whole store
  note(`A: fleetctl agent ls = ${agentLs()}`);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(4000);
    shot(`A-up-${page}`);
  }
  note(`A errors: ${errors()}`);
  await closeWindow();
  const sa = shared();
  for (const k of ["mp.live", "mp.projBuilt", "mp.dashRefresh", "mp.decisions"])
    note(`A: ${k} ${JSON.stringify(sa[k])}`);

  // B. store stopped
  const down = fc(["livestore", "down"]);
  storeDown = true;
  note(
    `B: livestore down: ${down.status} ${(down.stdout + down.stderr).trim().slice(0, 300)}`,
  );
  note(`B: store: ${fc(["livestore", "status"]).stdout.trim().split("\n")[0]}`);
  await openWindow(false);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(1000);
    shot(`B-down-${page}-1s`);
  }
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(3000);
    shot(`B-down-${page}-later`);
  }
  note(`B errors: ${errors()}`);

  // C. store started again, same window
  const up = fc(["livestore", "up"], 300_000);
  storeDown = up.status !== 0;
  note(
    `C: livestore up: ${up.status} ${(up.stdout + up.stderr).trim().slice(0, 300)}`,
  );
  await sleep(10_000);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]); // a click polls the store
    await sleep(page === "dashboard" ? 40_000 : 4000);
    shot(`C-back-${page}`);
  }
  note(`C: fleetctl agent ls = ${agentLs()}`);
  note(`C errors: ${errors()}`);
  await closeWindow();
  const sc = shared();
  for (const k of [
    "mp.live",
    "mp.copyTrace",
    "mp.liveSeed",
    "mp.projBuilt",
    "mp.dashRefresh",
    "mp.decisions",
  ])
    note(`C: ${k} ${JSON.stringify(sc[k])}`);
} finally {
  if (kid) await closeWindow().catch(() => {});
  if (storeDown) {
    const up = fc(["livestore", "up"], 300_000);
    note(
      `finally: livestore up: ${up.status} ${(up.stdout + up.stderr).trim().slice(0, 300)}`,
    );
  }
  note(`store: ${fc(["livestore", "status"]).stdout.trim().split("\n")[0]}`);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  note(`Herdr home of the run: ${appHome}`);
}
