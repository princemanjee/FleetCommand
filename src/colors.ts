// Tactical bridge colour setting (plan task 101, decision D11).
// One setting in the fleet home (`settings.json`: `bridge_colors`) choosing between
// Nightdrive (`fleet-view-nightdrive`), LCARS (`fleet-view-lcars`) or neither (`none`).
// No panel or feature depends on either colour set. Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  ensureFleetHome,
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { findHerdrApp, HERDR_APP_HOME_ENV, herdrHomeDir } from "./install.ts";
import { joinPath, type Platform, programInvocation } from "./paths.ts";

export type BridgeColors = "none" | "nightdrive" | "lcars";

export const BRIDGE_COLOR_VALUES: readonly BridgeColors[] = [
  "none",
  "nightdrive",
  "lcars",
];

export const BRIDGE_COLOR_THEMES: Readonly<
  Record<BridgeColors, string | null>
> = {
  none: null,
  nightdrive: "fleet-view-nightdrive",
  lcars: "fleet-view-lcars",
};

export const DEFAULT_BRIDGE_THEME = {
  light: "hyper-view-light",
  dark: "hyper-view-dark",
} as const;

export const COLORS_USAGE =
  "Usage: fleetctl colors [none|nightdrive|lcars] [--home <dir>] [--no-apply] [--json]";

/** True when `value` is a valid bridge colour choice. */
export function isBridgeColors(value: string): value is BridgeColors {
  return (BRIDGE_COLOR_VALUES as readonly string[]).includes(value);
}

/** Read the saved bridge colour setting from the fleet home (default `"none"`). */
export function getBridgeColors(opts: FleetHomeOptions = {}): BridgeColors {
  const homeDir = getFleetHome(opts);
  const settings = readFleetSettings(homeDir);
  const v = settings?.bridge_colors;
  return v !== undefined && isBridgeColors(v) ? v : "none";
}

/** Save the bridge colour setting to the fleet home's `settings.json`. */
export function setBridgeColors(
  color: BridgeColors,
  opts: FleetHomeOptions = {},
): BridgeColors {
  const { homeDir, settings } = ensureFleetHome(opts);
  writeFleetSettings(homeDir, { ...settings, bridge_colors: color });
  return color;
}

/** Root `theme` field for `layouts/fleet-view.json` so the choice applies in both light and dark OS modes. */
export function themeValueForColors(
  color: BridgeColors,
): string | { light: string; dark: string } {
  const theme = BRIDGE_COLOR_THEMES[color];
  if (theme !== null) return theme;
  return { ...DEFAULT_BRIDGE_THEME };
}

/** Fallback `herdr-app` argument lists when no installed `layouts/fleet-view.json` is present. */
export function themeCommandsForColors(color: BridgeColors): string[][] {
  const theme = BRIDGE_COLOR_THEMES[color];
  if (theme !== null) {
    return [["do", "app.theme", "--name", theme]];
  }
  return [
    ["do", "app.theme", "--name", "hyper-view-light"],
    ["do", "app.theme", "--name", "hyper-view-dark"],
  ];
}

export interface ApplyColorsResult {
  applied: boolean;
  layoutUpdated?: boolean;
  reason?: string;
}

export interface ColorsCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  fleetHome?: string;
  herdrHome?: string;
  includeDefault?: boolean;
  herdrApp?: typeof findHerdrApp;
  runHerdr?: (
    program: string,
    args: string[],
    env: Record<string, string | undefined>,
  ) => { code: number | null; stdout?: string; stderr: string };
}

/**
 * Update `<herdrHome>/layouts/fleet-view.json` (when installed) and apply to a running
 * `herdr-app` for that home. Updating the layout root `theme` makes Nightdrive and LCARS
 * render identically regardless of whether the OS is in light mode or dark mode.
 */
export function applyColorsToHerdr(
  color: BridgeColors,
  opts: Omit<ColorsCommandOptions, "out" | "err"> = {},
): ApplyColorsResult {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const targetHome = herdrHomeDir({
    platform,
    home,
    env,
    herdrHome: opts.herdrHome,
  });

  // Update the installed fleet-view layout file on disk if present.
  const layoutFile = joinPath(
    { platform: process.platform as Platform, home },
    targetHome,
    "layouts",
    "fleet-view.json",
  );
  let updatedLayout: Record<string, unknown> | undefined;
  let layoutUpdated = false;
  if (existsSync(layoutFile)) {
    try {
      const parsed = JSON.parse(readFileSync(layoutFile, "utf8")) as unknown;
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        updatedLayout = {
          ...(parsed as Record<string, unknown>),
          theme: themeValueForColors(color),
        };
        writeFileSync(
          layoutFile,
          `${JSON.stringify(updatedLayout, null, 2)}\n`,
          "utf8",
        );
        layoutUpdated = true;
      }
    } catch {
      // Leave an unreadable layout file untouched and try the live command below.
    }
  }

  const program = (opts.herdrApp ?? findHerdrApp)({
    platform,
    home,
    env,
    includeDefault: opts.includeDefault,
  });
  if (program === undefined) {
    return {
      applied: false,
      ...(layoutUpdated ? { layoutUpdated: true } : {}),
      reason: "herdr-app not found",
    };
  }
  const childEnv: Record<string, string | undefined> = {
    ...env,
    [HERDR_APP_HOME_ENV]: targetHome,
  };
  const runner =
    opts.runHerdr ??
    ((
      prog: string,
      args: string[],
      runEnv: Record<string, string | undefined>,
    ) => {
      const inv = programInvocation(prog, args, platform);
      const r = spawnSync(inv.command, inv.args, {
        encoding: "utf8",
        env: runEnv as NodeJS.ProcessEnv,
        windowsHide: true,
        windowsVerbatimArguments: inv.windowsVerbatimArguments,
        timeout: 15_000,
      });
      return {
        code: r.status,
        stdout: r.stdout ?? "",
        stderr: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
      };
    });

  if (updatedLayout !== undefined) {
    // Only send `layout.set` when the live window is currently displaying `fleet-view`,
    // so we never overwrite another active layout.
    const st = runner(program, ["status"], childEnv);
    if (st.code !== 0) {
      return {
        applied: false,
        layoutUpdated,
        reason: st.stderr || "herdr-app is not running",
      };
    }
    let activeLayout: string | undefined;
    try {
      activeLayout = (JSON.parse(st.stdout ?? "") as { layout?: string })
        .layout;
    } catch {
      activeLayout = undefined;
    }
    if (activeLayout !== "fleet-view") {
      return {
        applied: false,
        layoutUpdated,
        reason: `active layout is ${activeLayout ?? "unknown"}, not fleet-view`,
      };
    }
    const setRes = runner(
      program,
      ["do", "layout.set", JSON.stringify({ layout: updatedLayout })],
      childEnv,
    );
    if (setRes.code !== 0) {
      return {
        applied: false,
        layoutUpdated,
        reason:
          setRes.stderr || `herdr-app exited ${setRes.code ?? "abnormally"}`,
      };
    }
    return { applied: true, layoutUpdated };
  }

  for (const cmdArgs of themeCommandsForColors(color)) {
    const r = runner(program, cmdArgs, childEnv);
    if (r.code !== 0) {
      return {
        applied: false,
        reason: r.stderr || `herdr-app exited ${r.code ?? "abnormally"}`,
      };
    }
  }
  return { applied: true };
}

export interface ParsedColorsArgs {
  value?: BridgeColors;
  herdrHome?: string;
  noApply: boolean;
  json: boolean;
}

/** Parse `fleetctl colors` arguments; returns an error string when invalid. */
export function parseColorsArgs(
  args: string[],
): ParsedColorsArgs | { error: string } {
  const parsed: ParsedColorsArgs = { noApply: false, json: false };
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.split(/=(.*)/s, 2) as [string, string?];
    if (a === "--json") parsed.json = true;
    else if (a === "--no-apply") parsed.noApply = true;
    else if (key === "--home") {
      const v = inline ?? args[++i];
      if (v === undefined || v === "") return { error: COLORS_USAGE };
      parsed.herdrHome = v;
    } else if (a.startsWith("-")) {
      return { error: COLORS_USAGE };
    } else {
      positional.push(a);
    }
  }
  if (positional.length > 1) return { error: COLORS_USAGE };
  if (positional.length === 1) {
    const raw = (positional[0] as string).trim().toLowerCase();
    if (!isBridgeColors(raw)) {
      return {
        error: `fleetctl colors: expected one of ${BRIDGE_COLOR_VALUES.join(", ")}, got "${positional[0]}"`,
      };
    }
    parsed.value = raw;
  }
  return parsed;
}

/** Run `fleetctl colors`; returns the exit code. */
export function runColorsCommand(
  args: string[],
  opts: ColorsCommandOptions,
): number {
  const parsed = parseColorsArgs(args);
  if ("error" in parsed) {
    opts.err(parsed.error);
    return 1;
  }
  const homeOpts: FleetHomeOptions = {
    platform: opts.platform,
    home: opts.home,
    env: opts.env,
    fleetHome: opts.fleetHome,
  };
  if (parsed.value === undefined) {
    const color = getBridgeColors(homeOpts);
    const theme = BRIDGE_COLOR_THEMES[color];
    if (parsed.json) {
      opts.out(
        JSON.stringify(
          { color, theme, available: BRIDGE_COLOR_VALUES },
          null,
          2,
        ),
      );
    } else {
      opts.out(color);
    }
    return 0;
  }

  const color = setBridgeColors(parsed.value, homeOpts);
  const theme = BRIDGE_COLOR_THEMES[color];
  const apply = parsed.noApply
    ? { applied: false, reason: "skipped (--no-apply)" }
    : applyColorsToHerdr(color, {
        ...opts,
        herdrHome: parsed.herdrHome ?? opts.herdrHome,
      });

  if (parsed.json) {
    opts.out(
      JSON.stringify(
        {
          color,
          theme,
          applied: apply.applied,
          ...(apply.layoutUpdated ? { layoutUpdated: true } : {}),
          ...(apply.reason ? { reason: apply.reason } : {}),
          available: BRIDGE_COLOR_VALUES,
        },
        null,
        2,
      ),
    );
  } else {
    const suffix = apply.applied ? " (applied)" : "";
    opts.out(`colors: ${color}${suffix}`);
  }
  return 0;
}
