// Task P10.SS1.SH1.T78 proof: the real Herdr window, on a Herdr home, a private core and a fleet home of its own (the
// window and core in use are never reached), with this checkout's FleetView. A scratch spacedock holds two messages to
// the Fleet Admiral: one of 600+ characters (the owner's case) and one of several thousand (to show the scroll). The
// Mailbox is shown, then each message is opened as a click on its row opens it (`mailbox-open:<words>`), and window
// frames are saved in <out>. With --before, the Mailbox and palette files of <ref> (default main) replace this
// checkout's after the install, so the same scene shows the old drawing.
//   bun dev/t78-mailbox-window.ts <out folder> [--before [<ref>]]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "t78-shots");
const bi = args.indexOf("--before");
const before =
  bi >= 0
    ? args[bi + 1] && !args[bi + 1]?.startsWith("--")
      ? (args[bi + 1] as string)
      : "main"
    : null;
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft78-"));
const fleetHome = join(root, "fh");
const proj = join(root, "MailDemo");
process.env.FLEET_HOME = fleetHome;
mkdirSync(fleetHome, { recursive: true });
mkdirSync(proj, { recursive: true });

const { commission } = await import("../src/commission.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { appendEvent } = await import("../src/ledger.ts");
const { holdForOwner } = await import("../src/owner-wait.ts");

const MEDIUM =
  "Fleet Admiral, the deploy to staging finished, but the smoke tests on the payments API failed twice with a timeout on the card-authorisation call (30 s each, the provider's status page shows no incident). " +
  "I have not rolled back: the rest of the release (search, the new order history page and the email templates) passed every check, and a rollback takes about 25 minutes of downtime on staging. " +
  "Options: 1) roll back now and investigate offline, 2) keep it and raise the client timeout to 60 s while I trace the call, 3) keep it as is and retry the tests in an hour. I recommend option 2. MEDIUM-END";
const LONG =
  Array.from(
    { length: Number(process.env.T78_PARTS ?? 14) },
    (_, i) =>
      `Part ${i + 1}: the nightly report found that the build cache on the PC was rebuilt from scratch again, which costs about nine minutes per run; the cause is a lockfile written with Windows line endings by one agent and Unix line endings by another, so the hash differs on every machine.`,
  ).join("\n") + "\nLONG-END";
console.log(
  `medium message: ${MEDIUM.length} characters; long message: ${LONG.length} characters`,
);

spawnSync("git", ["init", "-q", proj]);
spawnSync("git", ["-C", proj, "commit", "-q", "--allow-empty", "-m", "start"]);
commission(proj);
for (const text of [LONG, MEDIUM])
  await appendEvent(proj, {
    kind: "message.say",
    actor: "first-mate",
    data: { from: "first-mate", to: "admiral", text },
  });

const hc = spawnSync(
  process.platform === "win32" ? "where" : "sh",
  process.platform === "win32" ? ["hc"] : ["-c", "command -v hc"],
  {
    encoding: "utf8",
  },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh78-"));
await holdForOwner(
  "T78 proof: opens a private Herdr window to screenshot the Mailbox",
);
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const tag = before ? "before" : "after";
const shot = (name: string) => {
  const f = join(out, `${tag}-${name}.png`);
  run(["shot", f]);
  console.log(`frame: ${f}`);
};
// Task P10.SS1.SH1.T171: the window never shows on the owner's desktop (dev/proof-window.ts). The real-mouse step
// (--mouse) needs a window on the desktop, so it runs only with --show-window, given after the owner said yes.
let win: ProofWindow | undefined;
try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  if (before) {
    for (const f of ["mailbox.js", "palette.js"]) {
      const to = join(appHome, "mods", "fleet-view", f);
      if (!existsSync(to)) throw new Error(`not installed: ${to}`);
      const old = spawnSync("git", ["show", `${before}:mods/fleet-view/${f}`], {
        encoding: "utf8",
        maxBuffer: 1 << 26,
      });
      if (old.status !== 0) throw new Error(old.stderr);
      writeFileSync(to, old.stdout);
    }
    console.log(`Mailbox drawn by ${before}'s mailbox.js`);
  }
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t78-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  // T78_ZOOM=reset|in|out: the zoom the frames are taken at (the PC's own window runs at 1.9).
  if (process.env.T78_ZOOM)
    for (const z of process.env.T78_ZOOM.split(","))
      run(["do", `app.zoom_${z}`]);
  run(["do", "fleet-view.go:mailbox"]);
  await sleep(8000);
  shot("1-list");
  if (!before) {
    run(["do", "fleet-view.mailbox-open:MEDIUM-END"]);
    await sleep(4000);
    shot("2-medium-open");
    run(["do", "fleet-view.mailbox-open:LONG-END"]);
    await sleep(4000);
    shot("3-long-open");
    // Windows, --mouse: the real mouse wheel over the long message (dev/t78-mouse.ps1) scrolls it inside its box.
    // Nothing else is clicked or typed, and the clipboard is not touched: this runs on a desktop the owner may be using.
    if (args.includes("--mouse") && win?.how !== "shown")
      console.log(
        "--mouse skipped: it needs the window on the desktop; ask the owner, then add --show-window",
      );
    if (
      process.platform === "win32" &&
      args.includes("--mouse") &&
      win?.how === "shown" &&
      win.pid
    ) {
      // Several short bursts with pauses, as a hand on a wheel or trackpad gives them (T78_BURSTS, default 4).
      const bursts = Number(process.env.T78_BURSTS ?? 4);
      for (let b = 1; b <= bursts; b++) {
        const r = spawnSync(
          "pwsh",
          [
            "-NoProfile",
            "-File",
            resolve(import.meta.dir, "t78-mouse.ps1"),
            String(win.pid),
            "wheel",
            "600",
            "450",
            process.env.T78_NOTCHES ?? "-8",
          ],
          { encoding: "utf8", windowsHide: true },
        );
        console.log((r.stdout + r.stderr).trim());
        await sleep(3000); // the frame is saved as last drawn: wait for the next draw
        shot(`4-long-scrolled-${b}`);
      }
    }
  }
  const st = run(["status"]).stdout;
  console.log(`\nwindow status: ${st.slice(0, 2000)}`);
} finally {
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  console.log(`scratch kept: ${root}`);
}
