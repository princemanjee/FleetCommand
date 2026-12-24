// Task P30.SS1.SH1.T19 proof: each of the 21 pages as the FIRST page of its own fresh window, drawn from the local copy with
// the store out of reach. The live store is never touched: the window gets a fleet home of its own, whose join.json
// names a port where nothing listens, and whose page caches this program fills first by reading the real store the way the
// window does (the mod's own client and cache code, read only).
//   bun dev/t19-first-page-window.ts <out folder> [--only tasks,map] [--project FleetCommand] [--keep <folder>] [--show-window]
// --keep <folder>: the work folder (fleet home and Herdr home) is this one and stays, so a later run reuses its caches.
// The pictures hold real values: never commit them.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { interruptedIn } from "../src/window-proof.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";
import { warmPageCaches } from "./t19-warm-caches.ts";

const optionOf = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? String(process.argv[i + 1]) : null;
};
const out = resolve(process.argv[2] ?? "t19-first-page");
mkdirSync(out, { recursive: true });
const PROJECT = optionOf("--project") ?? "FleetCommand";
const ONLY = optionOf("--only")?.split(",") ?? null;
const KEEP = optionOf("--keep");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
const win = process.platform === "win32";
const hc = spawnSync(
  win ? "where" : "sh",
  win ? ["hc"] : ["-c", "command -v hc"],
  {
    encoding: "utf8",
  },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const real = getFleetHome({});

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};

const tree = KEEP ? resolve(KEEP) : mkdtempSync(join(tmpdir(), "fc-t19-"));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
mkdirSync(join(home, "live-store"), { recursive: true });
mkdirSync(appHome, { recursive: true });
const join0 = JSON.parse(
  readFileSync(join(real, "live-store", "join.json"), "utf8"),
) as { machine: string };
// What the pages that ask this machine's own fleetctl read: the registry and the settings, never a secret.
for (const f of [
  "spacedocks.json",
  "settings.json",
  "providers.json",
  "fleet.name",
  "fleet-members.json",
  "mac-services.json",
  "services.json",
  "quota-holds.json",
  "usage-cache.json",
])
  if (existsSync(join(real, f)) && statSync(join(real, f)).isFile())
    cpSync(join(real, f), join(home, f));
if (!existsSync(join(home, "live", "pages")))
  for (const l of await warmPageCaches({ real, home, project: PROJECT }))
    note(l);
writeFileSync(
  join(home, "live-store", "join.json"),
  JSON.stringify({ ...join0, host: "127.0.0.1", tcpPort: 1, wsPort: 9 }),
);

const slug = `local:${PROJECT}`;
type View = { kind: string; [k: string]: unknown };
/** The 21 pages: name, what the window's kept values say was open, and for the builder the command that opens it. */
const ALL: [string, View, string?][] = [
  ["dashboard", { kind: "dashboard" }],
  ["map", { kind: "map" }],
  ["topology", { kind: "topology" }],
  ["machines", { kind: "machines" }],
  ["spend", { kind: "spend" }],
  ["plans", { kind: "artifacts" }],
  ["mailbox", { kind: "mailbox" }],
  ["shipslog", { kind: "shipslog" }],
  ["decisions", { kind: "decisions" }],
  ["tasks", { kind: "tasks-page" }],
  ["activity", { kind: "project", slug, tab: "activity" }],
  ["board", { kind: "project", slug, tab: "board" }],
  ["plan", { kind: "project", slug, tab: "plan" }],
  ["projects", { kind: "projects-page" }],
  ["assimilations", { kind: "assimilations" }],
  ["bugs", { kind: "bugs" }],
  ["services", { kind: "services" }],
  ["vm", { kind: "vm", name: join0.machine, tab: "overview" }],
  ["limits", { kind: "limits" }],
  ["templates", { kind: "templates" }],
  [
    "builder",
    { kind: "templates" },
    `fleet-view.templates:${PROJECT}|new`, // a blank draft; nothing is saved
  ],
];
const PAGES = ALL.filter(([p]) => !ONLY || ONLY.includes(p));

const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const sharedFile = join(appHome, "shared.json");
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(sharedFile, "utf8"));
  } catch {
    return {};
  }
};
let kid: ProofWindow | undefined;
async function openWindow() {
  const opened = Date.now();
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t19-${process.pid}`,
    show: showWindowFlag(),
    log: join(out, "window-output.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 1200) throw new Error("no window");
    await sleep(50);
  }
  return Date.now() - opened;
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  kid = undefined;
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(250);
  await sleep(500);
}

try {
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  const ver = /(\d+\.\d+\.\d+)/.exec(
    spawnSync(app, ["--version"], { encoding: "utf8" }).stdout ?? "",
  )?.[1];
  if (ver)
    writeFileSync(
      join(appHome, "update-notes.json"),
      JSON.stringify({ last_run: ver, presented: [ver] }),
    );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [40, 40, 1900, 1100] }),
  );
  const base = {
    "frame.welcomed": "finished",
    "mp.chatHidden": false,
    "mp.center": "mp-view",
    "mp.project": slug,
    "fv.copyHome": home.replaceAll("\\", "/"), // the owner's window has run before
    layout: "fleet-view-lcars",
  };
  // One window first makes the space with a terminal that prints all the time; the core keeps it for the windows after.
  writeFileSync(
    sharedFile,
    JSON.stringify({ ...base, "mp.view": { kind: "settings" } }),
  );
  await openWindow();
  const ticker = join(appHome, "ticker.mjs");
  writeFileSync(
    ticker,
    "setInterval(() => console.log(new Date().toISOString()), 250);",
  );
  const space = run([
    "do",
    "space.new",
    JSON.stringify({
      name: "proof",
      folder: appHome.replaceAll("\\", "/"),
      argv: [process.execPath, ticker.replaceAll("\\", "/")],
    }),
  ]);
  note(`terminal opened: ${space.status}`);
  await sleep(3000);
  await closeWindow();

  for (const [page, view, cmd] of PAGES) {
    const kept = shared();
    for (const k of Object.keys(kept))
      if (
        /^mp\.(copyTrace|liveSeed|firstDraw|drawCuts|taskPanel|projBuilt)$/.test(
          k,
        )
      )
        delete kept[k];
    writeFileSync(
      sharedFile,
      JSON.stringify({ ...kept, ...base, "mp.view": view }),
    );
    const ms = await openWindow();
    const from = Date.now();
    if (cmd) run(["do", cmd]);
    await sleep(Math.max(0, 1000 - (Date.now() - from)));
    run(["shot", join(out, `${page}-1s.png`)]);
    const at = Date.now() - from;
    await sleep(4000);
    run(["shot", join(out, `${page}-5s.png`)]);
    const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
    await closeWindow();
    const s = shared();
    const cut = (s["mp.drawCuts"] as { cut?: object } | undefined)?.cut ?? {};
    note(
      `${page}: window answers after ${ms} ms, pictured by ${at} ms; ${JSON.stringify(s["mp.firstDraw"] ?? null)}; ${errors}`,
    );
    note(`   ${JSON.stringify(s["mp.copyTrace"] ?? null)}`);
    if (Object.keys(cut).length > 0) {
      note(`FAILED ${page}: draws cut off ${JSON.stringify(cut)}`);
      process.exitCode = 1;
    }
  }
} finally {
  if (kid) await closeWindow().catch(() => {});
  core.stop();
  const cut = interruptedIn(out);
  note(`steps cut off, by the window's log: ${cut.length}`);
  for (const l of cut) note(`FAILED ${l}`);
  if (cut.length > 0) process.exitCode = 1;
  if (!KEEP) rmSync(tree, { recursive: true, force: true });
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
}
