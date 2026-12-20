// Task P10.SS1.SH1.T213 proof: a machine's terminal in FleetView takes typing, here and on another machine.
// The real Herdr window with this checkout's FleetView and fleetctl, on a Herdr home, a herdr-core and a fleet home
// of its own, hidden (dev/proof-window.ts). Two places show a machine's terminal:
//   A. Machines > <machine> > Editor > Terminal (palette "machine-term:<machine>", as the Terminal button does):
//      a Herdr terminal in the page. Typed into with terminal.send_key and no terminal named: whatever has the
//      keyboard gets the key, over the same connection as a person's typing.
//   B. The terminal view FleetView opens for a terminal this window has no pane for (another machine's, a headless
//      agent's: overlay role "termpeek", palette "peek:<address>"). Typed into with "peek-type:<keys>", which goes
//      through the view's own key handler, as keys pressed in it do.
// Each step types `echo hi-t213` and Enter, then `sleep 30`, Enter and Ctrl+C, then pastes a line, reads the
// terminal's screen with hc after each and saves a frame. With --remote <ssh target> the other machine is added to
// the private core under its own hc session (--remote-session, default fcproof; "default" for a Windows machine), A
// and B run there too, and everything started there is removed at the end.
//   bun dev/t213-machine-terminal-window.ts <out folder> [--machine <name>] [--remote <user@host>]
//     [--remote-name <name>] [--remote-session <s>] [--layout fleet-view-lcars] [--wait <s>] [--show-window]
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
const hcRun = (a: string[], timeout = 30_000) =>
  spawnSync(hc, a, { env, encoding: "utf8", timeout, windowsHide: true });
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
const sendKeys = (s: string) => {
  for (const ch of s) if (!key(ch === " " ? "space" : ch)) return false;
  return true;
};
const peekType = (s: string) => run(["do", `fleet-view.peek-type:${s}`]);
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
const remote = flag("remote");
const remoteName = flag("remote-name") ?? "t213-remote";
// A Windows machine reached over ssh runs commands in cmd, which takes no session prefix: --remote-session
// default uses its own core, for the proof's throwaway shells only.
const remoteSession = flag("remote-session") ?? "fcproof";
const privateRemote = remoteSession !== "default";
let remoteShellFree = false;
const slug = (m: string) =>
  `vm-${m.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}`.slice(0, 32);
const read = (addr: string) => hcRun(["read", addr, "--lines", "14"]).stdout;
const lineIs = (text: string, s: string) =>
  new RegExp(`^${s}\\s*$`, "m").test(text);
const results: Array<[string, boolean]> = [];
const check = (name: string, ok: boolean) => {
  results.push([name, ok]);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
};

// The three checks every terminal gets: echo, Ctrl+C on a sleep, a pasted line (B only: send_key has no paste).
async function typeChecks(
  tag: string,
  where: string,
  addr: string,
  typeText: (s: string) => void,
  enter: () => void,
  ctrlC: () => void,
  paste: ((s: string) => void) | null,
) {
  typeText("echo hi-t213");
  await sleep(800);
  await shot(`${tag}-2-typed-before-enter`);
  enter();
  await sleep(3000);
  await shot(`${tag}-3-echo-hi`);
  const s1 = read(addr);
  console.log(`${where} screen after echo:\n${s1}`);
  check(`${where}: echo hi reached the shell`, lineIs(s1, "hi-t213"));
  typeText("sleep 30");
  enter();
  await sleep(2000);
  ctrlC();
  await sleep(1500);
  typeText("echo after-ctrl-c");
  enter();
  await sleep(3000);
  await shot(`${tag}-4-ctrl-c`);
  const s2 = read(addr);
  console.log(`${where} screen after Ctrl+C:\n${s2}`);
  check(`${where}: Ctrl+C stopped sleep`, lineIs(s2, "after-ctrl-c"));
  if (paste) {
    paste("echo pasted-t213\n");
    await sleep(3000);
    await shot(`${tag}-5-paste`);
    const s3 = read(addr);
    check(`${where}: a pasted line ran`, lineIs(s3, "pasted-t213"));
  }
}

const desk = `fc-proof-t213-${process.pid}`;
let win: ProofWindow | undefined;
const started: string[] = [];
let remoteAdded = false;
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
  if (remote) {
    const r = hcRun(
      [
        "machine",
        "add",
        remote,
        "--name",
        remoteName,
        ...(privateRemote ? ["--session", remoteSession] : []),
        "--json",
      ],
      120_000,
    );
    console.log(`machine add ${remoteName}: ${r.stdout}${r.stderr}`);
    remoteAdded = r.status === 0;
    // The Editor's shell there is vm-<machine>; a live one of that name would be reused, so the proof stops here
    // rather than type into a shell it did not start.
    const had = hcRun(["get", `${remoteName}/${slug(remoteName)}`, "--json"]);
    const live = (() => {
      try {
        return JSON.parse(had.stdout).state === "live";
      } catch {
        return false;
      }
    })();
    // A finished one of that name (an earlier run's) is removed; a live one is not touched.
    if (had.status === 0 && !live)
      hcRun(["rm", `${remoteName}/${slug(remoteName)}`]);
    remoteShellFree = !live;
    if (remoteAdded && !remoteShellFree)
      throw new Error(
        `${remoteName} already has a terminal named ${slug(remoteName)}; not typing into it`,
      );
  }
  console.log(`machine: ${machine}${remote ? `, remote: ${remoteName}` : ""}`);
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

  // A. Machines > <machine> > Editor > Terminal, here and on the other machine.
  for (const [tag, m] of [
    ["a-here", machine],
    ...(remoteAdded ? [["a-remote", remoteName]] : []),
  ] as Array<[string, string]>) {
    run(["do", `fleet-view.machine-term:${m}`]);
    await sleep(wait);
    await shot(`${tag}-1-open`);
    const st = JSON.parse(run(["status"]).stdout || "{}");
    console.log(`${m}: focused pane ${st.focused_pane}`);
    check(
      `${m} Editor > Terminal: the keyboard is on its shell`,
      st.focused_pane === "mp-ed-term",
    );
    // The shell under the editor is named vm-<machine>; on the other machine it is read there.
    const addr = m === machine ? slug(m) : `${remoteName}/${slug(m)}`;
    console.log(
      `${m}: shell ${addr}: ${hcRun(["get", addr, "--json"]).stdout}`,
    );
    await typeChecks(
      tag,
      `${m} Editor > Terminal`,
      addr,
      (s) => sendKeys(s),
      () => key("enter"),
      () => key("ctrl-c"),
      null,
    );
  }
  run(["do", "layout.select", "--stack", "mp-center", "--child", "mp-view"]);

  // B. The terminal view for a terminal this window has no pane for, here and on the other machine.
  const shellArgv =
    process.platform === "win32" ? ["--", "powershell", "-NoLogo"] : [];
  for (const [tag, on] of [
    ["b-here", null],
    ...(remoteAdded ? [["b-remote", remoteName]] : []),
  ] as Array<[string, string | null]>) {
    const made = hcRun([
      "run",
      "--bg",
      "--json",
      "--no-parent",
      "--outlive-parent",
      "--name",
      `t213-${tag}`,
      ...(on ? ["--on", on] : shellArgv),
    ]);
    const local = JSON.parse(made.stdout || "{}").address as string;
    if (!local) {
      check(`${tag}: a shell to type into started`, false);
      console.log(made.stderr);
      continue;
    }
    const addr = on && !local.includes("/") ? `${on}/${local}` : local;
    started.push(addr);
    console.log(`${tag}: shell ${addr}`);
    await sleep(2000);
    run(["do", `fleet-view.peek:${addr}`]);
    await sleep(wait);
    await shot(`${tag}-1-open`);
    await typeChecks(
      tag,
      `terminal view of ${addr}`,
      addr,
      (s) => peekType(s),
      () => peekType("{enter}"),
      () => peekType("{ctrl-c}"),
      (s) => peekType(`{paste:${s.replace(/\n/g, "")}}{enter}`),
    );
    run(["do", "overlay.close"]);
    await sleep(1000);
  }
} finally {
  // What this proof started is killed and removed (a killed terminal stays listed as finished until removed).
  const gone = (a: string) => {
    hcRun(["kill", a]);
    hcRun(["rm", a]);
  };
  for (const a of started) gone(a);
  if (remoteAdded) {
    // There, only the Editor's shell (its name was checked free before) and the proof's shells go.
    if (remoteShellFree) gone(`${remoteName}/${slug(remoteName)}`);
    // A private session there (a Unix machine) is stopped by its name; the machine's own core is never stopped.
    if (privateRemote)
      console.log(
        `remote session stop: ${hcRun(["exec", "--on", remoteName, "--", "sh", "-c", `HC_SESSION=${remoteSession} hc server stop`]).stdout.trim()}`,
      );
    hcRun(["machine", "rm", remoteName]);
  }
  run(["do", "app.quit"]);
  await sleep(1500);
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(fleetHome, { recursive: true, force: true, maxRetries: 5 });
}
const failed = results.length === 0 || results.some(([, ok]) => !ok);
console.log(failed ? "FAIL" : "PASS");
process.exit(failed ? 1 : 0);
