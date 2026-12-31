// The one way a proof or a UI test opens a real Herdr window (task P10.SS1.SH1.T171). The owner, 19 Dec 2026:
// "instead of running a bunch of temrinal windows that disrtupt my usingf the deskop, maybe open them headless".
// Nothing a proof opens appears on the owner's screen or takes focus:
//
//   Windows  a desktop of its own that is never shown (dev/hidden-desktop.ps1).
//   macOS    a new instance never brought to the front (`open -n -g -j`), with dev/proof-window-helper.m loaded into it
//            alone: its windows have no opacity and take no click, and it is in no Dock; `herdr-app shot` still draws
//            its frame. Without the helper Herdr puts the window on the screen, so such a window is ended at once.
//   Linux    a virtual display (`xvfb-run -a`); with none installed the proof refuses rather than show a window.
//
// A worker that must show a window asks first; once the owner said yes it passes `show: true` (a dev script's
// `--show-window`), which starts the program in the open as before. test/proof-windows-hidden.test.ts fails when
// a dev script or test starts herdr-app's window any other way.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** In a hidden Mac window's environment: which window it is, so that it is never taken for another. */
export const WINDOW_MARK = "HERDR_PROOF_WINDOW";

export interface ProofWindowOptions {
  /** The herdr-app program. */
  app: string;
  /** The window's environment: HERDR_APP_HOME, the private core's session, FLEET_HOME. */
  env: Record<string, string | undefined>;
  /** A short name, unique per run: the Windows hidden desktop's name. */
  name: string;
  /** The window's home (HERDR_APP_HOME); its window.json is set to a place off every screen. */
  appHome?: string;
  /** Show the window on the owner's screen. Only after the owner said yes. */
  show?: boolean;
  /** The window's output (stdout and stderr) goes to this file: a shown window's, and a hidden one's on a Mac. */
  log?: string;
  /** Tests: the platform and the program runner. */
  platform?: NodeJS.Platform;
  spawnSync?: typeof spawnSync;
  spawn?: typeof spawn;
  /** Tests: the helper of a hidden Mac window, and whether it says that it is in. */
  helper?: { file: string; isIn: (said: string) => boolean };
}

export interface ProofWindow {
  /** How it was opened: `hidden-desktop`, `hidden-app`, `virtual-display` or `shown`. */
  how: "hidden-desktop" | "hidden-app" | "virtual-display" | "shown";
  /** The window's process id, when known. */
  pid?: number;
  /** Quit the window (`herdr-app do app.quit`), end the process if it stays, close the hidden desktop. */
  close: () => void;
}

/** Whether a proof may show its window: `--show-window` on the command line, given after the owner said yes. */
export function showWindowFlag(argv: string[] = process.argv): boolean {
  return argv.includes("--show-window");
}

/**
 * Where window.json puts the window: off every screen on a Mac, the hidden desktop's corner on Windows. The size is
 * the one the proof chose (its own window.json), else 2000 by 1300.
 */
export function offScreenBounds(
  platform: NodeJS.Platform,
  size: [number, number] = [2000, 1300],
): number[] {
  return platform === "win32" ? [0, 0, ...size] : [-6000, -4000, ...size];
}

/** The .app bundle around a macOS program inside it (`.../Herdr.app/Contents/MacOS/herdr-app`), else undefined. */
export function macBundleOf(program: string): string | undefined {
  let real = program;
  try {
    real = realpathSync(program);
  } catch {}
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(real);
  return m?.[1];
}

/** The `open` arguments that start a second, hidden instance of a Mac app with the window's own environment. */
export function macOpenArgs(
  bundle: string,
  env: Record<string, string | undefined>,
  log?: string,
): string[] {
  // LaunchServices does not pass this program's environment, so the window's own variables go by --env.
  const keep = Object.entries(env).filter(
    ([k, v]) =>
      typeof v === "string" &&
      /^(HERDR_|HC_|FLEET_|XDG_STATE_HOME$|PATH$|HOME$|DYLD_INSERT_LIBRARIES$)/.test(
        k,
      ),
  ) as [string, string][];
  return [
    "-n",
    "-g",
    "-j",
    "-a",
    bundle,
    // The window's own output, where a draw the runtime cut off is named (task P30.SS2.SH1.T1).
    ...(log === undefined ? [] : ["--stdout", log, "--stderr", log]),
    ...keep.flatMap(([k, v]) => ["--env", `${k}=${v}`]),
  ];
}

/**
 * dev/proof-window-helper.m as a library, made once for each state of its text, in a folder of the system's temp
 * folder. Throws where it cannot be made: without it the window would be on the owner's screen.
 */
export function macHelper(run: typeof spawnSync = spawnSync): string {
  const source = resolve(import.meta.dir, "proof-window-helper.m");
  const of = createHash("sha256").update(readFileSync(source)).digest("hex");
  const dir = join(tmpdir(), "fleetctl-proof-window");
  const file = join(dir, `helper-${of.slice(0, 16)}-${process.arch}.dylib`);
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  // Windows side by side may make it at once: each its own, and the last one put in place is as good as the first.
  const mine = `${file}.${randomUUID()}`;
  const r = run(
    "clang",
    ["-dynamiclib", "-framework", "AppKit", "-o", mine, source],
    { encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );
  if (r.status !== 0)
    throw new Error(
      `the helper that keeps a proof's window off the screen could not be made with clang (xcode-select --install has it): ${r.error?.message ?? r.stderr}`,
    );
  renameSync(mine, file);
  return file;
}

const saidIn = (said: string): boolean => {
  try {
    return readFileSync(said, "utf8") === "in";
  } catch {
    return false;
  }
};

function pidsOf(program: string, run: typeof spawnSync): Set<number> {
  const r = run("ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
  const out = new Set<number>();
  for (const line of String(r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (
      m &&
      (m[2] === program || m[2]?.endsWith(`/${program.split("/").pop()}`))
    )
      out.add(Number(m[1]));
  }
  return out;
}

function placeOffScreen(appHome: string, platform: NodeJS.Platform): void {
  mkdirSync(appHome, { recursive: true });
  const file = join(appHome, "window.json");
  let saved: Record<string, unknown> = {};
  try {
    saved = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
      : {};
  } catch {}
  const b = saved.bounds;
  const size: [number, number] | undefined =
    Array.isArray(b) && typeof b[2] === "number" && typeof b[3] === "number"
      ? [b[2], b[3]]
      : undefined;
  writeFileSync(
    file,
    JSON.stringify({
      ...saved,
      state: "windowed",
      bounds: offScreenBounds(platform, size),
    }),
  );
}

/**
 * Open a herdr-app window for a proof without it appearing on the owner's screen or taking focus. Returns once the
 * program is started; wait for `herdr-app status` yourself. Throws when no hidden way exists here and `show` is
 * not set.
 */
export function openProofWindow(o: ProofWindowOptions): ProofWindow {
  const platform = o.platform ?? process.platform;
  const run = o.spawnSync ?? spawnSync;
  const start = o.spawn ?? spawn;
  const env = o.env;
  if (o.appHome !== undefined && !o.show) placeOffScreen(o.appHome, platform);
  const quit = () => {
    try {
      run(o.app, ["do", "app.quit"], {
        env,
        windowsHide: true,
        timeout: 10_000,
      });
    } catch {}
  };
  const end = (pid: number | undefined) => {
    if (pid === undefined) return;
    try {
      process.kill(pid, 0);
      process.kill(pid);
    } catch {}
  };

  if (o.show) {
    const fd = o.log ? openSync(o.log, "a") : undefined;
    const kid = start(o.app, [], {
      env,
      stdio: fd === undefined ? "ignore" : ["ignore", fd, fd],
      detached: true,
    });
    if (fd !== undefined) closeSync(fd);
    kid.unref();
    return {
      how: "shown",
      ...(kid.pid === undefined ? {} : { pid: kid.pid }),
      close: () => {
        quit();
        end(kid.pid);
      },
    };
  }

  if (platform === "win32") {
    // PowerShell 7 where it is installed, else the Windows PowerShell every Windows has (the ROG has no pwsh).
    const shell =
      run("pwsh", ["-NoProfile", "-Command", "exit 0"], { windowsHide: true })
        .status === 0
        ? "pwsh"
        : "powershell";
    const script = resolve(import.meta.dir, "hidden-desktop.ps1");
    const r = run(
      shell,
      ["-NoProfile", "-File", script, "start", o.name, o.app],
      {
        env,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    if (r.status !== 0)
      throw new Error(`hidden desktop: ${r.error?.message ?? r.stderr}`);
    const pid = Number(String(r.stdout).trim());
    return {
      how: "hidden-desktop",
      pid,
      close: () => {
        quit();
        end(pid);
        run(shell, ["-NoProfile", "-File", script, "stop", o.name], {
          windowsHide: true,
        });
      },
    };
  }

  if (platform === "darwin") {
    const bundle = macBundleOf(o.app);
    if (bundle === undefined)
      throw new Error(
        `${o.app} is not inside an .app bundle, so it cannot be opened hidden; pass --show-window only after the owner said yes`,
      );
    let exe = o.app;
    try {
      exe = realpathSync(o.app);
    } catch {}
    const helper = o.helper ?? { file: macHelper(run), isIn: saidIn };
    const before = pidsOf(exe, run);
    // `open` does not say which program it started. "The one that was not there before" may be another window opened
    // in the same second, and close() then ended that one (28 Dec 2026, two checks side by side). So the window
    // carries a mark of its own; where no program carries it, no pid is known and close() only asks it to quit.
    const mark = `${o.name}-${randomUUID()}`;
    const said = join(tmpdir(), `fleetctl-proof-window-${mark}`);
    const r = run(
      "open",
      macOpenArgs(
        bundle,
        {
          ...env,
          [WINDOW_MARK]: mark,
          HERDR_PROOF_HELPER: said,
          DYLD_INSERT_LIBRARIES: helper.file,
        },
        o.log,
      ),
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`open: ${r.stderr}`);
    const marked = (p: number) =>
      String(
        run("ps", ["-E", "-ww", "-o", "command=", "-p", String(p)], {
          encoding: "utf8",
        }).stdout ?? "",
      ).includes(`${WINDOW_MARK}=${mark}`);
    let pid: number | undefined;
    for (let i = 0; i < 40 && pid === undefined; i++) {
      pid = [...pidsOf(exe, run)].find((p) => !before.has(p) && marked(p));
      if (pid === undefined) run("sleep", ["0.25"]);
    }
    // The helper says so before the program's own code runs, so it has by the time the program is found.
    let isIn = helper.isIn(said);
    for (let i = 0; i < 8 && !isIn; i++) {
      run("sleep", ["0.25"]);
      isIn = helper.isIn(said);
    }
    rmSync(said, { force: true });
    if (!isIn) {
      quit();
      end(pid);
      throw new Error(
        "the helper that keeps a proof's window off the screen did not get into Herdr (dev/proof-window-helper.m), so the window was ended",
      );
    }
    return {
      how: "hidden-app",
      ...(pid === undefined ? {} : { pid }),
      close: () => {
        quit();
        for (let i = 0; i < 20 && pid !== undefined; i++) {
          try {
            process.kill(pid, 0);
          } catch {
            return;
          }
          run("sleep", ["0.25"]);
        }
        end(pid);
      },
    };
  }

  // Linux: a virtual display only.
  if (
    run("sh", ["-c", "command -v xvfb-run"], { encoding: "utf8" }).status !== 0
  )
    throw new Error(
      "no virtual display here (install xvfb for xvfb-run); a proof never opens a window on the desktop unless the owner said yes (--show-window)",
    );
  const kid = start("xvfb-run", ["-a", o.app], {
    env,
    stdio: "ignore",
    detached: true,
  });
  kid.unref();
  return {
    how: "virtual-display",
    ...(kid.pid === undefined ? {} : { pid: kid.pid }),
    close: () => {
      quit();
      try {
        if (kid.pid !== undefined) process.kill(-kid.pid);
      } catch {
        end(kid.pid);
      }
    },
  };
}
