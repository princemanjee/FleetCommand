// Task P30.SS1.SH1.T120 proof: the real Herdr window with this checkout's FleetView and fleetctl shows the Claude Code
// and Codex limits as the programs themselves say them. The window is hidden and has a fleet, a herdr-core and a Herdr
// home of its own; only the two programs' own sign-in on this machine is used, by the programs themselves.
// A window that cannot be seen reads no limits, so this one says it is seen ("mp.devSeen"). With --unseen it does not, and
// the script checks that it reads nothing in 40 s.
//   1. The window reads the limits by itself; at that moment `claude -p /usage` is asked, and both must say the same.
//   2. Pictures of the status bar. The Dashboard above it stays on its grey lines: a window with no live store joined
//      never ends that page's first refresh (so without this Task's change too). dev/p30-t64-slow-store-window.ts has a
//      made-up store and pictures the Dashboard (`--steps 6 --pages dashboard`).
//   3. The proof window never has the focus: for 75 s it reads nothing more. With --long the script waits for the reading
//      such a window makes by itself after 10 minutes, and pictures it.
// The pictures show this machine's own figures: they are not for the repository.
//   bun dev/p30-t120-limits-window.ts <out folder> [--long | --unseen]
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Limits } from "../src/limits.ts";
import { findProgram } from "../src/program-path.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t120-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const hc = findProgram("hc").path as string;
const claude = findProgram("claude").path as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const src = resolve(import.meta.dir, "..", "src");
const appHome = mkdtempSync(join(tmpdir(), "fh-p30t120-"));
const tree = mkdtempSync(join(tmpdir(), "fc-p30t120-"));
const repo = join(tree, "FleetCommand");
const home = join(repo, ".fleet", "home");
mkdirSync(home, { recursive: true });
const git = (...a: string[]) =>
  spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
    cwd: repo,
    encoding: "utf8",
  });
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "init");
const commission = spawnSync(
  process.execPath,
  [join(src, "cli.ts"), "commission", repo],
  { cwd: repo, encoding: "utf8", env: { ...process.env, FLEET_HOME: home } },
);
if (commission.status !== 0)
  throw new Error(`commission: ${commission.stderr}`);

const core = startCore(hc, home);
const env = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const unseen = process.argv.includes("--unseen");
const lines: string[] = [];
const note = (l: string) => {
  lines.push(l);
  console.log(l);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  note(`picture ${name}: ${r.status === 0 ? "saved" : r.stderr}`);
};
/** What the window holds: the values its status bar and Dashboard draw. */
const held = (): Limits | null => {
  try {
    return (
      JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
        "mp.limits"
      ] ?? null
    );
  } catch {
    return null;
  }
};
const until = async <T>(get: () => T | null, ms: number): Promise<T | null> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const v = get();
    if (v !== null) return v;
  }
  return null;
};

let pw: ProofWindow | undefined;
try {
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: src,
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: "fleet-view",
      ...(unseen ? {} : { "mp.devSeen": true }),
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30t120-${process.pid}`,
    show: showWindowFlag(),
  });
  if (
    (await until(() => (run(["status"]).status === 0 ? 1 : null), 60_000)) ===
    null
  )
    throw new Error("no window");
  run(["do", "layout.switch", "--name", "fleet-view"]);

  if (unseen) {
    const read = await until(held, 40_000);
    check(read === null, "a window that cannot be seen reads no limits");
  } else {
    const first = await until(held, 60_000);
    const usage = spawnSync(
      claude,
      ["-p", "/usage", "--safe-mode", "--no-session-persistence"],
      { cwd: tree, encoding: "utf8", input: "", timeout: 30_000 },
    ).stdout;
    const said = /Current week \(all models\): (\d+)% used/.exec(usage)?.[1];
    const c = first?.claude;
    const week = c?.ok ? c.seven_day : null;
    note(
      `window: Claude week ${week?.used}% used, ${week?.left}% left, taken ${c?.ok ? c.at : "-"}; /usage at ${new Date().toISOString()}: ${said}% used`,
    );
    check(
      said !== undefined && week != null && String(week.used) === said,
      "the window's figure is what /usage says at the same moment",
    );
    const x = first?.codex;
    note(`window: Codex ${x?.ok ? JSON.stringify(x) : `not read: ${x?.err}`}`);

    shot("status-bar");

    const t0 = c?.ok ? c.at : null;
    const newer = (ms: number) =>
      until(() => {
        const n = held()?.claude;
        return n?.ok && n.at !== t0 ? n.at : null;
      }, ms);
    const soon = await newer(75_000);
    check(
      soon === null,
      `without the focus the window reads nothing more for 75 s: ${soon ?? "none"}`,
    );
    if (process.argv.includes("--long")) {
      const at = await newer(10 * 60_000);
      check(
        at !== null,
        `without the focus a newer reading came by itself: ${t0}, then ${at ?? "none"}`,
      );
      shot("status-bar-a-reading-later");
    }
  }
} finally {
  writeFileSync(join(out, "checks.txt"), `${lines.join("\n")}\n`);
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed === 0 ? 0 : 1);
