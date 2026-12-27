// The Admiral of a Planet (plan task P1.SS2.SH1.T7, decision D18). Each Planet (epic) has one
// Admiral: an orchestrator agent given only the brief of its epic (the Planet, its Space Stations
// and its Ships by title and status, no Task detail; `scopedContext` in chain.ts). It orders the
// Commodores of its Space Stations, who order the Captains, and reports to its fleet's First
// Mate. It writes no code and dispatches no Commander itself: a Ship's Captain does that.
//
// The Admiral's terminal is named `adm-<planet>` and carries the labels fleet.planet,
// fleet.spacedock, fleet.role=admiral and fleet.rank=admiral, with herdr.space (the spacedock) and
// herdr.tab (`adm-<planet>`) to place it in the Herdr window beside the spacedock's agents. The
// core keeps terminal names unique and `start` refuses a Planet that already has a live Admiral,
// so a Planet has exactly one.
//
// Messages: the First Mate writes to the Admiral's inbox, `.fleet/ledger/inbox/adm-<planet>/`,
// and the Admiral writes to the First Mate's, `.fleet/ledger/inbox/mate-adm-<planet>/`. Each
// message and each acknowledgement is one ledger record (`admiral.message`, `admiral.ack`). The
// Commodores write to the Admiral's inbox too. The Admiral orders a Commodore with
// `fleetctl commodore send <station> <line> --to commodore`, never a Captain directly (D31).

import { existsSync } from "node:fs";
import {
  type ShipClass as AdapterClass,
  closeAgent,
  launchAgent,
} from "./adapters.ts";
import { placementLabels } from "./agent-window.ts";
import { LABEL_RANK } from "./captain.ts";
import { admiralInbox, scopedContext } from "./chain.ts";
import { CharterError, loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  herdrTabOf,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  type WindowNamer,
} from "./dispatch.ts";
import { repoName } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import {
  ackInbox,
  checkInboxLine,
  formatNumber,
  InboxError,
  sendInbox,
} from "./inbox.ts";
import type { RoutingResolver } from "./launch-route.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import {
  type LevelBuild,
  type LevelReport,
  levelBuiltLines,
  levelLaunch,
} from "./level-template.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  childrenOf,
  findItem,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

export const ADMIRAL_START_EVENT = "admiral.start";
export const ADMIRAL_STOP_EVENT = "admiral.stop";
export const ADMIRAL_MESSAGE_EVENT = "admiral.message";
export const ADMIRAL_ACK_EVENT = "admiral.ack";
export const ADMIRAL_FAILED_EVENT = "admiral.start_failed";

export const LABEL_PLANET = "fleet.planet";
export const ROLE_ADMIRAL = "admiral";
export const RANK_ADMIRAL = "admiral";

export const ADMIRAL_TO_FIRST_MATE = "first-mate";
export const FIRST_MATE_TO_ADMIRAL = "admiral";
export type AdmiralParty =
  | typeof ADMIRAL_TO_FIRST_MATE
  | typeof FIRST_MATE_TO_ADMIRAL;

export class AdmiralError extends Error {
  /** `usage`, `plan`, `already_started`, `launch`, `ledger` or `inbox`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface AdmiralDeps {
  routing?: RoutingResolver;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  window?: WindowNamer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const problem = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function popts(deps: AdmiralDeps): { platform: Platform; home?: string } {
  return {
    platform: deps.platform ?? (process.platform as Platform),
    home: deps.home,
  };
}

/** A terminal name for an Admiral: `adm-<planet>` lower-cased, in the core's alphabet, at most 32. */
export function admiralNameOf(planet: string): string {
  return `adm-${planet}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 32);
}

export function admiralLabels(a: {
  planet: string;
  spacedock: string;
  /** Also carry the Herdr window's labels (task P10.SS1.SH1.T171). Default false: headless. */
  show?: boolean;
}): Record<string, string> {
  return {
    [LABEL_PLANET]: a.planet,
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: ROLE_ADMIRAL,
    [LABEL_RANK]: RANK_ADMIRAL,
    ...placementLabels(
      a.spacedock,
      herdrTabOf(a.spacedock, admiralNameOf(a.planet)),
      a.show === true,
    ),
  };
}

/** The inbox a party reads, by the name `fleetctl inbox` takes. */
export function admiralInboxOf(planet: string, reader: AdmiralParty): string {
  return reader === FIRST_MATE_TO_ADMIRAL
    ? admiralInbox(planet)
    : `mate-adm-${planet}`;
}

/** The Ships under a Planet (through its Space Stations). */
export function shipsOfPlanet(plan: Plan, planet: string): PlanItem[] {
  return childrenOf(plan, planet).flatMap((ss) =>
    childrenOf(plan, ss.id).filter((i) => i.level === "sprint"),
  );
}

/**
 * The Admiral's brief. Pure: the same plan gives the same text on every system, and it names no
 * path of the running machine. It holds the epic's brief and nothing below the Ships: the Captains
 * hold the Tasks.
 */
export function renderAdmiralBrief(a: {
  plan: Plan;
  planet: PlanItem;
  /** The "How you are built" block of the Admiral's template (task P28.SS2.SH1.T1). */
  built?: readonly string[];
}): string {
  const { plan, planet } = a;
  const stations = childrenOf(plan, planet.id).filter(
    (i) => i.level === "feature",
  );
  const lines: string[] = [
    `Admiral's brief: ${planet.id}`,
    "",
    "The epic (all the context you are given)",
    ...scopedContext(plan, planet.id)
      .trimEnd()
      .split("\n")
      .map((l) => `  ${l}`),
    ...(a.built !== undefined && a.built.length > 0 ? ["", ...a.built] : []),
    "",
    "Your place in the chain of command",
    "  Fleet Admiral (the owner) > Orchestrator > First Mate > you, the Admiral of this Planet > the Commodore of each Space Station > the Captain of each Ship > a Commander for each Task > a Fighter for a Target.",
    "  You hold this Planet only. You are given its brief, not its Tasks: each Ship's Captain holds those. Ask the Ship's Commodore when you need one Task's detail.",
    "  You are an orchestrator. You write no code, dispatch no Commander and run no state-changing command in the project.",
    "  You never address the Fleet Admiral. Everything you report goes to the First Mate.",
    "",
    "Ordering a Commodore (your orders reach the Captains through it)",
  ];
  if (stations.length === 0)
    lines.push("  This Planet has no Space Stations yet.");
  for (const s of stations)
    lines.push(
      `  ${s.id}  ${s.title}  [${s.status}]: fleetctl commodore send ${s.id} '<order>' --to commodore`,
    );
  lines.push(
    "  A Space Station that has no Commodore yet is given one by the First Mate; ask for it.",
    "",
    "When you must ask the First Mate",
    "  - A Ship is to be launched, landed or merged, or a Commodore or Captain is to be started or stopped.",
    "  - A Commodore reports needs-decision, blocked or failed and the answer is not in the epic's brief.",
    "  - Anything needs the Fleet Admiral's word: a merge, a credential, money, or anything destructive or irreversible.",
    "  Ask with one line, evidence first, then the options and your recommendation:",
    `  fleetctl admiral send ${planet.id} '<line>' --to first-mate`,
    "",
    "Messages",
    `  The First Mate and your Commodores write to your inbox (a Commodore's line starts "Commodore of <station>:"). Read it with: fleetctl inbox list ${admiralInbox(planet.id)}`,
    `  Acknowledge each message once you have acted on it: fleetctl admiral ack ${planet.id} <number>`,
    "",
    "Reporting",
    "  Report one line to the First Mate when a Space Station is done, when a Commodore is stuck, and when the Planet is done.",
    `  fleetctl admiral send ${planet.id} '<what changed>' --to first-mate`,
  );
  return `${lines.join("\n")}\n`;
}

interface PlanetFacts {
  root: string;
  plan: Plan;
  planet: PlanItem;
  spacedock: string;
}

function readPlanet(repo: string, id: string, deps: AdmiralDeps): PlanetFacts {
  const p = popts(deps);
  try {
    const { root } = resolveSpacedock(repo, p.platform, p.home);
    if (!existsSync(joinPath(p, root, SILO_DIR)))
      throw new AdmiralError(
        "plan",
        `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    const plan = requirePlan(root, p);
    const planet = findItem(plan, id);
    if (planet.level !== "epic")
      throw new AdmiralError(
        "usage",
        `${id} is a ${planet.level}, not a Planet (epic)`,
      );
    const { charter } = loadCharter(root, p);
    const spacedock = charter.name ?? repoName(root, p.platform);
    return { root, plan, planet, spacedock };
  } catch (e) {
    if (e instanceof AdmiralError) throw e;
    if (e instanceof CharterError)
      throw new AdmiralError("plan", e.problems.join("; "));
    if (e instanceof PlanError) throw new AdmiralError("plan", e.message);
    throw new AdmiralError("plan", problem(e));
  }
}

export interface AdmiralStartInput {
  planet: string;
  repo: string;
  shipClass: AdapterClass;
  model?: string;
  readyTimeoutMs?: number;
  /** Give the Admiral a tab in the Herdr window (task P10.SS1.SH1.T171). Default false: headless. */
  show?: boolean;
  /** The Admiral's agent template as this run uses it (task P28.SS2.SH1.T1). */
  build?: LevelBuild;
}

export interface AdmiralStarted {
  planet: string;
  spacedock: string;
  address: string;
  name: string;
  class: string;
  rank: string;
  labels: Record<string, string>;
  event: string;
  warnings: string[];
  /** The template the Admiral was built from: its model and effort, what was set and what was not. */
  template?: LevelReport;
}

const liveQuery = (planet: string, spacedock: string) => ({
  labels: {
    [LABEL_PLANET]: planet,
    [LABEL_SPACEDOCK]: spacedock,
    [LABEL_ROLE]: ROLE_ADMIRAL,
  },
});

/**
 * Start the Admiral of a Planet. Refuses a Planet that is done or already has a live Admiral;
 * nothing changes until those checks pass. Then it starts the harness with the brief as its first
 * message and appends `admiral.start`. A failure after the launch closes the terminal again.
 */
export async function startAdmiral(
  client: Pick<HcClient, "call">,
  input: AdmiralStartInput,
  deps: AdmiralDeps = {},
): Promise<AdmiralStarted> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readPlanet(input.repo, input.planet, deps);
  if (f.planet.status === "done")
    throw new AdmiralError("usage", `${f.planet.id} is already done`);
  const live = await client.call(
    "terminal.list",
    liveQuery(f.planet.id, f.spacedock),
  );
  if (live.terminals.length > 0)
    throw new AdmiralError(
      "already_started",
      `Planet ${f.planet.id} already has an Admiral (${live.terminals.map((t) => t.address).join(", ")}); stop it with fleetctl admiral stop ${f.planet.id} first`,
    );
  const name = admiralNameOf(f.planet.id);
  const labels = admiralLabels({
    planet: f.planet.id,
    spacedock: f.spacedock,
    show: input.show === true,
  });
  const message = renderAdmiralBrief({
    plan: f.plan,
    planet: f.planet,
    ...(input.build === undefined
      ? {}
      : {
          built: levelBuiltLines(
            input.build,
            `${f.planet.id} ${f.planet.title}`,
          ),
        }),
  });
  warnings.push(...(input.build?.warnings ?? []));

  const fail = async (stage: string, e: unknown): Promise<never> => {
    const undone: string[] = [];
    try {
      const left = await client.call("terminal.list", {
        all: true,
        ...liveQuery(f.planet.id, f.spacedock),
      });
      for (const t of left.terminals) {
        await closeAgent(client, t.address);
        undone.push(`closed terminal ${t.address}`);
      }
    } catch (ce) {
      undone.push(`could not close the Admiral: ${problem(ce)}`);
    }
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        f.root,
        {
          kind: ADMIRAL_FAILED_EVENT,
          data: { planet: f.planet.id, stage, error: problem(e), undone },
        },
        deps.ledger ?? p,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new AdmiralError(
      stage,
      `start of the Admiral for ${f.planet.id} failed: ${problem(e)}; ${undone.join(", ") || "nothing to undo"}; ${recorded}`,
    );
  };

  let address: string;
  let built: LevelReport | undefined;
  try {
    const lim =
      input.build === undefined
        ? undefined
        : levelLaunch(input.shipClass, input.build, {
            holds: f.planet.id,
          });
    built = lim?.report;
    const model = lim?.model ?? input.model;
    const env = { FLEET_PLANET: f.planet.id };
    // An Admiral is an orchestrator: it is routed on the orchestrators' (Captains') combo.
    const routed =
      deps.routing === undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "captain",
            ship: null,
            task: f.planet.id,
          });
    const launched = await launchAgent(
      client,
      input.shipClass,
      {
        cwd: f.root,
        name,
        ...(model === undefined ? {} : { model }),
        ...(routed === undefined && lim === undefined
          ? {}
          : {
              extraArgs: [
                ...(routed?.extraArgs ?? []),
                ...(lim?.extraArgs ?? []),
              ],
            }),
        env:
          lim === undefined
            ? { ...env, ...routed?.env }
            : lim.env({ ...env, ...routed?.env }),
        labels: { ...labels, ...routed?.labels },
        message,
        ...(input.readyTimeoutMs === undefined
          ? {}
          : { readyTimeoutMs: input.readyTimeoutMs }),
      },
      { sleep: deps.sleep, now: deps.now },
    );
    address = launched.address;
  } catch (e) {
    return fail("launch", e);
  }

  try {
    await client.call("terminal.keep", { terminal: address, keep: true });
  } catch (e) {
    warnings.push(`could not ask the core to keep the Admiral: ${problem(e)}`);
  }
  if (input.show === true && deps.window !== undefined) {
    try {
      warnings.push(
        ...(await deps.window({
          terminal: address,
          space: { id: f.spacedock, name: f.spacedock },
          tab: {
            id: herdrTabOf(f.spacedock, name),
            name: `Admiral ${f.planet.id} ${f.planet.title}`.slice(0, 80),
          },
        })),
      );
    } catch (e) {
      warnings.push(`window: ${problem(e)}`);
    }
  }

  try {
    const seen = (await client.call("terminal.get", { terminal: address }))
      .labels;
    const r = await appendEvent(
      f.root,
      {
        kind: ADMIRAL_START_EVENT,
        data: {
          planet: f.planet.id,
          spacedock: f.spacedock,
          class: input.shipClass.name,
          terminal: address,
          ...(built === undefined
            ? {}
            : {
                template: built.template,
                model: built.model,
                effort: built.effort,
              }),
        },
      },
      deps.ledger ?? p,
    );
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
    return {
      planet: f.planet.id,
      spacedock: f.spacedock,
      address,
      name,
      class: input.shipClass.name,
      rank: RANK_ADMIRAL,
      labels: seen,
      event: r.record.id,
      warnings,
      ...(built === undefined ? {} : { template: built }),
    };
  } catch (e) {
    return fail("ledger", e);
  }
}

export interface AdmiralStopped {
  planet: string;
  closed: string[];
  /** False when there was no Admiral to stop (a second stop changes nothing). */
  stopped: boolean;
  event?: string;
  warnings: string[];
}

/** Stop the Admiral of a Planet: close and remove its terminals and append `admiral.stop`. */
export async function stopAdmiral(
  client: Pick<HcClient, "call">,
  input: { planet: string; repo: string },
  deps: AdmiralDeps = {},
): Promise<AdmiralStopped> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readPlanet(input.repo, input.planet, deps);
  const found = await client.call("terminal.list", {
    all: true,
    ...liveQuery(f.planet.id, f.spacedock),
  });
  if (found.terminals.length === 0)
    return { planet: f.planet.id, closed: [], stopped: false, warnings };
  const closed: string[] = [];
  for (const t of found.terminals) {
    try {
      await closeAgent(client, t.address);
      closed.push(t.address);
    } catch (e) {
      throw new AdmiralError(
        "launch",
        `could not close terminal ${t.address}: ${problem(e)}; run the stop again`,
      );
    }
  }
  try {
    const r = await appendEvent(
      f.root,
      { kind: ADMIRAL_STOP_EVENT, data: { planet: f.planet.id, closed } },
      deps.ledger ?? p,
    );
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
    return {
      planet: f.planet.id,
      closed,
      stopped: true,
      event: r.record.id,
      warnings,
    };
  } catch (e) {
    throw new AdmiralError(
      "ledger",
      `the Admiral of ${f.planet.id} is stopped, but the ledger record could not be written: ${problem(e)}`,
    );
  }
}

/**
 * Send one line between the First Mate and the Admiral of a Planet through the inbox and record
 * it as `admiral.message`. The message is a file, so it waits for an Admiral that is not running
 * yet and survives a restart.
 */
export async function sendAdmiralMessage(
  input: { planet: string; repo: string; to: AdmiralParty; line: string },
  deps: AdmiralDeps = {},
): Promise<{ num: number; inbox: string; event: string }> {
  const p = popts(deps);
  const f = readPlanet(input.repo, input.planet, deps);
  const inbox = admiralInboxOf(f.planet.id, input.to);
  try {
    checkInboxLine(input.line);
    const from = input.to === FIRST_MATE_TO_ADMIRAL ? "first-mate" : "admiral";
    const sent = await sendInbox(f.root, inbox, input.line, p);
    const r = await appendEvent(
      f.root,
      {
        kind: ADMIRAL_MESSAGE_EVENT,
        actor: from,
        data: {
          planet: f.planet.id,
          from,
          to: input.to,
          inbox,
          num: formatNumber(sent.num),
          line: input.line,
        },
      },
      deps.ledger ?? p,
    );
    return { num: sent.num, inbox, event: r.record.id };
  } catch (e) {
    if (e instanceof InboxError) throw new AdmiralError("inbox", e.message);
    throw e;
  }
}

/** The reader acknowledges a message: it moves to `handled/` and `admiral.ack` is recorded once. */
export async function ackAdmiralMessage(
  input: { planet: string; repo: string; reader: AdmiralParty; num: number },
  deps: AdmiralDeps = {},
): Promise<{ moved: boolean; inbox: string; event?: string }> {
  const p = popts(deps);
  const f = readPlanet(input.repo, input.planet, deps);
  const inbox = admiralInboxOf(f.planet.id, input.reader);
  try {
    const a = await ackInbox(f.root, inbox, input.num, p);
    if (!a.moved) return { moved: false, inbox };
    const r = await appendEvent(
      f.root,
      {
        kind: ADMIRAL_ACK_EVENT,
        actor: input.reader,
        data: {
          planet: f.planet.id,
          by: input.reader,
          inbox,
          num: formatNumber(input.num),
        },
      },
      deps.ledger ?? p,
    );
    return { moved: true, inbox, event: r.record.id };
  } catch (e) {
    if (e instanceof InboxError) throw new AdmiralError("inbox", e.message);
    throw e;
  }
}
