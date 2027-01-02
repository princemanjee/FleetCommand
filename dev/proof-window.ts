// The one way a proof or a UI test opens a real Herdr window (task P10.SS1.SH1.T171). The owner, 19 Dec 2026:
// "instead of running a bunch of temrinal windows that disrtupt my usingf the deskop, maybe open them headless".
// Nothing a proof opens appears on the owner's screen or takes focus:
//
//   Windows  a desktop of its own that is never shown (dev/hidden-desktop.ps1).
//   macOS    a new instance never brought to the front (`open -n -g -j`) of a copy of the app that has an identifier of
//            its own, so that a click on the owner's icon never lands on it, with dev/proof-window-helper.m loaded into it
//            alone: its windows have no opacity and take no click, and it is in no Dock; `herdr-app shot` still draws
//            its frame. Without the helper Herdr puts the window on the screen, so such a window is ended at once.
//            A run closes its window when it ends, fails or is stopped; what a killed run left, the next one closes,
//            also one older code started from the app itself.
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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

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
  /** Tests: the copy of the app a hidden Mac window runs from. */
  appCopy?: (bundle: string) => string;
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

/**
 * A copy of the app with a bundle identifier of its own, made once for each version and build of it, beside the helper
 * library. macOS takes a second instance of the app itself for the app the owner clicks (2 Jan 2027). The app is only
 * read. The copy is signed again because its Info.plist is part of the signature. Throws where it cannot be made.
 */
export function macAppCopy(
  bundle: string,
  run: typeof spawnSync = spawnSync,
): string {
  const must = (cmd: string, args: string[]): string => {
    const r = run(cmd, args, { encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0)
      throw new Error(
        `the copy of ${bundle} for a hidden window could not be made (${cmd}): ${r.error?.message ?? r.stderr}`,
      );
    return String(r.stdout).trim();
  };
  const plist = join(bundle, "Contents", "Info.plist");
  const read = (key: string) =>
    must("plutil", ["-extract", key, "raw", "-o", "-", plist]);
  const version = read("CFBundleShortVersionString");
  const program = statSync(
    join(bundle, "Contents", "MacOS", read("CFBundleExecutable")),
  );
  const build = createHash("sha256")
    .update(readFileSync(plist))
    .update(`${program.size} ${program.mtimeMs}`)
    .digest("hex")
    .slice(0, 12);
  const dir = join(
    tmpdir(),
    "fleetctl-proof-window",
    `app-${version}-${build}`,
  );
  const copy = join(dir, basename(bundle));
  // The system's clean-up of the temp folder takes single files, so a copy that is there is checked.
  const whole = () =>
    existsSync(copy) &&
    run("codesign", ["--verify", "--strict", copy], { encoding: "utf8" })
      .status === 0;
  if (whole()) return copy;
  mkdirSync(dir, { recursive: true });
  const mine = join(dir, `${randomUUID()}.app`);
  try {
    must("cp", ["-cR", bundle, mine]);
    must("plutil", [
      "-replace",
      "CFBundleIdentifier",
      "-string",
      `${read("CFBundleIdentifier")}.proof-window`,
      join(mine, "Contents", "Info.plist"),
    ]);
    must("codesign", ["--force", "--sign", "-", mine]);
    // Windows side by side may make it at once: the first one put in place is kept.
    if (!whole()) {
      rmSync(copy, { recursive: true, force: true });
      try {
        renameSync(mine, copy);
      } catch (e) {
        if (!whole()) throw e;
      }
    }
  } finally {
    rmSync(mine, { recursive: true, force: true });
  }
  return copy;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const environmentOf = (pid: number, run: typeof spawnSync): string =>
  String(
    run("ps", ["-E", "-ww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
    }).stdout ?? "",
  );

/**
 * Whether the run that opened the window with this mark has ended; undefined where the mark does not say which run it
 * was. Since task P32.SS1.SH2.T64 a mark is `run-<pid>-<name>-<id>`. Before that it was `<name>-<id>`, and most proofs
 * put their own process id in the name, some beside a short counter: every number of three digits or more is taken for
 * a run's, and all of them must be gone.
 */
function runEnded(mark: string): boolean | undefined {
  const named = /^run-(\d+)-/.exec(mark)?.[1];
  const name = /^(.*)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.exec(
    mark,
  )?.[1];
  const pids =
    named !== undefined
      ? [named]
      : (name?.split("-").filter((part) => /^\d{3,}$/.test(part)) ?? []);
  if (pids.length === 0) return undefined;
  return pids.every((p) => !alive(Number(p)));
}

/**
 * End the hidden windows whose run is gone (killed, so it could not close them): of a copy of the app, or of the
 * installed app, which older code started them from. A person's window carries no mark and no home of its own
 * (HERDR_APP_HOME), and is never ended. One that cannot be told apart is left, and its process id is said.
 */
function endLeftWindows(installed: string[], run: typeof spawnSync): void {
  const r = run("ps", ["-axo", "pid=,comm="], { encoding: "utf8" });
  for (const line of String(r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    const program = m?.[2] ?? "";
    const ofCopy =
      /\/fleetctl-proof-window\/app-[^/]+\/[^/]+\.app\/Contents\/MacOS\//.test(
        program,
      );
    if (!m || !(ofCopy || installed.includes(program))) continue;
    const pid = Number(m[1]);
    const env = environmentOf(pid, run);
    const mark = new RegExp(` ${WINDOW_MARK}=(\\S+)`).exec(env)?.[1];
    // Every window's environment has HOME: without it, this one's could not be read.
    const readable = / HOME=/.test(env);
    if (mark === undefined && readable && !/ HERDR_APP_HOME=/.test(env))
      continue;
    const ended = mark === undefined ? undefined : runEnded(mark);
    if (ended === undefined) {
      console.error(
        `Herdr window, process ${pid}: it may be a hidden one an earlier run left, but that cannot be told, so it is left open`,
      );
      continue;
    }
    if (!ended) continue;
    try {
      process.kill(pid);
      for (let i = 0; i < 20 && alive(pid); i++) run("sleep", ["0.25"]);
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {}
  }
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The close of each window of this run that is still open. */
const openWindows = new Set<() => void>();

const closeAll = () => {
  for (const close of [...openWindows]) close();
};

const stopped = (signal: NodeJS.Signals) => {
  // Somebody else's handler ends the run its own way; the windows are closed at its exit.
  if (process.listenerCount(signal) > 1) return;
  closeAll();
  process.kill(process.pid, signal);
};

/**
 * Calls `close` when this run ends, fails or is stopped. A run stopped by a signal that nothing else listens for still
 * dies of it. One listener per signal serves all the run's windows. Returns the close to call in its place; the last
 * one takes the listeners away.
 */
function closedWithTheRun(close: () => void): () => void {
  const once = () => {
    if (!openWindows.delete(once)) return;
    if (openWindows.size === 0) {
      process.off("exit", closeAll);
      for (const s of STOP_SIGNALS) process.off(s, stopped);
    }
    close();
  };
  if (openWindows.size === 0) {
    process.on("exit", closeAll);
    for (const s of STOP_SIGNALS) process.prependListener(s, stopped);
  }
  openWindows.add(once);
  return once;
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
    endLeftWindows([o.app, exe], run);
    const copy = (o.appCopy ?? ((b) => macAppCopy(b, run)))(bundle);
    // A Mac path on every system the tests run on, so put together as text.
    exe = `${copy}${exe.slice(bundle.length)}`;
    const helper = o.helper ?? { file: macHelper(run), isIn: saidIn };
    const before = pidsOf(exe, run);
    // `open` does not say which program it started. "The one that was not there before" may be another window opened
    // in the same second, and close() then ended that one (28 Dec 2026, two checks side by side). So the window
    // carries a mark of its own; where no program carries it, no pid is known and close() only asks it to quit.
    const mark = `run-${process.pid}-${o.name}-${randomUUID()}`;
    const said = join(tmpdir(), `fleetctl-proof-window-${mark}`);
    const r = run(
      "open",
      macOpenArgs(
        copy,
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
    if (r.status !== 0)
      throw new Error(`open of the app's copy ${copy}: ${r.stderr}`);
    const marked = (p: number) =>
      environmentOf(p, run).includes(`${WINDOW_MARK}=${mark}`);
    let pid: number | undefined;
    // From here the window is this run's to close, also when the run is stopped while the window is still starting.
    const close = closedWithTheRun(() => {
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
    });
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
      // Ended at once: such a window is on the screen.
      const shown = pid;
      pid = undefined;
      close();
      end(shown);
      throw new Error(
        "the helper that keeps a proof's window off the screen did not get into Herdr (dev/proof-window-helper.m), so the window was ended",
      );
    }
    return {
      how: "hidden-app",
      ...(pid === undefined ? {} : { pid }),
      close,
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
