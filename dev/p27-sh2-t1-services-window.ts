// Task P27.SS1.SH2.T1 proof: Machines > Services in the real Herdr window, never shown, with a made-up fleet
// (dev/p27-sh2-t1-fleetctl.ts): a machine that can run a service, one whose Docker does not run and one that is away; since T3 also a group. It
// has a Herdr home, a terminal core and a fleet home of its own; no container and no real machine is touched.
//   bun dev/p27-sh2-t1-services-window.ts <out folder> <steps folder>       (Windows: its mouse is dev/hidden-input.ps1)
// It runs each <steps folder>/<n>.steps in turn (n from 1) and writes what came of it to <n>.done, until a line says `end`
// or five minutes pass with nothing to do. A line is one step:
//   do <command>      a command of the app, as `herdr-app do` takes it
//   shot <name>       the window's frame, to <out>/<name>.png
//   wait <ms>
//   look <layout>     fleet-view or fleet-view-lcars
//   anything else     goes to the mouse and keyboard: click, wheel, key, type
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.platform !== "win32")
  throw new Error("its mouse and keyboard are the Windows ones");
const out = resolve(process.argv[2] ?? "p27-sh2-t1-shots");
const steps = resolve(process.argv[3] ?? join(out, "steps"));
mkdirSync(out, { recursive: true });
mkdirSync(steps, { recursive: true });
// The pictures may show paths: the system's temporary folder has no user's name in its own.
const root = realpathSync(
  mkdtempSync(join(process.env.SystemRoot ?? "C:\\Windows", "Temp", "sv-")),
);
const appHome = mkdtempSync(join(tmpdir(), "fh-sv-"));
const fleetHome = join(root, "fh");
const input = join(root, "input");
mkdirSync(fleetHome);
mkdirSync(input);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const hc = spawnSync("where", ["hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, fleetHome);
const env = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  SERVICES_STATE: join(root, "machines.json"),
  SERVICES_STEP_MS: "700",
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const frame = (f = join(root, "scratch.png")) => run(["shot", f]);
/** A window nobody sees draws only when a frame is asked for. */
async function wait(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1000))
    frame();
}

let win: ProofWindow | undefined;
let handed = 0;
async function hand(line: string): Promise<string> {
  const n = ++handed;
  writeFileSync(join(input, `${n}.tmp`), `${line}\n`);
  renameSync(join(input, `${n}.tmp`), join(input, `${n}.in`));
  for (let i = 0; i < 200; i++, await sleep(60)) {
    const f = join(input, `${n}.out`);
    const said = existsSync(f) ? readFileSync(f, "utf8").trim() : "";
    if (said) return /^\d+x\d+$/.test(said) ? "" : said;
  }
  return "no answer from the input helper";
}

async function step(line: string): Promise<string> {
  const [op, ...more] = line.split(" ");
  const said = (r: ReturnType<typeof run>) =>
    r.status === 0 ? "" : `${r.stdout}${r.stderr}`.trim();
  if (op === "do") return said(run(["do", ...more]));
  if (op === "shot") {
    frame();
    return said(frame(join(out, `${more[0]}.png`)));
  }
  if (op === "wait") {
    await wait(Number(more[0]));
    return "";
  }
  if (op === "look")
    return said(run(["do", "layout.switch", "--name", more[0] as string]));
  const r = await hand(line);
  await wait(300);
  return r;
}

try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "mods", "fleet-view", "fleetctl.json"),
    JSON.stringify({
      command: process.execPath,
      args: [join(top, "dev", "p27-sh2-t1-fleetctl.ts")],
    }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1700, 1050] }),
  );
  const name = `fc-proof-sv-${process.pid}`;
  win = openProofWindow({ app, env, appHome, name });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 100) throw new Error("no window");
    await sleep(200);
  }
  const helper = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-desktop.ps1"),
      "start",
      name,
      "pwsh",
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-input.ps1"),
      String(win.pid),
      input,
    ],
    // No pipes: the helper would hold them open, and this would wait for it.
    { env, stdio: "ignore", windowsHide: true },
  );
  if (helper.status !== 0) throw new Error("the input helper did not start");
  console.log("ready");
  let idle = Date.now();
  for (let n = 1; Date.now() - idle < 300_000; ) {
    const f = join(steps, `${n}.steps`);
    if (!existsSync(f)) {
      await sleep(200);
      continue;
    }
    await sleep(100);
    const did: string[] = [];
    let end = false;
    for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line === "end") {
        end = true;
        break;
      }
      const r = await step(line);
      did.push(`${r ? "FAIL" : "ok  "} ${line}${r ? `: ${r}` : ""}`);
    }
    writeFileSync(join(steps, `${n}.done`), `${did.join("\n")}\n`);
    if (end) break;
    n++;
    idle = Date.now();
  }
  await hand("quit");
} finally {
  win?.close();
  core.stop();
  for (const d of [root, appHome])
    rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}
