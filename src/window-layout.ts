// P2.SS1.SH1.T71: `install ui` put FleetView in place but the running window stayed on Herdr's
// own "main" layout (the ROG looked like plain Herdr for two days). This reads which layout a
// Herdr home's window shows and switches the running window to FleetView. Standard library only.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Platform, programInvocation } from "./paths.ts";

export const FLEET_LAYOUT = "fleet-view";
export const FLEET_LAYOUTS: readonly string[] = [
  FLEET_LAYOUT,
  "fleet-view-lcars",
];
/** The layout Herdr shows until something switches it. */
export const HERDR_DEFAULT_LAYOUT = "main";
export const SWITCH_COMMAND = `herdr-app do layout.switch --name ${FLEET_LAYOUT}`;

/** The layout the home's window shows, as the app records it in `shared.json`. */
export function shownLayout(herdrHome: string): string {
  try {
    const v = JSON.parse(
      readFileSync(join(herdrHome, "shared.json"), "utf8"),
    ) as { layout?: unknown };
    if (typeof v.layout === "string" && v.layout !== "") return v.layout;
  } catch {
    // No window has recorded anything yet.
  }
  return HERDR_DEFAULT_LAYOUT;
}

export type SwitchWindow = (
  program: string,
  herdrHome: string,
) => { code: number | null; lines: string[] };

/** Ask the running window of `herdrHome` (never another home's) to show FleetView. */
export const switchWindow: SwitchWindow = (program, herdrHome) => {
  const inv = programInvocation(
    program,
    ["do", "layout.switch", "--name", FLEET_LAYOUT],
    process.platform as Platform,
  );
  const r = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    windowsHide: true,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    timeout: 20_000,
    env: { ...process.env, HERDR_APP_HOME: herdrHome },
  });
  const lines =
    `${r.stdout ?? ""}\n${r.stderr ?? ""}\n${r.error?.message ?? ""}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "");
  return { code: r.status, lines };
};
