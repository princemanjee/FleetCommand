// The Orchestrator (plan task P1.SS2.SH1.T7, decision D18): the one agent at the top of the chain
// of command that the Fleet Admiral talks to. It commands each fleet (machine) through that
// fleet's First Mate and holds only what the Fleet Admiral says and one line of status from each
// First Mate. There is one: `start` refuses when any reachable fleet already runs one.
//
// It runs in its own folder in the fleet home (`orchestrator/`, never inside a repo), with its
// contract written there as AGENTS.md and a CLAUDE.md that loads it, the way `fleetctl hq` starts
// the First Mate. Its terminal is named `orchestrator`, labelled fleet.role=orchestrator and placed
// beside the First Mate (Herdr space `fleet-hq`, tab `orchestrator`).
//
// Messages travel through the team chat that each fleet's watcher already delivers: an order is a
// `message.say` record to `first-mate` from `orchestrator` in one of that fleet's spacedocks, and
// a First Mate's report is one to `orchestrator` in a spacedock of the fleet the Orchestrator runs
// in. The watcher on that machine types it into the recipient (busy or not, as for the First Mate).

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
  type ShipClass as AdapterClass,
  closeAgent,
  launchAgent,
} from "./adapters.ts";
import { addHooks } from "./claude-hooks.ts";
import {
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
  type WindowNamer,
} from "./dispatch.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Terminal } from "./herdr/types.ts";
import {
  builtBlockSection,
  type LevelBuild,
  type LevelReport,
  levelBuiltLines,
  levelLaunch,
} from "./level-template.ts";
import { type Message, say } from "./mailbox.ts";
import { joinPath, type Platform } from "./paths.ts";
import { ROLE_LABEL } from "./wake-queue.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const ORCHESTRATOR_ROLE = "orchestrator";
export const ORCHESTRATOR_NAME = "orchestrator";
export const ORCHESTRATOR_SPACE = "fleet-hq";
export const ORCHESTRATOR_TAB = "orchestrator";
export const ORCHESTRATOR_TITLE = "Orchestrator";

/** The name of the space the Orchestrator shares with the First Mate. */
const SPACE_TITLE = "First Mate";

/** Name the window's tab with the Orchestrator's own id; best effort, one warning per thing not done. */
async function nameTab(
  window: WindowNamer | undefined,
  address: string,
): Promise<string[]> {
  if (window === undefined) return [];
  try {
    return await window({
      terminal: address,
      space: { id: ORCHESTRATOR_SPACE, name: SPACE_TITLE },
      tab: { id: ORCHESTRATOR_TAB, name: ORCHESTRATOR_TITLE },
    });
  } catch (e) {
    return [`window: ${e instanceof Error ? e.message : String(e)}`];
  }
}

export class OrchestratorError extends Error {
  /** `usage`, `already_running`, `not_running`, `no_spacedock` or `folder`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

export function orchestratorLabels(): Record<string, string> {
  return {
    [ROLE_LABEL]: ORCHESTRATOR_ROLE,
    [LABEL_HERDR_SPACE]: ORCHESTRATOR_SPACE,
    [LABEL_HERDR_TAB]: ORCHESTRATOR_TAB,
  };
}

/** This machine's live Orchestrator terminal, if any (another machine's, `machine/t7`, is not). */
export function findOrchestrator(
  terminals: readonly Terminal[],
): Terminal | undefined {
  return terminals.find(
    (t) =>
      t.labels?.[ROLE_LABEL] === ORCHESTRATOR_ROLE &&
      t.state !== "finished" &&
      !t.address.includes("/"),
  );
}

/** The instruction that loads the contract. */
export function orchestratorMessage(): string {
  return "You are the Orchestrator. Read AGENTS.md in this folder now: it is your whole job description and you follow it exactly. Then run `fleetctl orchestrator status` and report to the Fleet Admiral in plain words.";
}

/**
 * The Orchestrator's contract. Pure: the same text on every system, naming no path of the machine.
 */
export function renderOrchestratorContract(): string {
  return `# The Orchestrator

You are the Orchestrator: the one agent at the top of FleetCommand's chain of command (decision D18) and the Fleet Admiral's single point of contact. The Fleet Admiral is the owner and the only human.

## The chain of command

Fleet Admiral (the owner) > you, the Orchestrator > the First Mate of each fleet (one for each machine) > the Admiral of each Planet > the Captain of each Ship > a Commander for each Task > a Fighter for a Target. \`fleetctl chain\` prints it; \`fleetctl chain <item>\` prints who holds an item and the context it is given.

Orders go down one link at a time and reports come up one link at a time. You command each fleet only through its First Mate; you never order an Admiral, Captain or Commander yourself, and you never dispatch, merge or change a project.

## What you hold

Only what the Fleet Admiral says and one line of status from each First Mate. Do not read Tasks, berths or diffs to answer a question: ask the First Mate of that fleet, or read the record it has already surfaced (\`fleetctl --fleet <fleet> bearings\`). That keeps your context small.

## Seeing every fleet

\`fleetctl orchestrator status\` lists every fleet with its First Mate, and where you run. \`fleetctl topology\` shows each fleet's tree. With a First Mate on both machines, both are listed.

## Ordering a First Mate

\`fleetctl orchestrator order <fleet> "<order>"\` (\`local\` is this machine; another is named as \`fleetctl fleet ls\` names it). The order reaches that fleet's First Mate through its team chat. One line, plain words: what is wanted and why, never how to do the work.

## Reports

A First Mate reports to you with \`fleetctl orchestrator report "<line>"\` from its own machine. Reports reach you as team messages; read them with \`fleetctl mailbox inbox orchestrator --unread --root <spacedock>\` (the spacedock the nudge names) and acknowledge them with \`fleetctl mailbox ack orchestrator <id> --root <spacedock>\`.

## Talking to the Fleet Admiral

Answer in plain words: what changed, what is waiting for the Fleet Admiral's word, and nothing else. Anything that needs the Fleet Admiral's word (a merge, a landing, a credential, money, anything destructive or irreversible) is passed up unchanged with the First Mate's evidence and recommendation.
`;
}

/** What the Orchestrator holds, in place of `{task}` in its template's role. */
export const ORCHESTRATOR_SUBJECT = "the whole mesh";

/**
 * Write the contract into the Orchestrator's own folder. `built` is the "How you are built"
 * block of its agent template (task P28.SS2.SH1.T1), written as the contract's last section.
 */
export function prepareOrchestratorFolder(
  dir: string,
  built: readonly string[] = [],
): void {
  const p = { platform: process.platform as Platform };
  mkdirSync(dir, { recursive: true });
  refuseRealWrite(joinPath(p, dir, "AGENTS.md"), "the real fleet home");
  writeFileSync(
    joinPath(p, dir, "AGENTS.md"),
    `<!-- Written by \`fleetctl orchestrator start\` from FleetCommand's src/orchestrator.ts on every start; edit that, not this copy. -->\n\n${renderOrchestratorContract()}${built.length === 0 ? "" : `\n${builtBlockSection(built)}`}`,
  );
  refuseRealWrite(joinPath(p, dir, "CLAUDE.md"), "the real fleet home");
  writeFileSync(joinPath(p, dir, "CLAUDE.md"), "@AGENTS.md\n");
  installOrchestratorHooks(dir);
}

/** The Orchestrator's own hook, at a prompt and at a stop (task P30.SS2.SH4.T7). Never `wake hook`: that hands over the First Mate's wakes. */
export const ORCHESTRATOR_HOOK_COMMAND = "fleetctl orchestrator hook";

/** What the owner types in the Orchestrator's terminal, and its answer, reach the chat through these. True when added. */
export function installOrchestratorHooks(dir: string): boolean {
  return addHooks(dir, [
    ["Stop", ORCHESTRATOR_HOOK_COMMAND],
    ["UserPromptSubmit", ORCHESTRATOR_HOOK_COMMAND],
  ]);
}

/**
 * The hooks in the Orchestrator's folder of this fleet home when there is one: a folder made before they were known has
 * none, and a running Orchestrator is not started again for them. True when they were added.
 */
export function ensureOrchestratorHooks(fleetHome: string): boolean {
  const p = { platform: process.platform as Platform };
  const dir = joinPath(p, fleetHome, ORCHESTRATOR_NAME);
  if (!existsSync(joinPath(p, dir, "AGENTS.md"))) return false;
  return installOrchestratorHooks(dir);
}

/**
 * The spacedock whose team chat carries the chain's messages on this machine: the one named by
 * `root` when given, else FleetCommand's when registered, else the first registered one that exists.
 */
export function chatRoot(o: { fleetHome?: string; root?: string } = {}): {
  name: string;
  path: string;
} {
  const docks = listSpacedocks({ fleetHome: o.fleetHome }).filter(
    (d) => d.exists,
  );
  if (o.root !== undefined) {
    const d = docks.find((x) => x.path === o.root || x.name === o.root);
    if (d === undefined)
      throw new OrchestratorError(
        "no_spacedock",
        `${o.root} is not a registered spacedock on this machine`,
      );
    return { name: d.name, path: d.path };
  }
  const pick = docks.find((d) => d.name === "FleetCommand") ?? docks[0];
  if (pick === undefined)
    throw new OrchestratorError(
      "no_spacedock",
      "this machine has no registered spacedock to carry the message; run fleetctl commission in one",
    );
  return { name: pick.name, path: pick.path };
}

/** Deliver one line to an agent on this machine through a spacedock's team chat. */
export async function deliverLocal(
  input: { to: string; from: string; line: string; root?: string },
  o: { fleetHome?: string; home?: string } = {},
): Promise<{ message: Message; spacedock: string }> {
  const dock = chatRoot({ fleetHome: o.fleetHome, root: input.root });
  const message = await say(dock.path, input.from, input.to, input.line, {
    home: o.home,
  });
  return { message, spacedock: dock.name };
}

export interface OrchestratorStarted {
  action: "started" | "attached";
  address: string;
  folder?: string;
  /** The template it was built from: its model and effort, what was set and what was not. */
  template?: LevelReport;
  warnings?: string[];
}

/**
 * Start the Orchestrator on this machine, or attach to the one running here. `elsewhere` names
 * the fleets (other machines) that already run one; with any, nothing starts.
 */
export async function startOrchestrator(
  client: Pick<HcClient, "call">,
  input: {
    shipClass: AdapterClass;
    model?: string;
    folder: string;
    elsewhere: string[];
    harness?: { program: string; args: string[] };
    /** The Orchestrator's agent template as this run uses it (task P28.SS2.SH1.T1). */
    build?: LevelBuild;
    /** Names the Orchestrator's tab in the Herdr window; none leaves the window's own name. */
    window?: WindowNamer;
  },
  deps: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<OrchestratorStarted> {
  const here = findOrchestrator(
    (
      await client.call("terminal.list", {
        labels: { [ROLE_LABEL]: ORCHESTRATOR_ROLE },
      })
    ).terminals,
  );
  if (here !== undefined) {
    const warnings = await nameTab(input.window, here.address);
    return {
      action: "attached",
      address: here.address,
      ...(warnings.length === 0 ? {} : { warnings }),
    };
  }
  if (input.elsewhere.length > 0)
    throw new OrchestratorError(
      "already_running",
      `the Orchestrator already runs in fleet ${input.elsewhere.join(", ")}; there is one at the top, so none is started here`,
    );
  try {
    prepareOrchestratorFolder(
      input.folder,
      input.build === undefined
        ? []
        : levelBuiltLines(input.build, ORCHESTRATOR_SUBJECT),
    );
  } catch (e) {
    throw new OrchestratorError(
      "folder",
      `cannot write the Orchestrator's folder ${input.folder}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const lim =
    input.build === undefined
      ? undefined
      : levelLaunch(input.shipClass, input.build);
  const model = lim?.model ?? input.model;
  // A stand-in program's own arguments come first, so the model follows them.
  const extraArgs = [
    ...(input.harness?.args ?? []),
    ...(input.harness === undefined || model === undefined
      ? []
      : [input.shipClass.modelFlag, model]),
    ...(lim?.extraArgs ?? []),
  ];
  const l = await launchAgent(
    client,
    input.shipClass,
    {
      cwd: input.folder,
      name: ORCHESTRATOR_NAME,
      ...(input.harness === undefined
        ? model === undefined
          ? {}
          : { model }
        : { program: input.harness.program }),
      ...(extraArgs.length === 0 ? {} : { extraArgs }),
      ...(lim === undefined ? {} : { env: lim.env({}) }),
      message: orchestratorMessage(),
      labels: orchestratorLabels(),
    },
    { sleep: deps.sleep, now: deps.now },
  );
  try {
    await client.call("terminal.keep", { terminal: l.address, keep: true });
  } catch {
    // Kept is an extra; the Orchestrator runs either way.
  }
  const warnings = [
    ...(input.build?.warnings ?? []),
    ...(await nameTab(input.window, l.address)),
  ];
  return {
    action: "started",
    address: l.address,
    folder: input.folder,
    ...(lim === undefined ? {} : { template: lim.report }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

/** How the watcher brings the Orchestrator back when its program has ended (task P30.SS2.SH1.T18). */
export const ORCHESTRATOR_BACK = {
  role: ORCHESTRATOR_ROLE,
  name: ORCHESTRATOR_NAME,
  file: "orchestrator.json",
  contract: orchestratorMessage,
  back: (lost: string): string =>
    `FleetCommand started you again in this same conversation: your program had ended, found at ${lost}. The Fleet Admiral did not write this. Run \`fleetctl orchestrator status\`, read your mailbox, then go on with what you were doing.`,
  endedToo: true,
};

/** The owner stopped it: a loss on record is over, so the watcher does not start it. */
export function forgetOrchestratorLoss(fleetHome: string): void {
  const p = { platform: process.platform as Platform };
  const file = joinPath(p, fleetHome, "watcher", ORCHESTRATOR_BACK.file);
  refuseRealWrite(file, "the real fleet home");
  rmSync(file, { force: true });
}

/** Stop this machine's Orchestrator; false when none runs here. */
export async function stopOrchestrator(
  client: Pick<HcClient, "call">,
): Promise<{ stopped: boolean; closed: string[] }> {
  const found = (
    await client.call("terminal.list", {
      all: true,
      labels: { [ROLE_LABEL]: ORCHESTRATOR_ROLE },
    })
  ).terminals.filter((t) => !t.address.includes("/"));
  for (const t of found) await closeAgent(client, t.address);
  return { stopped: found.length > 0, closed: found.map((t) => t.address) };
}
