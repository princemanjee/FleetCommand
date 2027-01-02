// `fleetctl dispatch` (plan task 45): put a Commander on a Task in one command. It composes
// the modules that already exist and adds no second copy of any of them: the berth
// (src/berth.ts), the brief (src/brief.ts), the Ship Class launch (src/adapters.ts over the
// terminal operations of src/herdr/terminal.ts), and the event ledger (src/ledger.ts).
//
// Steps, in order: read the plan and the charter; refuse a Task that already has a live
// Commander; take the berth; render the brief; start the harness in the berth with the
// labels below and send it the brief; record `ship.dispatch` in the ledger. Whatever fails
// after the berth is taken is undone (terminal closed, berth returned) and recorded as
// `ship.dispatch_failed`, so a failed dispatch leaves nothing half-made.
//
// Labels on the terminal (what `hc get <terminal> --json` shows):
//   fleet.task, fleet.ship (when the Task has a Ship), fleet.spacedock, fleet.role,
//   fleet.kind, fleet.class (from the adapter), fleet.space and fleet.tab, and herdr.space
//   and herdr.tab only when the agent is shown in the window (`--show` or the fleet setting
//   `agents_in_window: "on"`; task P10.SS1.SH1.T171, src/agent-window.ts). By default the
//   Commander runs headless: no tab, no window, the core asked to keep it, and FleetView shows
//   it only when the owner opens it.
// `herdr.space` and `herdr.tab` are the labels the Herdr window reads: a terminal that
// carries `herdr.space` is shown in that space, an id the window does not know becomes a
// new space, and `herdr.tab` picks (or makes) its tab. Both ids are chosen here: the space
// is the spacedock's name, the tab is `<spacedock>:<Task id>` (herdrTabOf). The window keeps
// one list of tab ids for every space, so a bare Task id put two repos' P1.SS1.SH1.T1 in one
// tab (task P2.SS1.SH1.T74). The window names a new space after the
// folder of its first terminal, so a best-effort step afterwards renames the space to the
// spacedock's name and the tab to the Task's title (see WindowNamer).
// Standard library only.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  closeAgent,
  codexDispatchClass,
  harnessLimits,
  type Launched,
  launchAgent,
  probeProgram,
  type SessionFind,
  type ShipClass,
} from "./adapters.ts";
import { type AgentTemplate, trialTask } from "./agent-templates.ts";
import {
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
  placementLabels,
} from "./agent-window.ts";
import { ASK_SERVER_NAME } from "./ask-schema.ts";
import {
  BERTH_PREFIX,
  type Berth,
  BerthError,
  berthRootOf,
  getBerth,
  returnBerthWithRetry,
} from "./berth.ts";
import { installCommitHook, taskSaysNoTrailers } from "./berth-commit-hook.ts";
import {
  type BerthBoundary,
  type BoundaryInput,
  berthBoundary,
  readSandboxSetting,
  sandboxUnavailable,
} from "./berth-sandbox.ts";
import type { LinuxReadiness } from "./berth-sandbox-linux.ts";
import type {
  WindowsLaunchDeps,
  WindowsReadiness,
} from "./berth-sandbox-windows.ts";
import { readBridgeLog } from "./bridge-log.ts";
import { type BriefKind, renderBrief, requireBriefTask } from "./brief.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { ClashError, passClash, startClash } from "./clashes.ts";
import {
  COMMANDER_ENV,
  installGuard,
  readGuardSetting,
} from "./command-guard-hook.ts";
import { SILO_DIR } from "./commission.ts";
import { readLoginBook } from "./director.ts";
import {
  checkDiskGuard,
  DISK_BLOCKED_KEY,
  type DiskSpaceReader,
} from "./disk-guard.ts";
import {
  assertDispatchable,
  builtBlockLines,
  fighterTemplateLines,
  hasTrySteps,
  onLadderRoute,
  sameMachine,
  startKind,
  type TemplateSource,
  writingTemplateFor,
} from "./dispatch-template.ts";
import {
  FLEET_HOME_ENV,
  getFleetHome,
  repoName,
  thisSector,
} from "./fleet-home.ts";
import {
  globalInstructionsOff,
  type HarnessLimits,
  type LimitsLaunch,
  withLimitsEnv,
  writeLimitsFiles,
} from "./harness-limits.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { installInboxHook } from "./inbox-hook.ts";
import {
  asRecorded,
  fromDispatch,
  RUN_END_KEYS,
  recordDetail,
} from "./item-detail.ts";
import type { RoutingResolver } from "./launch-route.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
} from "./ledger.ts";
import {
  type LocalRoute,
  localModelProvider,
  localRunEvent,
  OPENCODE_NO_MODEL,
  opencodeCharterModel,
  opencodeLocalModel,
  prepareLocalRoute,
  ROUTE_LABEL,
  type TunnelDeps,
} from "./local-route.ts";
import {
  type FindOptions,
  planSession,
  SESSION_EVENT,
  waitForSession,
} from "./native-session.ts";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import { installPermissionHook } from "./permission-hook.ts";
import {
  GATE_KEYS,
  isScoutStart,
  recordStartOverride,
  type StartHow,
  startRefusal,
} from "./plan-gate.ts";
import {
  findItem,
  findRepoRoot,
  moveItem,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
  setItem,
} from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import { markRun, runOf } from "./route-ladder.ts";
import { selfCommand } from "./self-command.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

/**
 * The MCP servers a launch of `cls` is given besides the template's: a REA task's `rea`, and the
 * ask tool every class that can take an MCP server gets (launchAgent's `mcpServers`).
 */
export function givenServers(
  cls: Pick<ShipClass, "mcpServer" | "mcpEnv">,
  rea: boolean,
): string[] {
  return [
    ...(rea ? ["rea"] : []),
    ...(cls.mcpServer !== undefined || cls.mcpEnv !== undefined
      ? [ASK_SERVER_NAME]
      : []),
  ];
}

/** Looks at a new agent's screen for its permission mode: it may take a moment to be drawn. */
const MODE_LOOKS = 5;
const MODE_LOOK_MS = 200;

/** The permission mode the agent at `address` shows, or null when its class or screen shows none. */
async function shownMode(
  client: Pick<HcClient, "call">,
  cls: ShipClass,
  address: string,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
): Promise<string | null> {
  const read = cls.resume?.mode?.shown;
  if (read === undefined) return null;
  for (let i = 0; i < MODE_LOOKS; i++) {
    if (i > 0) await sleep(MODE_LOOK_MS);
    try {
      const screen = await createTerminalOps(client).read(address, 40);
      const mode = read(screen.text ?? "");
      if (mode !== null) return mode;
    } catch {
      return null; // the resume then goes by the session file
    }
  }
  return null;
}

/** The ask tool's MCP server (task P21.SS1.SH1.T1): this same fleetctl, started as `fleetctl mcp-ask`. */
export function askMcpServer(self: string[] = selfCommand()): {
  name: string;
  command: string;
  args: string[];
} {
  const [command, ...rest] = self as [string, ...string[]];
  return { name: ASK_SERVER_NAME, command, args: [...rest, "mcp-ask"] };
}

import { providerRouteProblem } from "./provider-routes.ts";
import {
  makeRunner,
  REA_MCP_SERVER,
  type Runner,
  reaStartProblems,
  reaStatus,
} from "./rea.ts";
import {
  type FullPackSource,
  launchFullPack,
  launchRuleCard,
  type RuleCardSource,
} from "./rule-cards.ts";
import type { SecretOptions } from "./secret-store.ts";
import {
  defaultSitrepFetch,
  recordSitrep,
  type SitrepFetch,
} from "./sitrep.ts";
import {
  collectTaskSkills,
  copySkillsToBerth,
  formatMissingSkills,
  type ResolvedSkill,
  resolveSkillsFromLibrary,
} from "./skills.ts";

export const DISPATCH_EVENT = "ship.dispatch";
export const DISPATCH_FAILED_EVENT = "ship.dispatch_failed";
export { SESSION_EVENT };

/** Labels this module puts on a Commander's terminal. */
/** A repository's spacedock name, as its agents' terminals carry it: the charter's, else the folder's. */
export function spacedockNameOf(
  charter: Pick<Charter, "name">,
  repo: string,
  platform: Platform,
): string {
  return charter.name ?? repoName(repo, platform);
}

export const LABEL_TASK = "fleet.task";
export const LABEL_SHIP = "fleet.ship";
export const LABEL_SPACEDOCK = "fleet.spacedock";
export const LABEL_ROLE = "fleet.role";
export const LABEL_KIND = "fleet.kind";
/** The labels the Herdr window reads to place a terminal (src/agent-window.ts). */
export { LABEL_HERDR_SPACE, LABEL_HERDR_TAB };

/**
 * The Herdr tab id of a terminal of `spacedock`: `<spacedock>:<name>`. The window's tab ids
 * are one list for every space (its view.json keys them alone), so a bare Task id shared by
 * two repos put both repos' terminals in one tab and the other repo showed an empty tab
 * (task P2.SS1.SH1.T74). The repo in the id keeps each tab in its own space.
 */
export function herdrTabOf(spacedock: string, name: string): string {
  return `${spacedock}:${name}`;
}

/**
 * The name inside a `herdr.tab` label: `name` for `<spacedock>:<name>`, the label itself for
 * a terminal labelled before the tab carried its spacedock.
 */
export function herdrTabName(tab: string, spacedock?: string): string {
  if (spacedock !== undefined && tab.startsWith(`${spacedock}:`))
    return tab.slice(spacedock.length + 1);
  return tab;
}

/** How many times the undo step tries to return the berth before it reports it could not. */
const BERTH_RETURN_ATTEMPTS = 5;

export class DispatchError extends Error {
  /**
   * `not_commissioned`, `not_a_task`, `already_dispatched`, `disk`, `berth`, `launch`, `ledger` or
   * `plan`. The message says what was undone.
   */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** What the window naming step is asked to do, and what it answers. */
export interface WindowRequest {
  /** The core's address of the Commander's terminal. */
  terminal: string;
  space: { id: string; name: string };
  tab: { id: string; name: string };
}

/**
 * Names the space and tab the window made for the terminal. Best effort: it returns one
 * warning per thing it could not do and never throws a failure that should stop the dispatch.
 */
export type WindowNamer = (req: WindowRequest) => Promise<string[]>;

export interface DispatchInput {
  /** The task's id in the plan. */
  task: string;
  /** Folder inside the spacedock's repository. */
  repo: string;
  kind: BriefKind;
  /** The kind was asked for (`--kind`), so a template that cannot write does not turn a build into a scout. */
  kindNamed?: boolean;
  /** The harness. */
  shipClass: ShipClass;
  model?: string;
  /** Run the harness on a local model server (oMLX) instead of through StarFleet Command. */
  localRoute?: LocalRoute;
  /** How long to wait for the harness to be idle. */
  readyTimeoutMs?: number;
  /**
   * Give the Commander a tab in the Herdr window (task P10.SS1.SH1.T171). Default false: it runs
   * headless in herdr-core and FleetView shows it only when the owner opens it.
   */
  show?: boolean;
  /**
   * A fixed brief sent instead of the one rendered from the plan (and no Subspace Sitrep): the
   * landing queue's catch-up worker (task P2.SS1.SH1.T57) gets one fixed line.
   */
  brief?: string;
  /**
   * A template's effort, tool allow list and MCP servers for this launch (task P23.SS1.SH1.T3).
   * What the harness cannot take is said in `Dispatched.limits.notSupported`, never a failure.
   */
  limits?: HarnessLimits & { template?: string };
  /**
   * The agent template this Commander is built from (task P23.SS1.SH1.T5): dispatch refuses a
   * template that does not fit (wrong rank, read-only on a harness that cannot enforce it, wrong
   * machine, a Task with no try-it steps) before anything is created, and the brief gets the
   * "How you are built" block. `tryIt` is false for the `builder` fallback, which only warns.
   */
  template?: {
    template: AgentTemplate;
    source: TemplateSource;
    tryIt: boolean;
    /** Said in the result: the fallback's warning. */
    warnings?: string[];
    /**
     * Template skills not on this machine (task P10.SS1.SH1.T177): the Commander starts without
     * them, and the brief and the ledger say which.
     */
    missingSkills?: string[];
    /** Plugins installed for this run (`plugin@marketplace`), recorded in the ledger. */
    installedPlugins?: string[];
  };
  /**
   * A fork (src/fork.ts, task P21.SS3.SH1.T1): the Berth's new branch starts at `base`, the
   * source's last pushed commit. With `prepare` the program starts on a copied conversation:
   * `prepare` runs once the Berth exists and before launch, and gives the arguments that start
   * it there (they go first, before the model); no first message is typed, and the session
   * record names `session` as the one it was forked from. Without `prepare` (`--fresh`) it is a
   * normal launch with the brief.
   * A piece of a split ticket (task P33.SS1.SH2.T3) has a `note` too: its first message with `prepare`, the end of
   * its brief without. It is a ticket's own work, so the clash gate holds for it as for any other.
   */
  fork?: {
    /** Omitted: the branch starts where any other Task's does. */
    base?: string;
    session?: string;
    prepare?: (berth: string) => string[];
    note?: (berth: Berth) => string;
  };
  /**
   * The owner's words that this one Task starts without an approved plan (task P30.SS1.SH1.T40). The caller has made
   * sure they are the owner's (`dispatch --owner-override`); they are recorded only when the plan gate would refuse.
   */
  ownerOverride?: string;
  /** Why this start goes on though an unmerged Task changes the same files (task P30.SS1.SH1.T92); kept in the ledger. */
  clashReason?: string;
}

/** A dispatch's limits as its ledger record keeps them; `limitsOfRecord` (src/resume.ts) reads them. */
function recordedLimits(l: HarnessLimits): Record<string, unknown> {
  return {
    ...(l.effort === undefined ? {} : { effort: l.effort }),
    ...(l.tools === undefined ? {} : { tools: [...l.tools] }),
    ...(l.mcp === undefined ? {} : { mcp: [...l.mcp] }),
    ...(l.readOnly === undefined ? {} : { read_only: l.readOnly }),
  };
}

/** What the launch got for a template's limits, and what its program could not take. */
export interface DispatchedLimits {
  template?: string;
  applied: string[];
  notSupported: string[];
}

/** The model a REA task's worker runs on when none is chosen (REA ticket 04). */
export const REA_DEFAULT_MODEL = "sonnet";

export interface DispatchDeps {
  /** The machine name stamped on the task as where it runs (task P10.SS1.SH1.T83); default this Sector. */
  machine?: string;
  /** Test hooks for a local route: the secret store, finding the program, the tunnel. */
  local?: {
    secrets?: SecretOptions;
    which?: (program: string) => string | null;
    tunnel?: TunnelDeps;
  };
  /** Runs `rea`, `node` and `npm` to check REA before a REA task starts; default the real ones. */
  rea?: Runner;
  /**
   * The Berth sandbox (task P9.SS2.SH3.T1): the fleet home whose setting is read (default
   * the fleet home) and how the boundary is worked out (default `berthBoundary`).
   */
  sandbox?: {
    fleetHome?: string;
    /** The system the boundary is for; default the one dispatch runs on. */
    platform?: Platform;
    boundary?: (input: BoundaryInput) => BerthBoundary;
    /** Windows: whether the Commander account is set up; default the real check. */
    windowsReady?: WindowsReadiness;
    /** Linux: whether the kernel has Landlock ABI 2 or later; default the real check. */
    linuxReady?: LinuxReadiness;
    /** Windows: how the launch file is written; default the file system. */
    launch?: WindowsLaunchDeps;
  };
  /**
   * Disk guard preflight (task P17.SS2.SH1.T1): override the fleet home, floor or free-space
   * reader for tests; defaults read `min_free_disk_gb` (20 GB) and `statfsSync` on the Berth's volume.
   */
  disk?: {
    fleetHome?: string;
    minFreeGb?: number;
    read?: DiskSpaceReader;
  };
  /** Routes the Commander through StarFleet Command (plan task 85); omit to leave its model route alone. */
  routing?: RoutingResolver;
  /** Reads the harness's help to learn which flags its version takes (bug B23); default: probeProgram. */
  probe?: (argv: string[]) => string | null;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  /** Finds the native session of a class that makes its own id; default `waitForSession`. */
  findSession?: (
    find: SessionFind,
    o: FindOptions,
    opts: {
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    },
  ) => Promise<string | null>;
  /** Makes the session id of a class that is given one; default a random UUID. */
  makeSession?: () => string;
  /** Names the window's space and tab; omit to leave the window's own names. */
  window?: WindowNamer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Fetches the Subspace Sitrep for the brief; defaults to Memory Alpha's hub. */
  sitrep?: SitrepFetch;
  /** Finds the rule card a launch gets (src/rule-cards.ts); default: this machine's fleet home. */
  ruleCard?: RuleCardSource;
  /** Finds the whole rule pack for a templated launch with no card; default: this machine's fleet home. */
  fullPack?: FullPackSource;
  /**
   * Asked before anything is changed whether the Commander's model route can be used now
   * (a local model whose server is away may hold the Ship). A hold refuses the dispatch.
   */
  routeGate?: (ctx: {
    repo: string;
    ship: string | null;
    charter: Charter;
  }) => Promise<{ hold?: string; note?: string }>;
  /** Where the owner's skills library lives (tests); defaults to FLEET_SKILLS_DIR, settings.skills_dir, then standard user skills folders. */
  skillsDir?: string | string[];
  /** The built-in skills folder, searched after the owner's library (tests); defaults to the one shipped with fleetctl. */
  builtinSkillsDir?: string;
  /** Fleet home used to read agent cards and skills_dir setting; defaults to getFleetHome(). */
  fleetHome?: string;
}

export interface Dispatched {
  task: string;
  ship: string | null;
  spacedock: string;
  address: string;
  /** The terminal's name in the core. */
  name: string;
  class: string;
  berth: {
    path: string;
    branch: string | null;
    action: string;
    /** The commit the Berth stands on at the start (task P30.SS1.SH1.T110). */
    commit: string;
    /** The ref that commit was taken from; absent when the Berth was held or its branch was kept. */
    base?: string;
  };
  /** Every label on the terminal, as the core reported them. */
  labels: Record<string, string>;
  space: string;
  tab: string;
  /** The ledger record's id. */
  event: string;
  /** Things that went less than perfectly but did not stop the dispatch. */
  warnings: string[];
  /** Skills copied from the owner's library into the Berth (present when any were copied). */
  skills?: string[];
  /** Folder inside the Berth where the skills were copied (present when any were copied). */
  skillsDir?: string;
  /** The template's effort, tools and MCP servers: what was set and what is not supported. */
  limits?: DispatchedLimits;
  /** The agent template the Commander was built from, and where it was named (task P23.SS1.SH1.T5). */
  template?: { slug: string; source: TemplateSource };
}

/** The Ship of a Task: its nearest ancestor of level `sprint`, or null. */
export function shipOf(plan: Plan, item: PlanItem): string | null {
  let at: PlanItem | undefined = item;
  const seen = new Set<string>();
  while (at !== undefined && at.parent !== null && !seen.has(at.id)) {
    seen.add(at.id);
    at = plan.items.find((i) => i.id === at?.parent);
    if (at?.level === "sprint") return at.id;
  }
  return null;
}

/**
 * A terminal name for a Task: `cmd-<id>` lower-cased, in the core's alphabet, at most 32.
 * Given a spacedock, `cmd-<id>-<spacedock>`: the name used when another project's Task of
 * the same id already holds the plain one (bug B1; every new project starts at P1.SS1.SH1.T1).
 */
export function terminalNameOf(task: string, spacedock?: string): string {
  return `cmd-${task}${spacedock === undefined ? "" : `-${spacedock}`}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 32);
}

/** The labels a Commander's terminal carries. */
export function commanderLabels(a: {
  task: string;
  ship: string | null;
  spacedock: string;
  kind: BriefKind;
  space: string;
  tab: string;
  /** Also carry the Herdr window's labels, so the window opens a tab for it (task P10.SS1.SH1.T171). Default false: headless. */
  show?: boolean;
}): Record<string, string> {
  return {
    [LABEL_TASK]: a.task,
    ...(a.ship === null ? {} : { [LABEL_SHIP]: a.ship }),
    [LABEL_SPACEDOCK]: a.spacedock,
    [LABEL_ROLE]: "commander",
    [LABEL_KIND]: a.kind,
    ...placementLabels(a.space, a.tab, a.show === true),
  };
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Put a Commander on a Task. Resolves once the harness is idle and has been sent the brief
 * and the dispatch is in the ledger; on any failure after the berth is taken it undoes what
 * it did, records `ship.dispatch_failed`, and throws a DispatchError.
 */
export async function dispatchTask(
  client: Pick<HcClient, "call">,
  input: DispatchInput,
  deps: DispatchDeps = {},
): Promise<Dispatched> {
  const platform = deps.platform ?? (process.platform as Platform);
  const popts = { platform, home: deps.home };
  const warnings: string[] = [];

  // --- Read: nothing is changed until this has all succeeded.
  let repo: string;
  let plan: Plan;
  let item: PlanItem;
  let charter: Charter;
  try {
    repo = findRepoRoot(input.repo, popts);
    if (!existsSync(joinPath(popts, repo, SILO_DIR)))
      throw new DispatchError(
        "not_commissioned",
        `${repo} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    plan = requirePlan(repo, popts);
    item = findItem(plan, input.task);
    ({ charter } = loadCharter(repo, popts));
  } catch (e) {
    if (e instanceof DispatchError) throw e;
    if (e instanceof CharterError)
      throw new DispatchError("plan", e.problems.join("; "));
    if (e instanceof PlanError) throw new DispatchError("plan", e.message);
    throw e;
  }
  try {
    requireBriefTask(item);
  } catch (e) {
    throw new DispatchError("not_a_task", problem(e));
  }
  const buildNamed = input.kindNamed === true && input.kind === "build";
  const kind = startKind({
    kind: input.kind,
    named: buildNamed,
    template: input.template?.template,
    item,
  });
  // Nothing says whether it must change files: it starts, and the First Mate is told (P30.SS2.SH5.T4).
  const unsure = kind !== input.kind;
  // The agent template's refusals come before anything is made (task P23.SS1.SH1.T5).
  if (input.template !== undefined) {
    assertDispatchable(input.template.template, {
      shipClass: input.shipClass,
      machine: deps.machine ?? thisSector(),
      item,
      tryIt: input.template.tryIt,
      buildNamed,
      writingTemplate: () =>
        writingTemplateFor({
          repoRoot: repo,
          ...(deps.home === undefined ? {} : { home: deps.home }),
          machine: deps.machine ?? thisSector(),
        }),
    });
    // A trial template is used only for the Task it is proven on (task P29.SS3.SH1.T1).
    const { slug } = input.template.template;
    const trial = trialTask(slug, input.template.template.trial, plan);
    if (trial !== undefined && trial !== item.id)
      throw new DispatchError(
        "trial_template",
        `template ${slug} is on trial and is used only for ${trial}, until that is accepted; pick another template for ${item.id} (fleetctl agent template list)`,
      );
    if (trial !== undefined && item.agent !== slug)
      warnings.push(
        `${slug} is on trial and ${item.id} does not name it, so accepting it will not end the trial; name it with fleetctl plan set ${item.id} --agent ${slug}`,
      );
    warnings.push(...(input.template.warnings ?? []));
    if (!input.template.tryIt && !hasTrySteps(item))
      warnings.push(
        `${item.id} has no try-it steps in its description; a Task started from a named template is refused without them`,
      );
  }
  // The plan gate (task P30.SS1.SH1.T40): a new project builds only from a spec the owner approved and a real breakdown.
  const how: StartHow = {
    kind,
    ...(input.template === undefined
      ? {}
      : { readOnly: input.template.template.tools.read_only }),
    ...(deps.home === undefined ? {} : { home: deps.home }),
  };
  const refusal = startRefusal(repo, plan, item, how);
  if (refusal !== undefined) {
    if (input.ownerOverride === undefined)
      throw new DispatchError("needs_plan", refusal);
    await recordStartOverride(repo, item.id, input.ownerOverride, refusal, {
      ...popts,
      ...deps.ledger,
    });
    warnings.push(
      `started without an approved plan on the owner's word (recorded): "${input.ownerOverride.trim()}"`,
    );
  }
  // The clash gate (task P30.SS1.SH1.T92): not beside an unmerged Task that changes the same files. A scout changes
  // none, a fixed brief is a landing's catch-up worker, and a fork is a copy of its source's work on purpose, unless it
  // starts a piece of a split ticket.
  if (
    input.brief === undefined &&
    (input.fork === undefined || input.fork.note !== undefined) &&
    !isScoutStart(repo, item, how)
  ) {
    const clash = await startClash(repo, plan, item);
    if (clash.noList !== undefined) warnings.push(clash.noList);
    if (clash.refusal !== undefined)
      try {
        warnings.push(
          await passClash(
            repo,
            item.id,
            "dispatch",
            clash.refusal,
            input.clashReason,
            { ...popts, ...deps.ledger },
          ),
        );
      } catch (e) {
        throw new DispatchError(
          e instanceof ClashError ? "clash" : "ledger",
          problem(e),
        );
      }
  }
  // The Berth sandbox, when it is on, or no dispatch: a Commander never starts unbounded
  // because this system has no boundary (task P9.SS2.SH3.T1).
  const sandboxPlatform = deps.sandbox?.platform ?? platform;
  const sandboxOn =
    readSandboxSetting({
      platform: sandboxPlatform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
      ...(deps.sandbox?.fleetHome === undefined
        ? {}
        : { fleetHome: deps.sandbox.fleetHome }),
    }) === "on";
  if (sandboxOn) {
    const why = sandboxUnavailable(sandboxPlatform, deps.sandbox ?? {});
    if (why !== null)
      throw new DispatchError(
        "sandbox",
        `the Berth sandbox is on but ${why}; turn it off with \`fleetctl sandbox off\` to dispatch here`,
      );
  }
  const ship = shipOf(plan, item);
  if (ship !== null) {
    const log = readBridgeLog(repo, ship, popts);
    if (log?.hold?.reason === "budget") {
      const amount =
        log.hold.limit_usd === undefined ? "" : ` ($${log.hold.limit_usd})`;
      throw new DispatchError(
        "ship_held",
        `Ship ${ship} is held for budget (${log.hold.limit} limit${amount} reached; resets ${log.hold.resets_at}); raise the limit or wait for reset before dispatching`,
      );
    }
  }
  // A REA task gets REA's MCP server on this one launch, or does not start (ticket 04).
  let reaArgs: string[] = [];
  if (item.kind === "rea") {
    const problems = reaStartProblems(reaStatus(deps.rea ?? makeRunner()));
    if (problems.length > 0)
      throw new DispatchError(
        "rea_unavailable",
        `${item.id} is a REA task and REA is not ready on this machine: ${problems.join("; ")}`,
      );
    if (input.shipClass.mcpServer === undefined)
      throw new DispatchError(
        "rea_unavailable",
        `${item.id} is a REA task and ${input.shipClass.name} cannot be given REA's tools for one session; use claude-code or codex`,
      );
    reaArgs = input.shipClass.mcpServer(REA_MCP_SERVER);
  }
  // Skills named on the Task or its assigned agent card must exist in the owner's skills
  // library before anything is created (task P18.SS4.SH1.T1).
  const skillsFleetHome = deps.fleetHome ?? deps.sandbox?.fleetHome;
  const wantedSkills = collectTaskSkills(item, { fleetHome: skillsFleetHome });
  let resolvedSkills: ResolvedSkill[] = [];
  if (wantedSkills.length > 0) {
    const looked = resolveSkillsFromLibrary(wantedSkills, {
      skillsDir: deps.skillsDir,
      builtinDir: deps.builtinSkillsDir,
      platform,
      home: deps.home,
      fleetHome: skillsFleetHome,
    });
    if (looked.missing.length > 0) {
      throw new DispatchError(
        "missing_skill",
        formatMissingSkills(looked.missing),
      );
    }
    resolvedSkills = looked.found;
  }
  // An OpenCode worker with no model runs on the charter's local model, never on OpenCode's
  // free cloud model (task P10.SS1.SH1.T168); with none in the charter it is refused here.
  let ocModel: string | undefined;
  if (
    input.model === undefined &&
    input.localRoute === undefined &&
    input.shipClass.name === "opencode"
  ) {
    ocModel = opencodeCharterModel(charter) ?? undefined;
    if (ocModel === undefined)
      throw new DispatchError("no_model", `${item.id}: ${OPENCODE_NO_MODEL}`);
  }
  const model =
    input.model ??
    ocModel ??
    (item.kind === "rea" && input.shipClass.name === "claude-code"
      ? REA_DEFAULT_MODEL
      : undefined);
  const spacedock = spacedockNameOf(charter, repo, platform);
  const space = spacedock;
  const tab = herdrTabOf(spacedock, item.id);
  let message: string | undefined;
  // The Commander's rule card, or for a templated launch with none the whole rule pack, when the
  // brief carries one: only then are the global instructions off.
  let cardLines: string[] | null = null;
  let sitrep: Awaited<ReturnType<SitrepFetch>> | undefined;
  // A fork onto a copied conversation types nothing, as the owner speaks to it first, or its note (below).
  if (input.fork?.prepare !== undefined) message = undefined;
  else if (input.brief !== undefined) message = input.brief;
  else {
    sitrep = await (deps.sitrep ?? defaultSitrepFetch({ home: deps.home }))(
      plan,
      item,
      spacedock,
    );
    if (sitrep.skipped !== undefined && sitrep.quiet !== true)
      warnings.push(`no Subspace Sitrep: ${sitrep.skipped}`);
    const rulesFrom =
      deps.fleetHome === undefined ? {} : { fleetHome: deps.fleetHome };
    cardLines = (deps.ruleCard ?? ((rank) => launchRuleCard(rank, rulesFrom)))(
      "commander",
    );
    if (cardLines === null && input.limits !== undefined)
      cardLines = (
        deps.fullPack ?? (() => launchFullPack("commander", rulesFrom))
      )();
    message = renderBrief({
      ...(cardLines === null ? {} : { card: cardLines }),
      kind,
      plan,
      item,
      charter,
      ...(sitrep.text === undefined ? {} : { sitrep: sitrep.text }),
      ...(wantedSkills.length > 0
        ? { skills: wantedSkills.map((s) => s.name) }
        : {}),
      ...(input.template === undefined
        ? {}
        : {
            built: builtBlockLines({
              template: input.template.template,
              source: input.template.source,
              className: input.shipClass.name,
              model,
              title: item.title,
              ...(deps.home === undefined ? {} : { home: deps.home }),
              ...(deps.skillsDir === undefined
                ? {}
                : { skillsDir: deps.skillsDir }),
              ...(input.template.missingSkills === undefined
                ? {}
                : { missingSkills: input.template.missingSkills }),
            }),
            fighters: fighterTemplateLines({
              repoRoot: repo,
              ...(deps.home === undefined ? {} : { home: deps.home }),
            }),
          }),
    });
    if (unsure)
      message += `\n\nYour tools can only read. If this Task turns out to need a file changed or written, do not work around it: run fleetctl report blocked "<which file must be written>" --key cannot-write`;
  }
  if (deps.routeGate !== undefined) {
    const gate = await deps.routeGate({ repo, ship, charter });
    if (gate.hold !== undefined) throw new DispatchError("held", gate.hold);
    if (gate.note !== undefined) warnings.push(gate.note);
  }

  // A route from the record whose class is signed out here waits; no other route is taken (task P29.SS4.SH1.T1).
  const onRoute =
    input.template !== undefined &&
    input.localRoute === undefined &&
    onLadderRoute(input.template.template, input.shipClass.name, model);
  if (onRoute) {
    const here = deps.machine ?? thisSector();
    const books = readLoginBook(
      getFleetHome({
        ...popts,
        ...(skillsFleetHome === undefined
          ? {}
          : { fleetHome: skillsFleetHome }),
      }),
    ).machines;
    for (const [machine, classes] of Object.entries(books)) {
      const login = classes[input.shipClass.name];
      if (
        sameMachine(machine, here) &&
        login?.signedIn === false &&
        login.unchecked !== true
      )
        throw new DispatchError(
          "route_waits",
          `${item.id} waits: its route is ${input.shipClass.name}:${model} and ${input.shipClass.name} is signed out on ${machine} (${login.detail}); sign in there and dispatch again`,
        );
    }
  }

  // A Task has one live Commander. A Task is known by its project and its id: every new
  // project numbers its first Task P1.SS1.SH1.T1, so the id alone is not enough (bug B1).
  const taskLabels = { [LABEL_TASK]: item.id, [LABEL_SPACEDOCK]: spacedock };
  const live = await client.call("terminal.list", { labels: taskLabels });
  if (live.terminals.length > 0)
    throw new DispatchError(
      "already_dispatched",
      `${item.id} in ${spacedock} already has a live Commander (${live.terminals.map((t) => t.address).join(", ")}); close it with fleetctl agent close first`,
    );
  // Disk guard preflight (task P17.SS2.SH1.T1): read free space on the Berth's volume before
  // creating a berth or launching a terminal; below min_free_disk_gb (default 20) refuse with
  // ship.dispatch_failed (stage disk) and a blocked report naming the disk.
  const berthDir = berthRootOf(repo, platform, deps.home);
  const disk = checkDiskGuard(berthDir, item.id, {
    platform,
    ...(deps.home === undefined ? {} : { home: deps.home }),
    ...(deps.disk?.fleetHome !== undefined
      ? { fleetHome: deps.disk.fleetHome }
      : deps.sandbox?.fleetHome !== undefined
        ? { fleetHome: deps.sandbox.fleetHome }
        : {}),
    ...(deps.disk?.minFreeGb === undefined
      ? {}
      : { minFreeGb: deps.disk.minFreeGb }),
    ...(deps.disk?.read === undefined ? {} : { read: deps.disk.read }),
  });
  if (!disk.ok) {
    const ledgerOpts = deps.ledger ?? popts;
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        repo,
        {
          kind: DISPATCH_FAILED_EVENT,
          data: {
            task: item.id,
            ...(ship === null ? {} : { ship }),
            spacedock,
            class: input.shipClass.name,
            stage: "disk",
            error: disk.reason,
            volume: disk.space.volume,
            path: disk.space.path,
            free_gb: Math.floor(disk.space.freeGb * 100) / 100,
            min_free_disk_gb: disk.minGb,
            undone: [],
          },
        },
        ledgerOpts,
      );
      await appendEvent(
        repo,
        {
          kind: REPORT_KIND,
          actor: `${BERTH_PREFIX}${item.id}`,
          data: {
            state: "blocked",
            line: disk.blockedLine,
            key: DISK_BLOCKED_KEY,
            status: "open",
          },
        },
        ledgerOpts,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new DispatchError(
      "disk",
      `dispatch of ${item.id} refused: ${disk.reason}; ${recorded}`,
    );
  }
  // The core's names are unique across projects, so when another project's Task of the same
  // id holds the plain name, this one's Commander carries its spacedock in its name.
  const plainName = terminalNameOf(item.id);
  const named = await client.call("terminal.list", { all: true });
  const name = named.terminals.some((t) => t.name === plainName)
    ? terminalNameOf(item.id, spacedock)
    : plainName;

  // A local route is checked and made ready before the berth: a machine without Codex is
  // refused here with nothing made. A tunnel it opens is closed again if anything later fails.
  let local: Awaited<ReturnType<typeof prepareLocalRoute>> | undefined;
  if (input.localRoute !== undefined) {
    // The owner's provider routes (P8.SS1.SH1.T57): oMLX runs only through OpenCode.
    const broken = providerRouteProblem(input.shipClass.name, true);
    if (broken !== null) throw new DispatchError("provider_route", broken);
    try {
      local = await prepareLocalRoute(
        client,
        input.shipClass,
        input.localRoute,
        {},
        {
          secrets: { home: deps.home, ...deps.local?.secrets },
          which: deps.local?.which,
        },
        { ...deps.local?.tunnel, sleep: deps.sleep, now: deps.now },
      );
    } catch (e) {
      throw new DispatchError("local_route", problem(e));
    }
  }
  // OpenCode on a local model of the owner's own settings (`omniroute/<model>`, bug B23): the
  // local agent's limits and the provider's key from the secret store, checked before the berth.
  let localModel: Awaited<ReturnType<typeof opencodeLocalModel>> | undefined;
  if (
    local === undefined &&
    input.shipClass.name === "opencode" &&
    localModelProvider(model) !== null
  ) {
    try {
      localModel = await opencodeLocalModel(model as string, {
        home: deps.home,
        ...deps.local?.secrets,
      });
    } catch (e) {
      throw new DispatchError("local_model", problem(e));
    }
  }
  const closeTunnel = async (): Promise<string | undefined> => {
    if (local?.tunnel == null) return undefined;
    try {
      await closeAgent(client, local.tunnel.address);
      return `closed tunnel ${local.tunnel.address}`;
    } catch (e) {
      return `could not close tunnel ${local.tunnel.address}: ${problem(e)}`;
    }
  };

  // --- Act: from here on, a failure is undone.
  let berth: Berth;
  let action: string;
  let startedFrom: string | undefined;
  try {
    const got = getBerth(repo, item.id, {
      ...popts,
      ...(ship === null ? {} : { ship }),
      ...(input.fork?.base === undefined ? {} : { base: input.fork.base }),
    });
    berth = got.berth;
    action = got.action;
    startedFrom = got.base;
    // Origin away, or commits missing: the agent may be building on old code (task P30.SS1.SH1.T110).
    if (got.baseNote !== undefined) warnings.push(got.baseNote);
    // A berth started from the default branch because the task's Ship is not launched is the
    // normal case for one task, so it brings no warning.
  } catch (e) {
    await closeTunnel();
    if (e instanceof BerthError)
      throw new DispatchError("berth", `no berth for ${item.id}: ${e.message}`);
    throw e;
  }

  if (input.fork?.note !== undefined)
    message = [message, input.fork.note(berth)]
      .filter((x) => x !== undefined)
      .join("\n\n");

  // The command guard (task P17.SS1.SH1.T1): the hook that refuses a command that would wreck
  // the machine goes into the Berth's Claude Code and Codex settings. An accident net, so a
  // failure to write it is a warning and not a reason to stop the Commander.
  if (
    readGuardSetting({
      platform,
      ...(deps.home === undefined ? {} : { home: deps.home }),
      ...(deps.sandbox?.fleetHome === undefined
        ? {}
        : { fleetHome: deps.sandbox.fleetHome }),
    }) === "on"
  ) {
    try {
      installGuard({
        berth: berth.path,
        repo,
        task: item.id,
        harness: input.shipClass.name,
      });
    } catch (e) {
      warnings.push(`command guard not installed: ${problem(e)}`);
    }
  }

  // The inbox hook (task P30.SS1.SH1.T83): a message reaches the agent at its next step. Without it the message waits
  // for the next prompt, so a failure to write it is a warning.
  try {
    installInboxHook({
      berth: berth.path,
      repo,
      task: item.id,
      harness: input.shipClass.name,
    });
  } catch (e) {
    warnings.push(`inbox hook not installed: ${problem(e)}`);
  }

  // Claude Code's permission hook (task P21.SS1.SH1.T2): its permission dialogs become prompts on the Decisions
  // page. Not an accident net but a convenience, so a failure to write it is a warning too.
  try {
    installPermissionHook({
      berth: berth.path,
      repo,
      task: item.id,
      harness: input.shipClass.name,
      ...(deps.home === undefined ? {} : { home: deps.home }),
    });
  } catch (e) {
    warnings.push(`permission hook not installed: ${problem(e)}`);
  }

  // The berth's commit-msg hook (task P10.SS1.SH1.T146): Co-Authored-By is always refused, and
  // every trailer when the charter or the Task says no trailers. Written for every harness, in
  // the berth's own git config only; a failure is a warning, like the command guard's.
  try {
    installCommitHook({
      berth: berth.path,
      noTrailers:
        charter.commit?.trailers === false || taskSaysNoTrailers(item.desc),
    });
  } catch (e) {
    warnings.push(`commit-msg hook not installed: ${problem(e)}`);
  }

  let launched: Launched | undefined;
  const undone: string[] = [];
  const undo = async (): Promise<void> => {
    const tunnelNote = await closeTunnel();
    if (tunnelNote !== undefined) undone.push(tunnelNote);
    // Close what this dispatch started: the terminal it was told about, and any other live
    // terminal that carries the Task's label (a launch that failed after the core made one).
    const addresses = new Set<string>();
    if (launched !== undefined) addresses.add(launched.address);
    try {
      const left = await client.call("terminal.list", { labels: taskLabels });
      for (const t of left.terminals) addresses.add(t.address);
    } catch (e) {
      undone.push(`could not look for leftover terminals: ${problem(e)}`);
    }
    for (const address of addresses) {
      try {
        await closeAgent(client, address);
        undone.push(`closed terminal ${address}`);
      } catch (e) {
        undone.push(`could not close terminal ${address}: ${problem(e)}`);
      }
    }
    // A berth this call made is removed; one that was reused is returned for reuse. A berth
    // already held when the call began is not ours to return.
    if (action === "held") return;
    // A program that was just closed can hold its folder for a moment on Windows: retry.
    try {
      const r = await returnBerthWithRetry(
        repo,
        item.id,
        { ...popts, force: true, discard: action === "created" },
        { attempts: BERTH_RETURN_ATTEMPTS, sleep: deps.sleep },
      );
      undone.push(`${r.action} berth ${item.id}`);
    } catch (e) {
      undone.push(`could not return berth ${item.id}: ${problem(e)}`);
    }
  };
  const fail = async (kind: string, e: unknown): Promise<never> => {
    await undo();
    let recorded = "recorded in the ledger";
    try {
      await appendEvent(
        repo,
        {
          kind: DISPATCH_FAILED_EVENT,
          data: {
            task: item.id,
            ...(ship === null ? {} : { ship }),
            spacedock,
            class: input.shipClass.name,
            stage: kind,
            error: problem(e),
            undone,
          },
        },
        deps.ledger ?? popts,
      );
    } catch (le) {
      recorded = `not recorded in the ledger (${problem(le)})`;
    }
    throw new DispatchError(
      kind,
      `dispatch of ${item.id} failed: ${problem(e)}; ${undone.length > 0 ? `${undone.join(", ")}` : "nothing to undo"}; ${recorded}`,
    );
  };

  const sessionPlan = planSession(input.shipClass, deps.makeSession);
  const sessionArgs = sessionPlan.kind === "fixed" ? sessionPlan.extraArgs : [];
  let launchedAt = 0;
  // Copy skills named on the Task and its assigned agent card into the Berth before launch.
  let copiedSkillsDir: string | undefined;
  if (resolvedSkills.length > 0) {
    try {
      const copied = copySkillsToBerth(berth.path, resolvedSkills, {
        skillsDirRel: input.shipClass.skillsDir,
        platform,
        home: deps.home,
      });
      copiedSkillsDir = copied.dir;
    } catch (e) {
      return fail("skills", e);
    }
  }

  // The template's effort, tools and MCP servers (task P23.SS1.SH1.T3): arguments, files and
  // settings for this launch only; what the program cannot take is said, never a failure.
  let limits: LimitsLaunch | undefined;
  if (input.limits !== undefined) {
    try {
      limits = harnessLimits(input.shipClass, input.limits, {
        ...(model === undefined ? {} : { model }),
        berth: berth.path,
        platform,
        skills: resolvedSkills.map((s) => s.name),
        // The harness reads its own settings from the account's home (or CODEX_HOME), never
        // from the fleet's stand-in home, so neither does this.
        probe: deps.probe ?? probeProgram,
        ruleCard: cardLines !== null,
        given: givenServers(input.shipClass, reaArgs.length > 0),
      });
      writeLimitsFiles(limits);
    } catch (e) {
      return fail("limits", e);
    }
  }
  // The owner's global instructions go off only when the brief carries the Commander's rule card
  // (task P29.SS5.SH1.T1); with no card the launch is as it was, and they stay.
  const launchLimits =
    limits ??
    (cardLines === null
      ? undefined
      : globalInstructionsOff(input.shipClass.name, { platform }));
  const limitsArgs = launchLimits?.extraArgs ?? [];

  // A fork's arguments, from the conversation copied in for this Berth.
  let forkArgs: string[] = [];
  if (input.fork?.prepare !== undefined)
    try {
      forkArgs = input.fork.prepare(berth.path);
    } catch (e) {
      return fail("fork", e);
    }

  // The model the run uses, for the item's detail (task P10.SS1.SH1.T84).
  // agy keeps the effort in the model's name (`Gemini Hydrogen (Low)`).
  const askModel = limits?.model ?? model;
  let runModel = askModel;
  try {
    const routed =
      deps.routing === undefined || local !== undefined
        ? undefined
        : await deps.routing({
            cls: input.shipClass,
            rank: "commander",
            ship,
            task: item.id,
            berth: berth.path,
            ...(askModel === undefined ? {} : { model: askModel }),
          });
    runModel = routed?.model ?? askModel;
    // Files the route needs in the Berth (Pi's provider file); none holds a key.
    for (const f of routed?.files ?? []) {
      mkdirSync(dirname(f.path), { recursive: true });
      writeFileSync(f.path, f.content);
    }
    const sandbox = sandboxOn
      ? (deps.sandbox?.boundary ?? berthBoundary)({
          berth: berth.path,
          repo,
          className: input.shipClass.name,
          platform: sandboxPlatform,
          ...(deps.home === undefined ? {} : { home: deps.home }),
          ...(process.env.TMPDIR === undefined
            ? {}
            : { temp: [process.env.TMPDIR] }),
        })
      : undefined;
    const launchPlatform = sandbox === undefined ? platform : sandboxPlatform;
    const launchClass = codexDispatchClass(
      input.shipClass,
      launchPlatform,
      message,
    );
    launchedAt = (deps.now ?? Date.now)();
    launched = await launchAgent(
      client,
      launchClass,
      {
        cwd: berth.path,
        name,
        // Every program that can take an MCP server (or Pi's extension, written by its route) gets ask_owner.
        mcpServers: [askMcpServer()],
        ...(sandbox === undefined ? {} : { sandbox }),
        // A route may name the model in its own way (OpenCode's `starfleet/omlx/<model>`).
        // A fork's subcommand (Codex's `fork <id>`) comes before the model, as a resume's does.
        ...((routed?.model ?? askModel) === undefined || forkArgs.length > 0
          ? {}
          : { model: routed?.model ?? askModel }),
        ...(message === undefined ? {} : { message }),
        ...(routed === undefined &&
        localModel === undefined &&
        reaArgs.length === 0 &&
        sessionArgs.length === 0 &&
        forkArgs.length === 0 &&
        limitsArgs.length === 0
          ? {}
          : {
              extraArgs: [
                ...forkArgs,
                ...(forkArgs.length === 0 ||
                (routed?.model ?? askModel) === undefined
                  ? []
                  : [
                      input.shipClass.modelFlag,
                      (routed?.model ?? askModel) as string,
                    ]),
                ...sessionArgs,
                ...(routed?.extraArgs ?? []),
                ...(localModel?.extraArgs ?? []),
                ...reaArgs,
                ...limitsArgs,
              ],
            }),
        // The Commander's own fleetctl reports into this fleet home, whatever copy of fleetctl
        // its PATH finds (task P8.SS1.SH1.T43: an older one would pick the old place on C:).
        env: withLimitsEnv(
          {
            [FLEET_HOME_ENV]: getFleetHome(),
            [COMMANDER_ENV]: item.id,
            ...routed?.env,
            ...localModel?.env,
          },
          launchLimits,
        ),
        // A local route's model, program, settings, key and labels go over the above.
        ...local?.options,
        ...(local?.options.env === undefined
          ? {}
          : {
              env: withLimitsEnv(
                {
                  [FLEET_HOME_ENV]: getFleetHome(),
                  [COMMANDER_ENV]: item.id,
                  ...local.options.env,
                },
                launchLimits,
              ),
            }),
        ...(local === undefined
          ? {}
          : {
              extraArgs: [
                ...sessionArgs,
                ...(local.options.extraArgs ?? []),
                ...reaArgs,
                ...limitsArgs,
              ],
            }),
        labels: {
          ...local?.options.labels,
          ...(localModel === undefined
            ? {}
            : {
                [ROUTE_LABEL]:
                  localModelProvider(model) === "omniroute"
                    ? "starfleet"
                    : "local",
              }),
          ...commanderLabels({
            task: item.id,
            ship,
            spacedock,
            kind,
            space,
            tab,
            show: input.show === true,
          }),
          ...routed?.labels,
        },
        ...(input.readyTimeoutMs === undefined
          ? {}
          : { readyTimeoutMs: input.readyTimeoutMs }),
      },
      {
        sleep: deps.sleep,
        now: deps.now,
        ...(deps.local?.which === undefined ? {} : { which: deps.local.which }),
        ...(deps.probe === undefined ? {} : { probe: deps.probe }),
        warn: (line) => warnings.push(line),
        platform: launchPlatform,
        ...(deps.sandbox?.launch === undefined
          ? {}
          : { sandboxLaunch: deps.sandbox.launch }),
      },
    );
    if (
      input.shipClass.name === "codex" &&
      message !== undefined &&
      launched.message?.started === false
    )
      throw new DispatchError(
        "launch",
        `${input.shipClass.name} did not start working: its brief was not sent`,
      );
  } catch (e) {
    return fail("launch", e);
  }

  // Headless (task P10.SS1.SH1.T171): the window is not asked to name anything, since it shows
  // nothing; launchAgent asked the core to keep the terminal, as the window's adoption did.
  if (input.show === true && deps.window !== undefined) {
    try {
      warnings.push(
        ...(await deps.window({
          terminal: launched.address,
          space: { id: space, name: spacedock },
          tab: { id: tab, name: `${item.id} ${item.title}`.slice(0, 80) },
        })),
      );
    } catch (e) {
      warnings.push(`window: ${problem(e)}`);
    }
  }

  // The native session (task P16.SS1.SH1.T1): fixed above for a class that is given its id,
  // found now for one that makes its own; a class without a resume entry records nothing.
  try {
    let session: string | null = null;
    if (sessionPlan.kind === "none") warnings.push(sessionPlan.say);
    else if (sessionPlan.kind === "fixed") session = sessionPlan.session;
    else {
      const o = { cwd: berth.path, since: launchedAt, home: deps.home };
      session = await (deps.findSession ?? waitForSession)(
        sessionPlan.find,
        o,
        { sleep: deps.sleep, now: deps.now },
      );
      if (session === null)
        warnings.push(
          `${input.shipClass.name}'s native session was not found after launch: nothing recorded`,
        );
    }
    if (session !== null)
      await appendEvent(
        repo,
        {
          kind: SESSION_EVENT,
          data: {
            task: item.id,
            class: input.shipClass.name,
            session,
            berth: berth.path,
            sector: deps.machine ?? thisSector(),
            // The model asked for, so a resume asks the route for the same (task P16.SS1.SH1.T3).
            ...(model === undefined ? {} : { model }),
            // A fork's copied conversation: the token counter's first reading only sets the base.
            ...(input.fork?.prepare === undefined ||
            input.fork.session === undefined
              ? {}
              : { forkOf: input.fork.session }),
          },
        },
        deps.ledger ?? popts,
      );
  } catch (e) {
    warnings.push(`native session not recorded: ${problem(e)}`);
  }

  const mode = await shownMode(
    client,
    input.shipClass,
    launched.address,
    deps.sleep,
  );

  let event: string;
  let labels: Record<string, string>;
  let dispatchRecord: LedgerRecord | undefined;
  try {
    // What the core says now, not what was asked for: this is what `hc get` shows.
    const seen = await client.call("terminal.get", {
      terminal: launched.address,
    });
    labels = seen.labels;
    const r = await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: {
          task: item.id,
          ...(ship === null ? {} : { ship }),
          spacedock,
          class: input.shipClass.name,
          kind,
          terminal: launched.address,
          name,
          berth: berth.path,
          branch: berth.branch,
          commit: berth.head,
          space,
          tab,
          ...(runModel === undefined ? {} : { model: runModel }),
          ...(localModelProvider(runModel) === null
            ? {}
            : { route: localModelProvider(runModel) }),
          ...(resolvedSkills.length === 0
            ? {}
            : { skills: resolvedSkills.map((s) => s.name) }),
          ...(input.template === undefined
            ? {}
            : {
                template: input.template.template.slug,
                template_source: input.template.source,
                // Its outcome counts for the template's route ladder.
                ...(onRoute ? { route_ladder: true } : {}),
                ...((input.template.missingSkills ?? []).length === 0
                  ? {}
                  : { skills_missing: input.template.missingSkills }),
                ...((input.template.installedPlugins ?? []).length === 0
                  ? {}
                  : { plugins_installed: input.template.installedPlugins }),
              }),
          // What a resume starts it with again (task P30.SS1.SH1.T30).
          ...(input.limits === undefined
            ? {}
            : { limits: recordedLimits(input.limits) }),
          ...(reaArgs.length === 0 ? {} : { rea: true }),
          // Only that it had one: a resume starts it the same way. The card's text is never recorded.
          ...(cardLines === null ? {} : { rule_card: true }),
          ...(mode === null ? {} : { permission_mode: mode }),
          machine: deps.machine ?? thisSector(),
          // A Task sent with it is held to the proof's two newer rules (src/task-tried.ts).
          proof_rules: 1,
        },
      },
      deps.ledger ?? popts,
    );
    // The run goes on the plan, which travels, so its verdict counts on whatever machine gives it.
    // Only a Task of a template with a ladder is marked, or one that was before: today's plans stay as they are.
    const marked = runOf(item);
    const laddered = input.template?.template.routes !== undefined;
    if (laddered || marked !== undefined)
      try {
        await markRun(
          repo,
          item.id,
          {
            template:
              input.template?.template.slug ?? (marked?.template as string),
            route: `${input.shipClass.name}:${(onRoute ? model : runModel) ?? "its own model"}`,
            counts: onRoute && laddered,
          },
          popts,
        );
      } catch (e) {
        warnings.push(
          `the run was not marked on the plan, so it will not count for the route ladder: ${problem(e)}`,
        );
      }
    event = r.record.id;
    dispatchRecord = r.record;
    if (input.localRoute !== undefined)
      await appendEvent(
        repo,
        localRunEvent(
          input.shipClass,
          input.localRoute,
          launched.address,
          name,
          local?.tunnel?.address ?? null,
        ),
        deps.ledger ?? popts,
      );
    if (sitrep !== undefined)
      await recordSitrep(repo, item.id, sitrep, deps.ledger ?? popts);
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
  } catch (e) {
    return fail("ledger", e);
  }

  // The plan shows the task as working. A done task is left done; a plan that cannot be
  // written is said, not a reason to stop the agent that is already running.
  try {
    const current = findItem(requirePlan(repo, popts), item.id);
    if (current.status !== "done" && current.status !== "doing")
      await moveItem(repo, item.id, "start", popts);
    // The one plan shows which machine runs the work (task P10.SS1.SH1.T83).
    const here = deps.machine ?? thisSector();
    if (current.status !== "done" && current.machine !== here)
      await setItem(repo, item.id, { machine: here }, popts);
    // The run's agent, harness, worktree, branch, model and start, recorded now (task P10.SS1.SH1.T84).
    if (dispatchRecord !== undefined) {
      const found = asRecorded(fromDispatch(dispatchRecord, here));
      // Accepted research is not accepted build work, so the plan gate has to know which this was.
      if (isScoutStart(repo, item, how)) {
        found.values[GATE_KEYS.dispatchKind] = "scout";
        found.sources[GATE_KEYS.dispatchKind] = "recorded";
      }
      await recordDetail(repo, item.id, found, popts, true, [
        ...RUN_END_KEYS,
        GATE_KEYS.dispatchKind,
      ]);
    }
  } catch (e) {
    warnings.push(
      `the plan does not show ${item.id} as working: ${problem(e)}`,
    );
  }

  if (unsure) {
    const line = `${item.id} started as a scout: template ${input.template?.template.slug} can only read and the Task has no Files line, so whether it must change files is not known. If it must, add a Files line and start it with a template that can write`;
    warnings.push(line);
    try {
      enqueueWake(
        wakeQueuePaths(
          deps.fleetHome ?? deps.sandbox?.fleetHome ?? getFleetHome(popts),
        ),
        {
          id: `unsure-write-${spacedock}-${event}`,
          ts: new Date().toISOString(),
          spacedock,
          state: "check",
          line,
          reason: "unsure-write",
        },
      );
    } catch (e) {
      warnings.push(`the First Mate was not told: ${problem(e)}`);
    }
  }

  return {
    task: item.id,
    ship,
    spacedock,
    address: launched.address,
    name,
    class: input.shipClass.name,
    berth: {
      path: berth.path,
      branch: berth.branch,
      action,
      commit: berth.head,
      ...(startedFrom === undefined ? {} : { base: startedFrom }),
    },
    labels,
    space,
    tab,
    event,
    warnings,
    ...(input.template === undefined
      ? {}
      : {
          template: {
            slug: input.template.template.slug,
            source: input.template.source,
          },
        }),
    ...(resolvedSkills.length === 0
      ? {}
      : {
          skills: resolvedSkills.map((s) => s.name),
          skillsDir: copiedSkillsDir,
        }),
    ...(limits === undefined
      ? {}
      : {
          limits: {
            ...(input.limits?.template === undefined
              ? {}
              : { template: input.limits.template }),
            applied: limits.applied,
            notSupported: limits.notSupported,
          },
        }),
  };
}

// ---------------------------------------------------------------------------
// The window: name the space and tab it made for the terminal

interface AppTerminal {
  terminal?: string;
}
interface AppTab {
  id?: string;
  name?: string;
  terminals?: AppTerminal[];
}
interface AppSpace {
  id?: string;
  name?: string;
  tabs?: AppTab[];
}

export interface HerdrAppOptions {
  platform?: Platform;
  /** Run `herdr-app` with these arguments; returns its stdout. Throws on a failure. Tests pass a fake. */
  run?: (args: string[]) => string;
  /** How long to wait for the window to show the terminal. Default 8000 ms. */
  waitMs?: number;
  /** Rename the tab only while it is still called by a number: a name someone gave it stays. */
  keepGivenTabNames?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function runHerdrApp(program: string): (args: string[]) => string {
  return (args) => {
    const r = spawnSync(program, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 20_000,
    });
    if (r.error) throw r.error;
    if (r.status !== 0)
      throw new Error(
        (r.stderr || r.stdout || `exit code ${r.status}`).trim().split("\n")[0],
      );
    return r.stdout;
  };
}

/**
 * A WindowNamer over the `herdr-app` command line, or undefined when there is no such
 * program. It only reads (`herdr-app ls`) until it finds the terminal in the window, then
 * renames the one space and the one tab the dispatch's own ids name, and only when their
 * names differ. With no window open it reports that and leaves the labels to do the work
 * when a window starts.
 */
export function herdrAppWindow(
  opts: HerdrAppOptions = {},
): WindowNamer | undefined {
  const platform = opts.platform ?? (process.platform as Platform);
  let run = opts.run;
  if (run === undefined) {
    const program = resolveProgram("herdr-app", {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    });
    if (program === undefined) return undefined;
    run = runHerdrApp(program);
  }
  const app = run;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  return async (req) => {
    const warnings: string[] = [];
    const deadline = now() + (opts.waitMs ?? 8000);
    let found: { space: AppSpace; tab: AppTab } | undefined;
    let lastError: string | undefined;
    for (;;) {
      try {
        const listed = JSON.parse(app(["ls"])) as { spaces?: AppSpace[] };
        for (const space of listed.spaces ?? [])
          for (const tab of space.tabs ?? [])
            if ((tab.terminals ?? []).some((t) => t.terminal === req.terminal))
              found = { space, tab };
        lastError = undefined;
      } catch (e) {
        lastError = problem(e);
      }
      if (found !== undefined || now() >= deadline) break;
      await sleep(500);
    }
    if (found === undefined) {
      warnings.push(
        lastError === undefined
          ? `the Herdr window does not show ${req.terminal} yet; the ${LABEL_HERDR_SPACE} and ${LABEL_HERDR_TAB} labels will place it`
          : `no Herdr window to name the space and tab in (${lastError}); the labels will place the terminal when one opens`,
      );
      return warnings;
    }
    const rename = (command: string, id: string, name: string): void => {
      try {
        app(["do", command, "--id", id, "--name", name]);
      } catch (e) {
        warnings.push(`${command} ${id}: ${problem(e)}`);
      }
    };
    // Only the space and tab this dispatch named by id are touched.
    if (found.space.id === req.space.id && found.space.name !== req.space.name)
      rename("space.rename", req.space.id, req.space.name);
    if (
      found.tab.id === req.tab.id &&
      found.tab.name !== req.tab.name &&
      (!opts.keepGivenTabNames || /^\d+$/.test(found.tab.name ?? ""))
    )
      rename("tab.rename", req.tab.id, req.tab.name);
    return warnings;
  };
}
