// Task P22.SS1.SH1.T2 proof: the real Herdr window with this checkout's FleetView and fleetctl on the real fleet,
// showing a Task's Changes tab: the tiers (a large file loaded on a click, a too-large and a binary file only named),
// then the file tree and the file view. The window has a Herdr home and a private herdr-core of its own, so the
// owner's window and core are never touched. On the Mac it is placed off every screen; frames come from `herdr-app shot`.
//   bun dev/p22-changes-window.ts <out folder> --spacedock <name> --task <id> --big <path> --huge <path> --binary <path> --read <path> [--wait <s>]
// The three paths name files in the Task's berth (its large, too-large and binary change); --read is any file there.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string => {
  const i = args.indexOf(`--${n}`);
  const v = i >= 0 ? args[i + 1] : undefined;
  if (v === undefined) throw new Error(`--${n} is required`);
  return v;
};
const out = resolve(args[0] ?? "p22-shots");
mkdirSync(out, { recursive: true });
const wait = Number(args.includes("--wait") ? flag("wait") : "20") * 1000;
const sd = flag("spacedock");
const task = flag("task");
const big = flag("big");
const huge = flag("huge");
const binary = flag("binary");
const read = flag("read");

const { getFleetHome } = await import("../src/fleet-home.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-p22-"));
const core = startCore(hc, getFleetHome());
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const go = (op: string, arg = "") =>
  run(["do", `fleet-view.changes:${sd}|${task}|${op}${arg ? `|${arg}` : ""}`]);
let kid: ReturnType<typeof spawn> | undefined;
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
  // The window's own log goes beside the frames: a draw that threw is named there.
  const log = openSync(join(out, "window.log"), "w");
  kid = spawn(app, [], { env, stdio: ["ignore", log, log], detached: true });
  kid.unref();
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  go("open");
  await sleep(wait);
  shot("1-changes-tiers"); // the list at once; auto files read, large / too large / binary named
  go("pick", big);
  await sleep(2000);
  shot("2-large-file-on-demand"); // a large file: its count and a Load diff button
  go("load", big);
  await sleep(wait / 2);
  shot("3-large-file-loaded");
  go("pick", huge);
  await sleep(2000);
  shot("4-too-large-named");
  go("pick", binary);
  await sleep(2000);
  shot("5-binary-named");
  go("files");
  await sleep(wait / 2);
  shot("6-file-tree");
  go("dir", "agents");
  await sleep(wait / 3);
  shot("6b-folder-opened");
  go("file", read);
  await sleep(wait / 2);
  shot("7-file-view");
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
