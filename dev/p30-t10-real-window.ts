// Task P30.SS1.SH1.T10 proof on the REAL fleet home: the real FleetView window (hidden, off screen, through
// dev/proof-window.ts) reads this machine's own fleet home, its real spacedocks and its real live store. Nothing is
// seeded and nothing is stopped. For the Dashboard, the Agent map, the Topology and the Agents explorer it saves a frame
// and writes down `fleetctl agent ls` beside what the window counted (the Map's own line, shared mp.mapSub).
//   bun dev/p30-t10-real-window.ts <out folder>      (run on the Mac)
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t10-real-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
if (process.platform !== "darwin") throw new Error("run this on the Mac");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const realHome = getFleetHome({});
const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};

type Row = { address?: string; name: string; status?: string };
const agentLs = () => {
  const r = spawnSync(process.execPath, [cli, "agent", "ls", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  const rows = (JSON.parse(r.stdout || "[]") as Row[]).filter(
    (x) => x.address && x.address !== "-",
  );
  return { rows, working: rows.filter((x) => x.status === "working").length };
};

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let appHome = "";
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};

async function openWindow(tag: string, view: Record<string, string>) {
  appHome = mkdtempSync(join(tmpdir(), `fh-t10r-${tag}-`));
  core = startCore(hc, realHome); // the real fleet home: its registry, its join.json, its secrets
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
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
    JSON.stringify({ "frame.welcomed": "finished", "mp.view": view }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t10r-${tag}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
}

try {
  for (const [tag, view] of [
    ["dashboard", { kind: "dashboard" }],
    ["map", { kind: "map" }],
    ["topology", { kind: "topology" }],
    ["agents", { kind: "templates" }],
  ] as const) {
    await openWindow(tag, view);
    await sleep(90_000);
    const ls = agentLs();
    note(
      `${tag}: fleetctl agent ls = ${ls.rows.length} running, ${ls.working} working; window live = ${JSON.stringify(shared("mp.live"))}; Map line = ${JSON.stringify(shared("mp.mapSub"))}`,
    );
    const f = join(out, `${tag}.png`);
    const r = run(["shot", f]);
    note(`frame: ${tag}.png ${r.status === 0 ? "" : r.stderr}`);
    await closeWindow();
  }
} finally {
  if (kid) await closeWindow();
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
}
