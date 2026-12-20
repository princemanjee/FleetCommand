// Agents run headless (task P10.SS1.SH1.T171). The owner, 19 Dec 2026: "instead of running a bunch of
// temrinal windows that disrtupt my usingf the deskop, maybe open them headless".
//
// The Herdr window adopts every core terminal that carries `herdr.space` and `herdr.tab` and gives it a
// tab, so an agent started with them appears in the window the moment it starts. An agent now starts
// with FleetCommand's own copy of the same two ids instead (`fleet.space`, `fleet.tab`): it lives in
// herdr-core with no window and no tab, the core is asked to keep it (the window's adoption used to
// do that), and FleetView lists it from `screen fleet` as before. When the owner opens it in FleetView,
// `fleetctl agent show <terminal>` copies the ids onto the Herdr labels and the window places it.
//
// `agents_in_window: "on"` in the fleet settings, or `--show` on the command, places new agents in
// the window as before. Standard library only.

import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";

/** The labels the Herdr window reads to place a terminal. */
export const LABEL_HERDR_SPACE = "herdr.space";
export const LABEL_HERDR_TAB = "herdr.tab";
/** FleetCommand's own copy of where the agent belongs; the window never reads these. */
export const LABEL_FLEET_SPACE = "fleet.space";
export const LABEL_FLEET_TAB = "fleet.tab";

/**
 * Where an agent belongs, as labels. Always `fleet.space` and `fleet.tab`; the Herdr labels too
 * only when `show` is true, because those make the window open a tab for it at once.
 */
export function placementLabels(
  space: string,
  tab: string,
  show: boolean,
): Record<string, string> {
  return {
    [LABEL_FLEET_SPACE]: space,
    [LABEL_FLEET_TAB]: tab,
    ...(show ? { [LABEL_HERDR_SPACE]: space, [LABEL_HERDR_TAB]: tab } : {}),
  };
}

/** The agent's space id: the window's label when it is shown, else FleetCommand's own. */
export function spaceLabel(
  labels: Record<string, string> | undefined,
): string | undefined {
  return labels?.[LABEL_HERDR_SPACE] ?? labels?.[LABEL_FLEET_SPACE];
}

/** The agent's tab id: the window's label when it is shown, else FleetCommand's own. */
export function tabLabel(
  labels: Record<string, string> | undefined,
): string | undefined {
  return labels?.[LABEL_HERDR_TAB] ?? labels?.[LABEL_FLEET_TAB];
}

/** An agent FleetCommand placed but the window does not show: fleet.space without herdr.space. */
export function headlessPlaced(
  labels: Record<string, string> | undefined,
): boolean {
  return labels?.[LABEL_FLEET_SPACE] !== undefined && !inWindow(labels);
}

/** Whether the window shows this terminal: it carries the window's space label. */
export function inWindow(labels: Record<string, string> | undefined): boolean {
  return labels?.[LABEL_HERDR_SPACE] !== undefined;
}

/**
 * Whether new agents go into the Herdr window: an explicit `--show` (true) or `--headless`
 * (false) wins, then the fleet setting `agents_in_window`; the default is headless.
 */
export function agentsInWindow(
  o: FleetHomeOptions & { show?: boolean } = {},
): boolean {
  if (o.show !== undefined) return o.show;
  try {
    return readFleetSettings(getFleetHome(o))?.agents_in_window === "on";
  } catch {
    return false;
  }
}

/** What a terminal needs to be shown in the window: the labels to add, or why it cannot be. */
export function showLabels(
  labels: Record<string, string> | undefined,
): { add: Record<string, string> } | { already: true } | { problem: string } {
  if (inWindow(labels)) return { already: true };
  const space = labels?.[LABEL_FLEET_SPACE];
  const tab = labels?.[LABEL_FLEET_TAB];
  if (space === undefined || tab === undefined)
    return {
      problem:
        "it carries no fleet.space and fleet.tab labels, so FleetCommand does not know where it belongs",
    };
  return { add: { [LABEL_HERDR_SPACE]: space, [LABEL_HERDR_TAB]: tab } };
}

export interface ShowResult {
  address: string;
  /** `shown`: the labels were added now; `already`: the window already had it. */
  outcome: "shown" | "already";
  space: string;
  tab: string;
}

/**
 * Show a headless agent in the Herdr window (`fleetctl agent show`; what FleetView runs when the
 * owner opens one): copy its fleet.space and fleet.tab onto the window's labels. The window then
 * adopts it into that space and tab. Nothing is restarted. Throws when the terminal is unknown
 * or carries no place.
 */
export async function showAgent(
  client: Pick<HcClient, "call">,
  terminal: string,
): Promise<ShowResult> {
  const t = await client.call("terminal.get", { terminal });
  const plan = showLabels(t.labels);
  if ("problem" in plan)
    throw new Error(`cannot show ${t.address} in the window: ${plan.problem}`);
  if ("already" in plan)
    return {
      address: t.address,
      outcome: "already",
      space: spaceLabel(t.labels) as string,
      tab: tabLabel(t.labels) as string,
    };
  await client.call("terminal.label", {
    terminal: t.address,
    labels: plan.add,
  });
  return {
    address: t.address,
    outcome: "shown",
    space: plan.add[LABEL_HERDR_SPACE] as string,
    tab: plan.add[LABEL_HERDR_TAB] as string,
  };
}
