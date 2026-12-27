// The Commodore of a Space Station (plan task P28.SS3.SH1.T1, decision D31), modelled on the
// Admiral (admiral.ts). Each Space Station (feature) has one Commodore: an orchestrator agent given
// only its Space Station and its Ships by title and status, no Task detail (`scopedContext` in
// chain.ts). It orders the Captains of its Ships and reports to its Planet's Admiral. It writes no
// code and dispatches no Commander itself: a Ship's Captain does that.
//
// The Commodore's terminal is named `cmd-ss-<station>` and carries the labels fleet.station,
// fleet.spacedock, fleet.role=commodore and fleet.rank=commodore, with herdr.space (the spacedock)
// and herdr.tab to place it in the Herdr window beside the spacedock's agents. The core keeps
// terminal names unique and `start` refuses a Space Station that already has a live Commodore.
//
// Messages: the Admiral and the Captains write to the Commodore's inbox,
// `.fleet/ledger/inbox/com-<station>/`, and the Commodore writes up to its Admiral's,
// `.fleet/ledger/inbox/adm-<planet>/` (`mate-com-<station>/` for the First Mate). Each message
// and each acknowledgement is one ledger record (`commodore.message`, `commodore.ack`).

import { existsSync } from "node:fs";
import {
  type ShipClass as AdapterClass,
  closeAgent,
  launchAgent,
} from "./adapters.ts";
import { type StopOptions, stopLine, stoppedClean } from "./agent-tree.ts";
import { placementLabels } from "./agent-window.ts";
import { LABEL_RANK } from "./captain.ts";
import {
  admiralInbox,
  commodoreInbox,
  planetOf,
  scopedContext,
} from "./chain.ts";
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
import { LABEL_STATION } from "./plan-rights.ts";
import {
  childrenOf,
  findItem,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

export const COMMODORE_START_EVENT = "commodore.start";
export const COMMODORE_STOP_EVENT = "commodore.stop";
export const COMMODORE_MESSAGE_EVENT = "commodore.message";
export const COMMODORE_ACK_EVENT = "commodore.ack";
export const COMMODORE_FAILED_EVENT = "commodore.start_failed";

export const ROLE_COMMODORE = "commodore";
export const RANK_COMMODORE = "commodore";

/** Who a message is for: down to the Commodore, or up to its Admiral or the First Mate. */
export const COMMODORE_PARTIES = [
  "commodore",
  "admiral",
  "first-mate",
] as const;
export type CommodoreParty = (typeof COMMODORE_PARTIES)[number];

export class CommodoreError extends Error {
  /** `usage`, `plan`, `already_started`, `launch`, `ledger` or `inbox`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface CommodoreDeps {
  routing?: RoutingResolver;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  window?: WindowNamer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How a Commodore's programs are ended (tests pass a made-up machine). */
  stop?: StopOptions;
}

const problem = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

function popts(deps: CommodoreDeps): { platform: Platform; home?: string } {
  return {
    platform: deps.platform ?? (process.platform as Platform),
    home: deps.home,
  };
}

/** A terminal name for a Commodore: `cmd-ss-<station>` lower-cased, in the core's alphabet, at most 32. */
export function commodoreNameOf(station: string): string {
  return `cmd-ss-${station}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 32);
}

export function commodoreLabels(a: {
  station: string;
  spacedock: string;
  /** Also carry the Herdr window's labels. Default false: headless. */
  show?: boolean;
}): Record<string, string> {
  return {
    [LABEL_STATION]: a.station,
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: ROLE_COMMODORE,
    [LABEL_RANK]: RANK_COMMODORE,
    ...placementLabels(
      a.spacedock,
      herdrTabOf(a.spacedock, commodoreNameOf(a.station)),
      a.show === true,
    ),
  };
}

/** The inbox a party reads, by the name `fleetctl inbox` takes. */
export function commodoreInboxOf(
  station: string,
  reader: CommodoreParty,
  planet?: string,
): string {
  if (reader === "commodore") return commodoreInbox(station);
  if (reader === "first-mate") return `mate-${commodoreInbox(station)}`;
  if (planet === undefined)
    throw new CommodoreError(
      "usage",
      `Space Station ${station} sits under no Planet, so it has no Admiral; send to the first-mate`,
    );
  return admiralInbox(planet);
}

function shipsOfStation(plan: Plan, station: string): PlanItem[] {
  return childrenOf(plan, station).filter((i) => i.level === "sprint");
}

/**
 * The Commodore's brief. Pure: the same plan gives the same text on every system, and it names no
 * path of the running machine. It holds the Space Station and its Ships and nothing below them:
 * the Captains hold the Tasks.
 */
export function renderCommodoreBrief(a: {
  plan: Plan;
  station: PlanItem;
  /** The "How you are built" block of the Commodore's template. */
  built?: readonly string[];
}): string {
  const { plan, station } = a;
  const planet = planetOf(plan, station.id);
  const ships = shipsOfStation(plan, station.id);
  const up = planet === undefined ? "first-mate" : "admiral";
  const superior =
    planet === undefined ? "the First Mate" : `the Admiral of ${planet.id}`;
  const report = `fleetctl commodore send ${station.id}`;
  const lines: string[] = [
    `Commodore's brief: ${station.id}`,
    "",
    "The Space Station (all the context you are given)",
    ...scopedContext(plan, station.id)
      .trimEnd()
      .split("\n")
      .map((l) => `  ${l}`),
    ...(a.built !== undefined && a.built.length > 0 ? ["", ...a.built] : []),
    "",
    "Your place in the chain of command",
    `  Fleet Admiral (the owner) > Orchestrator > First Mate > ${planet === undefined ? "" : `the Admiral of ${planet.id} > `}you, the Commodore of this Space Station > the Captain of each Ship > a Commander for each Task > a Fighter for a Target.`,
    "  You hold this Space Station only. You are given its Ships, not their Tasks: each Ship's Captain holds those. Ask a Captain when you need one Task's detail.",
    "  You are an orchestrator. You write no code, dispatch no Commander and run no state-changing command in the project.",
    `  You never address the Fleet Admiral. Everything you report goes to ${superior}.`,
    "",
    "Ordering a Captain",
  ];
  if (ships.length === 0) lines.push("  This Space Station has no Ships yet.");
  for (const s of ships)
    lines.push(
      `  ${s.id}  ${s.title}  [${s.status}]: fleetctl captain send ${s.id} '<order>' --to captain`,
    );
  lines.push(
    "  A Ship that has no Captain yet is launched and given one by the First Mate; ask for it.",
    "",
    `When you must ask ${superior}`,
    "  - A Ship is to be launched, landed or merged, or a Captain is to be started or stopped.",
    "  - A Captain reports needs-decision, blocked or failed and the answer is not in your Space Station.",
    "  - Anything needs the Fleet Admiral's word: a merge, a credential, money, or anything destructive or irreversible.",
    "  Ask with one line, evidence first, then the options and your recommendation:",
    `  ${report} '<line>' --to ${up}`,
    "",
    "Messages",
    `  ${planet === undefined ? "The First Mate and your Captains write" : "Your Admiral and your Captains write"} to your inbox (a Captain's line starts "Captain of <ship>:"). Read it with: fleetctl inbox list ${commodoreInbox(station.id)}`,
    `  Acknowledge each message once you have acted on it: fleetctl commodore ack ${station.id} <number>`,
    "",
    "Reporting",
    `  Report one line to ${superior} when a Ship is done, when a Captain is stuck, and when the Space Station is done.`,
    `  ${report} '<what changed>' --to ${up}`,
  );
  return `${lines.join("\n")}\n`;
}

interface StationFacts {
  root: string;
  plan: Plan;
  station: PlanItem;
  spacedock: string;
}

/** The plan item `id`, which must be a Space Station. */
export function stationItem(plan: Plan, id: string): PlanItem {
  const item = findItem(plan, id);
  if (item.level !== "feature")
    throw new CommodoreError(
      "usage",
      `${id} is a ${item.level}, not a Space Station (feature)`,
    );
  return item;
}

function readStation(
  repo: string,
  id: string,
  deps: CommodoreDeps,
): StationFacts {
  const p = popts(deps);
  try {
    const { root } = resolveSpacedock(repo, p.platform, p.home);
    if (!existsSync(joinPath(p, root, SILO_DIR)))
      throw new CommodoreError(
        "plan",
        `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    const plan = requirePlan(root, p);
    const station = stationItem(plan, id);
    const { charter } = loadCharter(root, p);
    const spacedock = charter.name ?? repoName(root, p.platform);
    return { root, plan, station, spacedock };
  } catch (e) {
    if (e instanceof CommodoreError) throw e;
    if (e instanceof CharterError)
      throw new CommodoreError("plan", e.problems.join("; "));
    if (e instanceof PlanError) throw new CommodoreError("plan", e.message);
    throw new CommodoreError("plan", problem(e));
  }
}

export interface CommodoreStartInput {
  /** The Space Station's id (a feature of the plan). */
  station: string;
  repo: string;
  shipClass: AdapterClass;
  model?: string;
  readyTimeoutMs?: number;
  /** Give the Commodore a tab in the Herdr window. Default false: headless. */
  show?: boolean;
  /** The Commodore's agent template as this run uses it. */
  build?: LevelBuild;
}

export interface CommodoreStarted {
  station: string;
  spacedock: string;
  address: string;
  name: string;
  class: string;
  rank: string;
  labels: Record<string, string>;
  event: string;
  warnings: string[];
  template?: LevelReport;
}

const liveQuery = (station: string, spacedock: string) => ({
  labels: {
    [LABEL_STATION]: station,
    [LABEL_SPACEDOCK]: spacedock,
    [LABEL_ROLE]: ROLE_COMMODORE,
  },
});

/**
 * Start the Commodore of a Space Station. Refuses a Space Station that is done or already has a
 * live Commodore; nothing changes until those checks pass. Then it starts the harness with the
 * brief as its first message and appends `commodore.start`. A failure after the launch closes the
 * terminal again.
 */
export async function startCommodore(
  client: Pick<HcClient, "call">,
  input: CommodoreStartInput,
  deps: CommodoreDeps = {},
): Promise<CommodoreStarted> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readStation(input.repo, input.station, deps);
  if (f.station.status === "done")
    throw new CommodoreError("usage", `${f.station.id} is already done`);
  const live = await client.call(
    "terminal.list",
    liveQuery(f.station.id, f.spacedock),
  );
  if (live.terminals.length > 0)
    throw new CommodoreError(
      "already_started",
      `Space Station ${f.station.id} already has a Commodore (${live.terminals.map((t) => t.address).join(", ")}); stop it with fleetctl commodore stop ${f.station.id} first`,
    );
  const name = commodoreNameOf(f.station.id);
  const labels = commodoreLabels({
    station: f.station.id,
    spacedock: f.spacedock,
    show: input.show === true,
  });
  const message = renderCommodoreBrief({
    plan: f.plan,
    station: f.station,
    ...(input.build === undefined
      ? {}
      : {
          built: levelBuiltLines(
            input.build,
            `${f.station.id} ${f.station.title}`,
          ),
        }),
  });
  warnings.push(...(input.build?.warnings ?? []));

  const fail = async (stage: string, e: unknown): Promise<never> => {
    const undone: string[] = [];
    try {
      const left = await client.call("terminal.list", {
        all: true,
        ...liveQuery(f.station.id, f.spacedock),
      });
      for (const t of left.terminals) {
        const s = await closeAgent(client, t.address, deps.stop);
        undone.push(stopLine("closed", t.address, s));
      }
    } catch (ce) {
      undone.push(`could not close the Commodore: ${problem(ce)}`);
    }
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        f.root,
        {
          kind: COMMODORE_FAILED_EVENT,
          data: { station: f.station.id, stage, error: problem(e), undone },
        },
        deps.ledger ?? p,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new CommodoreError(
      stage,
      `start of the Commodore for ${f.station.id} failed: ${problem(e)}; ${undone.join(", ") || "nothing to undo"}; ${recorded}`,
    );
  };

  let address: string;
  let built: LevelReport | undefined;
  try {
    const lim =
      input.build === undefined
        ? undefined
        : levelLaunch(input.shipClass, input.build, { holds: f.station.id });
    built = lim?.report;
    const model = lim?.model ?? input.model;
    const env = { FLEET_STATION: f.station.id };
    // A Commodore is an orchestrator: it is routed on the orchestrators' (Captains') combo.
    const routed =
      deps.routing === undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "captain",
            ship: null,
            task: f.station.id,
          });
    const extraArgs = [...(routed?.extraArgs ?? []), ...(lim?.extraArgs ?? [])];
    const launched = await launchAgent(
      client,
      input.shipClass,
      {
        cwd: f.root,
        name,
        ...(model === undefined ? {} : { model }),
        ...(extraArgs.length === 0 ? {} : { extraArgs }),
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
    warnings.push(
      `could not ask the core to keep the Commodore: ${problem(e)}`,
    );
  }
  if (input.show === true && deps.window !== undefined) {
    try {
      warnings.push(
        ...(await deps.window({
          terminal: address,
          space: { id: f.spacedock, name: f.spacedock },
          tab: {
            id: herdrTabOf(f.spacedock, name),
            name: `Commodore ${f.station.id} ${f.station.title}`.slice(0, 80),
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
        kind: COMMODORE_START_EVENT,
        data: {
          station: f.station.id,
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
      station: f.station.id,
      spacedock: f.spacedock,
      address,
      name,
      class: input.shipClass.name,
      rank: RANK_COMMODORE,
      labels: seen,
      event: r.record.id,
      warnings,
      ...(built === undefined ? {} : { template: built }),
    };
  } catch (e) {
    return fail("ledger", e);
  }
}

export interface CommodoreStopped {
  station: string;
  closed: string[];
  /** What `stopLine` says of each terminal that did not end cleanly; empty when all did. */
  unclean: string[];
  /** False when there was no Commodore to stop (a second stop changes nothing). */
  stopped: boolean;
  event?: string;
  warnings: string[];
}

/** Stop the Commodore of a Space Station: close its terminals and append `commodore.stop`. */
export async function stopCommodore(
  client: Pick<HcClient, "call">,
  input: { station: string; repo: string },
  deps: CommodoreDeps = {},
): Promise<CommodoreStopped> {
  const p = popts(deps);
  const warnings: string[] = [];
  const f = readStation(input.repo, input.station, deps);
  const found = await client.call("terminal.list", {
    all: true,
    ...liveQuery(f.station.id, f.spacedock),
  });
  if (found.terminals.length === 0)
    return {
      station: f.station.id,
      closed: [],
      unclean: [],
      stopped: false,
      warnings,
    };
  const closed: string[] = [];
  const unclean: string[] = [];
  for (const t of found.terminals) {
    try {
      const s = await closeAgent(client, t.address, deps.stop);
      if (stoppedClean(s)) closed.push(t.address);
      else unclean.push(stopLine("closed", t.address, s));
    } catch (e) {
      throw new CommodoreError(
        "launch",
        `could not close terminal ${t.address}: ${problem(e)}; run the stop again`,
      );
    }
  }
  try {
    const r = await appendEvent(
      f.root,
      {
        kind: COMMODORE_STOP_EVENT,
        data: {
          station: f.station.id,
          closed,
          ...(unclean.length === 0 ? {} : { unclean }),
        },
      },
      deps.ledger ?? p,
    );
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
    return {
      station: f.station.id,
      closed,
      unclean,
      stopped: true,
      event: r.record.id,
      warnings,
    };
  } catch (e) {
    throw new CommodoreError(
      "ledger",
      `the Commodore of ${f.station.id} is stopped, but the ledger record could not be written: ${problem(e)}`,
    );
  }
}

/**
 * Send one line to or from the Commodore through the inbox and record it as `commodore.message`.
 * The message is a file, so it waits for a reader that is not running yet.
 */
export async function sendCommodoreMessage(
  input: { station: string; repo: string; to: CommodoreParty; line: string },
  deps: CommodoreDeps = {},
): Promise<{ num: number; inbox: string; event: string }> {
  const p = popts(deps);
  const f = readStation(input.repo, input.station, deps);
  const inbox = commodoreInboxOf(
    f.station.id,
    input.to,
    planetOf(f.plan, f.station.id)?.id,
  );
  const down = input.to === "commodore";
  const from = down ? "admiral" : "commodore";
  try {
    checkInboxLine(input.line);
    // The Admiral's inbox is shared with the First Mate and its other Commodores, so a
    // Commodore's line names its Space Station.
    const sent = await sendInbox(
      f.root,
      inbox,
      input.to === "admiral"
        ? `Commodore of ${f.station.id}: ${input.line}`
        : input.line,
      { ...p, ...(down ? {} : { from: `commodore ${f.station.id}` }) },
    );
    const r = await appendEvent(
      f.root,
      {
        kind: COMMODORE_MESSAGE_EVENT,
        actor: from,
        data: {
          station: f.station.id,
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
    if (e instanceof InboxError) throw new CommodoreError("inbox", e.message);
    throw e;
  }
}

/** The reader acknowledges a message: it moves to `handled/` and `commodore.ack` is recorded once. */
export async function ackCommodoreMessage(
  input: {
    station: string;
    repo: string;
    reader: CommodoreParty;
    num: number;
  },
  deps: CommodoreDeps = {},
): Promise<{ moved: boolean; inbox: string; event?: string }> {
  const p = popts(deps);
  const f = readStation(input.repo, input.station, deps);
  const inbox = commodoreInboxOf(
    f.station.id,
    input.reader,
    planetOf(f.plan, f.station.id)?.id,
  );
  try {
    const a = await ackInbox(f.root, inbox, input.num, p);
    if (!a.moved) return { moved: false, inbox };
    const r = await appendEvent(
      f.root,
      {
        kind: COMMODORE_ACK_EVENT,
        actor: input.reader,
        data: {
          station: f.station.id,
          by: input.reader,
          inbox,
          num: formatNumber(input.num),
        },
      },
      deps.ledger ?? p,
    );
    return { moved: true, inbox, event: r.record.id };
  } catch (e) {
    if (e instanceof InboxError) throw new CommodoreError("inbox", e.message);
    throw e;
  }
}
