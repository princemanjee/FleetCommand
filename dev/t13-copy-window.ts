// Task P30.SS1.SH1.T13 diagnostic (not the proof; the proof is the owner's real window): the real herdr-app, hidden
// (dev/proof-window.ts), with this checkout's FleetView, a Herdr home of its own and a fleet home of its own that holds a
// copy of this machine's saved local copy (<fleet home>/live) and a join.json naming a store on 127.0.0.1 where nothing
// listens: the store is "stopped". It opens the window twice (the second open finds the remembered fleet home) and
// pictures each page about 1 s after the open, then again after a few seconds.
//   bun dev/t13-copy-window.ts <out folder> [--pages dashboard,decisions,...]
// The pictures hold real values: never commit them.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

const out = resolve(process.argv[2] ?? "t13-copy");
mkdirSync(out, { recursive: true });
const pagesArg = process.argv.indexOf("--pages");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");

const hc = spawnSync(
  process.platform === "win32" ? "where" : "sh",
  process.platform === "win32" ? ["hc"] : ["-c", "command -v hc"],
  { encoding: "utf8" },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const real = getFleetHome({});
const join0 = JSON.parse(
  readFileSync(join(real, "live-store", "join.json"), "utf8"),
);

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};

const tree = mkdtempSync(join(tmpdir(), "fc-t13-"));
const home = join(tree, "home");
mkdirSync(join(home, "live-store"), { recursive: true });
cpSync(join(real, "live"), join(home, "live"), { recursive: true });
if (process.argv.includes("--lines")) {
  // The copy as the window now saves it (one value per line), as after its first poll.
  // @ts-expect-error plain JS module of the FleetView mod
  const lsMod = await import("../mods/fleet-view/livestore.js");
  // @ts-expect-error plain JS module of the FleetView mod
  const lcMod = await import("../mods/fleet-view/localcopy.js");
  // biome-ignore lint/suspicious/noExplicitAny: a plain JS mod
  const ls: any = lsMod;
  // biome-ignore lint/suspicious/noExplicitAny: a plain JS mod
  const lc: any = lcMod;
  const dir = join(home, "live");
  const text = await ls.readSaved(async (f: string) => {
    try {
      return readFileSync(join(dir, f), "utf8");
    } catch {
      return null;
    }
  });
  const v = new ls.LiveValues();
  lc.loadCopy(v, text);
  const lines = lc.copyText(v, { here: join0.machine, home: null }, Date.now());
  const files = ls.savedFiles(lines, "live-last.t13lines-x.tmp");
  for (const f of files) {
    const m = /^live-last\.(.+)\.(\d+)\.tmp$/.exec(f.name);
    writeFileSync(
      join(dir, m ? `part.${m[1]}.${m[2]}.json` : "last.json"),
      f.text,
    );
  }
  note(
    `copy saved as lines: ${(lines.length / 1e6).toFixed(1)} MB, ${files.length} files`,
  );
}
writeFileSync(
  join(home, "live-store", "join.json"),
  JSON.stringify({ ...join0, host: "127.0.0.1", tcpPort: 1, wsPort: 9 }),
);
const appHome = mkdtempSync(join(tmpdir(), "fh-t13-"));
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const sharedNow = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};

const ALL: [string, string][] = [
  ["dashboard", "fleet-view.dashboard"],
  ["decisions", "fleet-view.go:decisions"],
  ["mailbox", "fleet-view.mailbox"],
  ["tasks", "fleet-view.tasks-page"],
  ["projects", "fleet-view.projects-page"],
  ["map", "fleet-view.go:map"],
  ["topology", "fleet-view.go:topology"],
  ["machines", "fleet-view.go:machines"],
  ["spend", "fleet-view.go:spend"],
  ["plans", "fleet-view.go:artifacts"],
  ["shipslog", "fleet-view.go:shipslog"],
  ["agents", "fleet-view.go:tasks-page"],
];
const want =
  pagesArg > 0 ? new Set(String(process.argv[pagesArg + 1]).split(",")) : null;
const PAGES = ALL.filter(([p]) => !want || want.has(p));

let core: ReturnType<typeof startCore> | undefined;
let kid: ProofWindow | undefined;
async function openWindow(first: boolean) {
  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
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
      JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
    );
  }
  const opened = Date.now();
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t13-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(250);
  }
  note(`window answers after ${Date.now() - opened} ms`);
  return opened;
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1000);
  core?.stop();
}
async function round(name: string) {
  const opened = await openWindow(name === "1-first");
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(1000);
    const f = join(out, `${name}-${page}-1s.png`);
    const clock = new Date().toTimeString().slice(0, 8);
    note(
      `${name} ${page} shot at ${clock}.${String(Date.now() % 1000).padStart(3, "0")}`,
    );
    run(["shot", f]);
  }
  await sleep(4000);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(2500);
    run(["shot", join(out, `${name}-${page}-later.png`)]);
  }
  note(`errors: ${run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0]}`);
  await closeWindow();
  // The window writes shared.json when it quits.
  const s = sharedNow();
  for (const k of [
    "mp.dashRefresh",
    "mp.copyTrace",
    "mp.liveSeed",
    "mp.live",
    "mp.projBuilt",
    "fv.copyHome",
    "mp.decisions",
  ])
    note(`${name}: ${k} ${JSON.stringify(s[k])}`);
}

try {
  await round("1-first");
  await round("2-again");
} finally {
  await closeWindow().catch(() => {});
  writeFileSync(join(out, "log.txt"), `${log.join("\n")}\n`);
  note(`trees: ${tree} ${appHome}`);
}
