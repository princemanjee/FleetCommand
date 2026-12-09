// `fleetctl icon` and the hooks `fleetctl install ui` and `fleetctl upgrade` call to put the
// Starfleet insignia on the install (ticket 34); the work is in ./insignia.ts.
//   fleetctl icon apply [--wait] [--only <path>] [--if-changed]
//                                                  put the insignia on herdr-app and the shortcuts
//   fleetctl icon restore                          put the original program file back
// `--wait` (the helper an open Herdr starts) polls until Herdr is closed and then swaps; it
// never closes or restarts anything. `--if-changed` (every landing, on every machine) does the
// whole apply only when the Herdr app no longer carries the insignia, such as after a Herdr update.
// Bug B48: the pictures are recorded in the fleet home whenever a UI package is at hand, so an
// installed compiled fleetctl and the waiter's private copy, which have none beside them, find them.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import {
  FLEETCTL_UI_DIR_ENV,
  findHerdrApp,
  fleetctlInvocation,
  uiPackageRoot,
} from "./install.ts";
import {
  type ApplyResult,
  applyInsignia,
  applyWhenClosed,
  brandCheck,
  INSIGNIA_ASSET_DIR,
  type InsigniaContext,
  ensureExeIcon,
  herdrIconState,
  isIconedCopyOf,
  RECORDED_PICTURES_DIR,
  readInsigniaPngs,
  realContext,
  recordEmbeddedInsignia,
  recordInsigniaPictures,
  recordPlacedFrom,
  restoreInsignia,
  sha256,
  waiterAlive,
} from "./insignia.ts";
import type { Platform } from "./paths.ts";

export const ICON_USAGE =
  "Usage: fleetctl icon apply [--wait] [--only <path>] [--if-changed] | fleetctl icon restore";

export interface IconHookOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  srcDir?: string;
  execPath?: string;
  /** Replace the real context (tests); `assetsDir` is the folder of the pictures in use. */
  context?: (assetsDir: string, quiet: boolean) => InsigniaContext;
  /** The Herdr app program when it is already known (tests); default: found on this machine. */
  herdrApp?: string;
}

export interface IconHooks {
  /** After `install ui`: the insignia on herdr-app, its shortcuts and the app bundle. */
  install(input: {
    herdrApp?: string;
    uiRoot: string;
    quiet: boolean;
  }): ApplyResult;
  /** After `upgrade` placed a fleetctl: the insignia on that copy. */
  placed(input: { target: string; running: string; uiRoot: string }): boolean;
  /** True when `target` is the running build with the insignia on, so it need not be replaced. */
  isIconedCopy(input: {
    target: string;
    running: string;
    uiRoot: string;
  }): boolean;
}

function versionRuns(copy: string): boolean {
  const r = spawnSync(copy, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  return r.status === 0;
}

function scopeOf(opts: IconHookOptions): {
  platform: Platform;
  env: Record<string, string | undefined>;
  home: string;
} {
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.USERPROFILE ?? env.HOME ?? "";
  return { platform, env, home };
}

/** The insignia's folder in the fleet home: backups, state, and the recorded pictures. */
export function insigniaDir(opts: IconHookOptions): string {
  const { platform, env, home } = scopeOf(opts);
  return join(getFleetHome({ platform, home, env }), "insignia");
}

/** Where the pictures are recorded in the fleet home (bug B48). */
export function recordedPicturesDir(opts: IconHookOptions): string {
  return join(insigniaDir(opts), RECORDED_PICTURES_DIR);
}

/**
 * The folder of the pictures to use: the UI package's when one is at hand (the source tree, beside
 * the binary, `FLEETCTL_UI_DIR`), and it is recorded in the fleet home then; otherwise the recorded
 * copy (bug B48). Undefined when neither holds a picture.
 */
export function insigniaPictures(
  opts: IconHookOptions,
  uiRoot: string | undefined,
): string | undefined {
  if (uiRoot !== undefined) {
    const assets = join(uiRoot, INSIGNIA_ASSET_DIR);
    if (readInsigniaPngs(assets).length > 0) {
      try {
        recordInsigniaPictures(assets, recordedPicturesDir(opts));
      } catch {
        // A copy that cannot be kept never stops the swap at hand.
      }
      return assets;
    }
  }
  const recorded = recordedPicturesDir(opts);
  if (readInsigniaPngs(recorded).length > 0) return recorded;
  // Nothing beside the program and nothing recorded (a Linux container, an installed binary):
  // the pictures built into the program (task P4.SS1.SH1.T3).
  try {
    recordEmbeddedInsignia(recorded);
  } catch {
    return undefined;
  }
  return readInsigniaPngs(recorded).length > 0 ? recorded : undefined;
}

function contextFor(
  opts: IconHookOptions,
  assetsDir: string,
  quiet: boolean,
): InsigniaContext {
  if (opts.context !== undefined) return opts.context(assetsDir, quiet);
  const { platform, env, home } = scopeOf(opts);
  const invocation = fleetctlInvocation({
    platform,
    home,
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  return realContext({
    platform,
    dir: insigniaDir(opts),
    assetsDir,
    env,
    home,
    out: quiet ? () => {} : opts.out,
    err: opts.err,
    self: invocation,
  });
}

/** The assets folder for a UI package root: its recorded copy when the package has none. */
function assetsFor(opts: IconHookOptions, uiRoot: string): string {
  return insigniaPictures(opts, uiRoot) ?? join(uiRoot, INSIGNIA_ASSET_DIR);
}

/** The hooks for this machine; `install` and `upgrade` take them as `icons`. */
export function makeIconHooks(opts: IconHookOptions): IconHooks {
  if ((opts.env ?? process.env).FLEETCTL_NO_ICON === "1")
    return {
      install: () => ({ failed: false, waiting: false }),
      placed: () => true,
      isIconedCopy: () => false,
    };
  return {
    install: ({ herdrApp, uiRoot, quiet }) =>
      applyInsignia(contextFor(opts, assetsFor(opts, uiRoot), quiet), {
        herdrApp,
      }),
    placed: ({ target, running, uiRoot }) => {
      if ((opts.platform ?? process.platform) !== "win32") return true;
      const ctx = contextFor(opts, assetsFor(opts, uiRoot), false);
      const r = ensureExeIcon(ctx, target, {
        label: target,
        verify: versionRuns,
      });
      recordPlacedFrom(ctx, target, sha256(running));
      if (r === "set") ctx.out(`icon: ${target}: insignia in place`);
      return r !== "failed";
    },
    isIconedCopy: ({ target, running, uiRoot }) =>
      isIconedCopyOf(
        contextFor(opts, assetsFor(opts, uiRoot), true),
        target,
        sha256(running),
      ),
  };
}

/** Run `fleetctl icon`; returns the exit code. */
export function runIconCommand(args: string[], opts: IconHookOptions): number {
  const sub = args[0];
  if (sub !== "apply" && sub !== "restore") {
    opts.err(ICON_USAGE);
    return 1;
  }
  let wait = false;
  let ifChanged = false;
  let only: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--wait") wait = true;
    else if (a === "--if-changed") ifChanged = true;
    else if (a === "--only" && args[i + 1] !== undefined) only = args[++i];
    else {
      opts.err(ICON_USAGE);
      return 1;
    }
  }
  const { platform, env, home } = scopeOf(opts);
  const uiRoot = uiPackageRoot({
    platform,
    home,
    uiDir: env[FLEETCTL_UI_DIR_ENV],
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  const assets = insigniaPictures(opts, uiRoot);
  if (assets === undefined) {
    opts.err(
      `fleetctl icon: no insignia pictures found (none beside this program and none recorded in ${recordedPicturesDir(opts)}; run bun run upgrade, or set FLEETCTL_UI_DIR)`,
    );
    return 1;
  }
  const herdrApp = opts.herdrApp ?? findHerdrApp({ platform, home, env });
  const ctx = contextFor(opts, assets, false);
  if (herdrApp === undefined && only === undefined) {
    if (ifChanged) {
      // A machine without the Herdr app has nothing to keep: a landing passes over it.
      opts.out("icon: no herdr-app program on this machine; nothing to do");
      return 0;
    }
    opts.err(
      "fleetctl icon: no herdr-app program found (set HERDR_APP_PATH or put it on PATH)",
    );
    return 1;
  }
  if (
    ifChanged &&
    sub === "apply" &&
    herdrApp !== undefined &&
    herdrIconState(ctx, herdrApp) === "insignia"
  ) {
    opts.out("icon: herdr-app unchanged and carries the insignia");
    return 0;
  }
  const result =
    sub === "restore"
      ? restoreInsignia(ctx, { herdrApp })
      : wait
        ? applyWhenClosed(ctx, { herdrApp, only })
        : applyInsignia(ctx, { herdrApp, only });
  return result.failed ? 1 : 0;
}

/**
 * The `fleetctl doctor` line for Herdr's name and icon (bug B48, task P4.SS1.SH1.T2): ok when the app
 * shows FleetCommand's name and insignia on this system (Windows: the program file; the Mac: the
 * bundle's icon and names; Linux: Herdr's launchers and the icon theme); otherwise it names what a
 * Herdr update put back and whether a swap is already waiting for Herdr to be closed. Information
 * only: it never fails doctor. Undefined when no Herdr app is found.
 */
export function herdrIconLine(
  opts: IconHookOptions,
): { ok: boolean; line: string } | undefined {
  const { platform, env, home } = scopeOf(opts);
  const herdrApp = opts.herdrApp ?? findHerdrApp({ platform, home, env });
  if (herdrApp === undefined) return undefined;
  const uiRoot = uiPackageRoot({
    platform,
    home,
    uiDir: env[FLEETCTL_UI_DIR_ENV],
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  const fromUi =
    uiRoot === undefined ? undefined : join(uiRoot, INSIGNIA_ASSET_DIR);
  const assets =
    fromUi !== undefined && readInsigniaPngs(fromUi).length > 0
      ? fromUi
      : (insigniaPictures(opts, undefined) ?? recordedPicturesDir(opts));
  const ctx = contextFor(opts, assets, true);
  const check = brandCheck(ctx, herdrApp);
  if (check.state === "insignia")
    return {
      ok: true,
      line: "herdr-app icon: ok, FleetCommand name and insignia",
    };
  if (check.state === "unknown")
    return {
      ok: false,
      line: "herdr-app icon: not checked (no insignia pictures recorded; run bun run upgrade)",
    };
  const what = check.off.join(", ");
  return {
    ok: false,
    line: waiterAlive(ctx)
      ? `herdr-app icon: Herdr's own icon or name is back (a Herdr update put it back: ${what}); the insignia swap waits for Herdr to be closed`
      : `herdr-app icon: Herdr's own icon or name is back (a Herdr update put it back: ${what}); run fleetctl icon apply`,
  };
}

/**
 * The watcher's pass (task P4.SS1.SH1.T2): when Herdr no longer shows FleetCommand's name and
 * insignia (a Herdr update put its own back), apply them again at once, Herdr open or not; nothing
 * is ever closed. Returns a line saying what it did, or undefined when there was nothing to do (or
 * FLEETCTL_NO_ICON=1, or no Herdr app or pictures here, or a swap already waits for Herdr to close).
 */
export function keepBrand(opts: IconHookOptions): string | undefined {
  const { platform, env, home } = scopeOf(opts);
  if (env.FLEETCTL_NO_ICON === "1") return undefined;
  const herdrApp = opts.herdrApp ?? findHerdrApp({ platform, home, env });
  if (herdrApp === undefined) return undefined;
  const uiRoot = uiPackageRoot({
    platform,
    home,
    uiDir: env[FLEETCTL_UI_DIR_ENV],
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  const assets = insigniaPictures(opts, uiRoot);
  if (assets === undefined) return undefined;
  const ctx = contextFor(opts, assets, true);
  const check = brandCheck(ctx, herdrApp);
  if (check.state !== "herdr" || waiterAlive(ctx)) return undefined;
  const r = applyInsignia(ctx, { herdrApp });
  const how = r.failed
    ? "could not all be put back (run fleetctl icon apply to see why)"
    : r.waiting
      ? "wait for Herdr to be closed"
      : "are back";
  return `icon: a Herdr update put back ${check.off.join(", ")}; FleetCommand's name and insignia ${how}`;
}
