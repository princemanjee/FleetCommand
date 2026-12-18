// Task P10.SS1.SH1.T132: the chat in the real Herdr window, on a desktop of its own (never on the owner's screen),
// with a Herdr home, a private core and a fleet home of its own. The project is a throwaway copy whose ledger is a copy
// of a real one (the PC's FleetCommand ledger, 1.1 MB on 18 Dec), placed outside the home folder as the PC's
// spacedocks are, so the app reads it as it reads the PC's.
//
//   bun dev/t132-chat-window.ts <out> --ledger <events.jsonl to copy> --where <folder outside the home> [--mod <fleet-view folder>] [--say <text>]
//
// Frames: the team chat, the First Mate conversation, then (with --say) a line sent through the First Mate pill to a
// stand-in First Mate terminal (dev/t132-fake-first-mate.ts) and the conversation after the window is started again.
// The run log lists the copy's chat messages before and after.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t132-shots");
const ledger = flag("ledger");
const where = flag("where");
if (!ledger || !where) throw new Error("--ledger and --where are needed");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft132-"));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { commission } = await import("../src/commission.ts");
const { withClient } = await import("../src/sector.ts");

// The throwaway copy: a new repository outside the home folder, with the real ledger copied in.
const repo = resolve(where, `t132-${process.pid}`, "FleetCommand");
mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q", repo]);
// Inside this task copy (an agent writes nowhere else): commissioned as nested on purpose, no agent runs there.
await commission(repo, { allowNested: true });
const copyLedger = join(repo, ".fleet", "ledger", "events.jsonl");
copyFileSync(ledger, copyLedger);

const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh132-"));
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const messages = () =>
  readFileSync(copyLedger, "utf8")
    .split("\n")
    .filter((l) => l.includes('"message.say"'))
    .map((l) => JSON.parse(l));
const desk = `fc-proof-t132-${process.pid}`;
const shell =
  spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0
    ? "pwsh"
    : "powershell";
let pid: number | undefined;
let kid: ReturnType<typeof spawn> | undefined;
const openWindow = async () => {
  if (process.platform === "win32") {
    const r = spawnSync(
      shell,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "start",
        desk,
        app,
      ],
      { env, encoding: "utf8", windowsHide: true },
    );
    if (r.status !== 0)
      throw new Error(`hidden desktop: ${r.error?.message ?? r.stderr}`);
    pid = Number(r.stdout.trim());
    say(`window pid ${pid} on the hidden desktop ${desk}`);
  } else {
    kid = spawn(app, [], { env, stdio: "ignore", detached: true });
    kid.unref();
  }
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(6000);
  run(["do", "fleet-view.go:project:FleetCommand@overview"]);
  await sleep(30000);
};
const closeWindow = async () => {
  run(["do", "app.quit"]);
  await sleep(2000);
  try {
    if (pid) process.kill(pid);
  } catch {}
  pid = undefined;
};
try {
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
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
  // --mod: draw with another FleetView (main's, to see the window before the fix).
  const mod = flag("mod");
  if (mod) {
    rmSync(join(appHome, "mods", "fleet-view"), {
      recursive: true,
      force: true,
    });
    cpSync(mod, join(appHome, "mods", "fleet-view"), { recursive: true });
    say(`FleetView from ${mod}`);
  }
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
  const before = messages();
  say(
    `the copy's ledger: ${readFileSync(copyLedger).length} bytes, ${before.length} chat messages, newest ${before.at(-1)?.ts}`,
  );
  // A stand-in First Mate in the private core, where the window looks for one (role label, name first-mate).
  if (flag("say")) {
    await withClient(
      { out: say, err: say },
      false,
      async (client) => {
        await client.call("terminal.run", {
          argv: [
            process.execPath,
            resolve(import.meta.dir, "t132-fake-first-mate.ts"),
          ],
          name: "first-mate",
          labels: { "fleet.role": "first-mate" },
          no_parent: true,
        });
        return 0;
      },
      "terminal.run",
    );
  }
  await openWindow();
  await sleep(30000);
  shot("1-team-chat");
  run(["do", "fleet-view.chat-pick:first-mate"]);
  await sleep(5000);
  shot("2-first-mate-messages");
  run(["do", "fleet-view.chat-pick:all"]);
  const text = flag("say");
  if (text) {
    run(["do", `fleet-view.first-mate-say:${text}`]);
    for (const n of [1, 2, 3]) {
      await sleep(8000);
      shot(`3-first-mate-pill-after-${n * 8}s`);
    }
    await sleep(10000);
    const after = messages().slice(before.length);
    say(`written to the ledger by the window: ${after.length}`);
    for (const m of after)
      say(
        `  ${m.ts} ${m.data?.from} -> ${m.data?.to} [${m.data?.delivered ?? ""}] ${m.data?.text}`,
      );
    // The window is started again: what it shows now comes from the ledger only.
    await closeWindow();
    await openWindow();
    await sleep(15000);
    run(["do", "fleet-view.chat-pick:first-mate"]);
    await sleep(5000);
    shot("4-after-window-restart");
  }
  say(`\nwindow status: ${run(["status"]).stdout.slice(0, 1500)}`);
} finally {
  await closeWindow();
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  if (process.platform === "win32")
    spawnSync(
      shell,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "stop",
        desk,
      ],
      {
        windowsHide: true,
      },
    );
  core.stop();
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
}
