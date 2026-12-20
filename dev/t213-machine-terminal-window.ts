// Task P10.SS1.SH1.T213 proof: a machine page's Terminal (Machines > <machine> > Editor > Terminal) takes typing.
// The real Herdr window with this checkout's FleetView, on a Herdr home, a herdr-core and a fleet home of its own,
// hidden (dev/proof-window.ts). It opens the machine's terminal the way the Terminal button does (palette
// "machine-term:<machine>"), then types into whatever has the keyboard (terminal.send_key with no terminal named,
// the same connection as a person's typing): `echo hi` and Enter, then `sleep 30`, Enter and Ctrl+C. It reads the
// shell's screen with hc after each and saves a frame.
//   bun dev/t213-machine-terminal-window.ts <out folder> [--machine <name>] [--wait <s>] [--show-window]
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t213-shots");
mkdirSync(out, { recursive: true });
const wait =
  Number(flag("wait") ?? (process.platform === "win32" ? "20" : "8")) * 1000;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const which = (p: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [p] : ["-c", `command -v ${p}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const fleetHome = mkdtempSync(join(tmpdir(), "fh-t213-fleet-"));
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-t213-"));
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const hcRun = (a: string[]) =>
  spawnSync(hc, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = async (name: string) => {
  run(["shot", join(out, `.${name}-warm.png`)]);
  await sleep(400);
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
  rmSync(join(out, `.${name}-warm.png`), { force: true });
};
const key = (k: string) => {
  // One JSON object, so a digit stays a string.
  const r = run(["do", "terminal.send_key", JSON.stringify({ keys: k })]);
  if (r.status !== 0) console.log(`send_key ${k}: ${r.stdout}${r.stderr}`);
  return r.status === 0;
};
const type = (s: string) => {
  for (const ch of s) if (!key(ch === " " ? "space" : ch)) return false;
  return true;
};
// This machine's key in the private fleet, as the Machines page names it (`fleetctl sector here`).
const hereName = (): string => {
  const r = spawnSync(
    process.execPath,
    [
      resolve(import.meta.dir, "..", "src", "cli.ts"),
      "sector",
      "here",
      "--json",
    ],
    { env, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  try {
    return String(JSON.parse(r.stdout).name);
  } catch {
    return hostname();
  }
};
const machine = flag("machine") ?? hereName();
console.log(`machine: ${machine}`);
const shellName =
  `vm-${machine.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}`.slice(0, 32);
const screen = () => hcRun(["read", shellName, "--lines", "12"]).stdout;

const desk = `fc-proof-t213-${process.pid}`;
let win: ProofWindow | undefined;
let failed = false;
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
    JSON.stringify({
      state: "windowed",
      bounds:
        process.platform === "win32"
          ? [0, 0, 1600, 1000]
          : [30000, 30000, 1600, 1000],
    }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: desk,
    show: showWindowFlag(),
  });
  console.log(`window opened ${win.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  // --layout fleet-view-lcars: the LCARS look the owner uses on the PC.
  run(["do", "layout.switch", "--name", flag("layout") ?? "fleet-view"]);
  // The machine list (this machine's row comes with the fleet-wide refresh) is read before the page opens.
  await sleep(15000);

  run(["do", `fleet-view.machine-term:${machine}`]);
  await sleep(wait);
  await shot("1-terminal-open");
  console.log(`status: ${run(["status"]).stdout}`);
  console.log(`terminals: ${hcRun(["ls"]).stdout}`);

  type("echo hi-t213");
  key("enter");
  await sleep(1500);
  await shot("2-echo-hi");
  const s1 = screen();
  console.log(`screen after echo:\n${s1}`);
  const echoed = /^hi-t213\s*$/m.test(s1);
  console.log(`echo reached the shell: ${echoed}`);

  type("sleep 30");
  key("enter");
  await sleep(1000);
  key("ctrl-c");
  await sleep(800);
  type("echo after-ctrl-c");
  key("enter");
  await sleep(1500);
  await shot("3-ctrl-c");
  const s2 = screen();
  console.log(`screen after Ctrl+C:\n${s2}`);
  const stopped = /^after-ctrl-c\s*$/m.test(s2);
  console.log(`Ctrl+C stopped sleep: ${stopped}`);
  failed = !(echoed && stopped);
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(fleetHome, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failed ? "FAIL" : "PASS");
process.exit(failed ? 1 : 0);
