// `fleetctl icon` and the hooks `fleetctl install ui` and `fleetctl upgrade` call to put the
// Starfleet insignia on the install (ticket 34); the work is in ./insignia.ts.
//   fleetctl icon apply [--wait] [--only <path>]   put the insignia on herdr-app and the shortcuts
//   fleetctl icon restore                          put the original program file back
// `--wait` (the helper an open Herdr starts) polls until Herdr is closed and then swaps; it
// never closes or restarts anything.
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
  INSIGNIA_ASSET_DIR,
  type InsigniaContext,
  ensureExeIcon,
  isIconedCopyOf,
  realContext,
  recordPlacedFrom,
  restoreInsignia,
  sha256,
} from "./insignia.ts";
import type { Platform } from "./paths.ts";

export const ICON_USAGE =
  "Usage: fleetctl icon apply [--wait] [--only <path>] | fleetctl icon restore";

export interface IconHookOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  srcDir?: string;
  execPath?: string;
  /** Replace the real context (tests). */
  context?: (uiRoot: string, quiet: boolean) => InsigniaContext;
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

function contextFor(
  opts: IconHookOptions,
  uiRoot: string,
  quiet: boolean,
): InsigniaContext {
  if (opts.context !== undefined) return opts.context(uiRoot, quiet);
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.USERPROFILE ?? env.HOME ?? "";
  const invocation = fleetctlInvocation({
    platform,
    home,
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  return realContext({
    platform,
    dir: join(getFleetHome({ platform, home, env }), "insignia"),
    assetsDir: join(uiRoot, INSIGNIA_ASSET_DIR),
    env,
    home,
    out: quiet ? () => {} : opts.out,
    err: opts.err,
    self: invocation,
  });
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
      applyInsignia(contextFor(opts, uiRoot, quiet), { herdrApp }),
    placed: ({ target, running, uiRoot }) => {
      if ((opts.platform ?? process.platform) !== "win32") return true;
      const ctx = contextFor(opts, uiRoot, false);
      const r = ensureExeIcon(ctx, target, {
        label: target,
        verify: versionRuns,
      });
      recordPlacedFrom(ctx, target, sha256(running));
      if (r === "set") ctx.out(`icon: ${target}: insignia in place`);
      return r !== "failed";
    },
    isIconedCopy: ({ target, running, uiRoot }) =>
      isIconedCopyOf(contextFor(opts, uiRoot, true), target, sha256(running)),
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
  let only: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--wait") wait = true;
    else if (a === "--only" && args[i + 1] !== undefined) only = args[++i];
    else {
      opts.err(ICON_USAGE);
      return 1;
    }
  }
  const platform = opts.platform ?? (process.platform as Platform);
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.USERPROFILE ?? env.HOME ?? "";
  const uiRoot = uiPackageRoot({
    platform,
    home,
    uiDir: env[FLEETCTL_UI_DIR_ENV],
    srcDir: opts.srcDir,
    execPath: opts.execPath,
  });
  if (uiRoot === undefined) {
    opts.err(
      "fleetctl icon: no insignia pictures found (run from the source tree or beside the binary, or set FLEETCTL_UI_DIR)",
    );
    return 1;
  }
  const herdrApp = findHerdrApp({ platform, home, env });
  const ctx = contextFor(opts, uiRoot, false);
  if (herdrApp === undefined && only === undefined) {
    opts.err(
      "fleetctl icon: no herdr-app program found (set HERDR_APP_PATH or put it on PATH)",
    );
    return 1;
  }
  const result =
    sub === "restore"
      ? restoreInsignia(ctx, { herdrApp })
      : wait
        ? applyWhenClosed(ctx, { herdrApp, only })
        : applyInsignia(ctx, { herdrApp, only });
  return result.failed ? 1 : 0;
}
