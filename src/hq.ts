// `fleetctl hq` (plan task 56): start or attach the First Mate. The First Mate is one
// terminal in herdr-core labelled `fleet.role=first-mate` (the label the wake delivery looks
// for). The first run writes the supervisor contract (docs/supervisor-contract.md) into the
// First Mate's own folder, the fleet home, as AGENTS.md with a CLAUDE.md that loads it,
// launches the harness there, sends it the instruction to read it and makes sure one watcher
// runs; a later run finds the labelled terminal and focuses it in the Herdr window instead of
// opening another. It starts no core. The First Mate never starts inside a repo, where the
// repo's own contract tells every session it is an agent working one task.
//
// The Herdr window places a terminal only by its `herdr.space` and `herdr.tab` labels, so the
// First Mate carries both (space `fleet-hq`, tab `first-mate`) and the core is asked to keep
// it, the way `fleetctl dispatch` places a Commander. A First Mate that is already running
// without them gets them added in place: it is never restarted.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  AdapterError,
  CLASS_LABEL,
  findShipClass,
  isPromptShell,
  launchAgent,
} from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import { CharterError, charterFile, loadCharter } from "./charter.ts";
import {
  herdrAppWindow,
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
  type WindowNamer,
} from "./dispatch.ts";
import {
  bringFirstMateBack,
  contractMessage,
  FIRST_MATE_NAME,
} from "./first-mate-back.ts";
import { addHooks } from "./claude-hooks.ts";
import { fleetCommandRepo, getFleetHome } from "./fleet-home.ts";
import {
  createHcClient,
  type HcClient,
  HcError,
  HcRpcError,
} from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import {
  builtBlockSection,
  type LevelLaunch,
  type LevelReport,
  LevelTemplateError,
  levelBuiltLines,
  levelLaunch,
  levelReportLines,
  loadLevelTemplate,
} from "./level-template.ts";
import {
  fsIsFile,
  joinPath,
  type Platform,
  resolveProgram,
  stripBom,
} from "./paths.ts";
import { SUPERVISOR_CONTRACT } from "./supervisor-contract.generated.ts";
import type { PluginInstaller } from "./template-skills.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { FIRST_MATE_ROLE, ROLE_LABEL, STEP_EVENTS } from "./wake-queue.ts";
import { startWatcherTerminal } from "./watch-cli.ts";
import { watcherPaths } from "./watcher.ts";

export { contractMessage, FIRST_MATE_NAME };

export const HQ_USAGE = `Usage: fleetctl hq [--class C] [--model M] [--cwd DIR] [--json]
  Starts the First Mate in Herdr in its own folder with its contract loaded and one watcher
  running, or, when a First Mate terminal already exists, focuses it. A new First Mate is built
  from the machine agent template (fleetctl agent template show machine; FleetCommand's own copy
  wins). --class and --model change this run only.
  --cwd DIR  the folder the First Mate starts in: the fleet home or outside every repo (default: the fleet home's first-mate/)`;

/** The Herdr space and tab the First Mate is shown in, and the name both are given. */
export const FIRST_MATE_SPACE = "fleet-hq";
export const FIRST_MATE_TAB = "first-mate";
export const FIRST_MATE_TITLE = "First Mate";

/** The labels a First Mate's terminal carries: its role and its place in the Herdr window. */
export function firstMateLabels(): Record<string, string> {
  return {
    [ROLE_LABEL]: FIRST_MATE_ROLE,
    [LABEL_HERDR_SPACE]: FIRST_MATE_SPACE,
    [LABEL_HERDR_TAB]: FIRST_MATE_TAB,
  };
}

export interface HqOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /**
   * Names the window's space and tab "First Mate". Undefined means the `herdr-app` command
   * line, when there is one; null leaves the window's own names.
   */
  window?: WindowNamer | null;
  /** Show the terminal in the Herdr window; returns a warning when it could not. */
  focus?: (address: string) => string | undefined;
  /** Make sure one watcher runs; returns a warning when it could not. */
  watcher?: () => Promise<string | undefined>;
  /** A program to run in place of the Ship Class's own (tests use a stand-in harness). */
  harness?: { program: string; args: string[] };
  /**
   * The user's home folder (tests): where the First Mate's conversations are looked for and the
   * template's skills are looked up; default: the user's.
   */
  home?: string;
  /** A supervisor contract file to copy in place of the built-in one (tests). */
  contractFile?: string;
  /** The charter the owner's standing orders are read from (tests); default: the fleet home's repo charter. */
  charterFile?: string;
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  install?: PluginInstaller | false;
}

/**
 * The model, program and arguments of the First Mate's launch: its template's model and the
 * template's launch arguments. A stand-in program's own arguments come first, so with one the
 * model follows them as an argument and is not left to the launch to place.
 */
export function firstMateLaunchOptions(
  modelFlag: string,
  lim: Pick<LevelLaunch, "model" | "extraArgs">,
  harness?: { program: string; args: string[] },
): { model?: string; program?: string; extraArgs: string[] } {
  if (harness === undefined)
    return {
      ...(lim.model === undefined ? {} : { model: lim.model }),
      extraArgs: lim.extraArgs,
    };
  return {
    program: harness.program,
    extraArgs: [
      ...harness.args,
      ...(lim.model === undefined ? [] : [modelFlag, lim.model]),
      ...lim.extraArgs,
    ],
  };
}

/** What the First Mate of a machine holds, in place of `{task}` in its template's role. */
export const FIRST_MATE_SUBJECT = "this machine";

/**
 * The program that runs in the First Mate's shell, once the core names it: a terminal that reports no status, whose own
 * program is a shell, with something else in the foreground. The core names it a moment after the system does, and `hq`
 * says the same before and after (task P32.SS1.SH2.T13).
 */
function namedInShell(t: Terminal): string | undefined {
  const argv = t.foreground?.argv ?? undefined;
  if (t.status || !isPromptShell(t.argv) || isPromptShell(argv))
    return undefined;
  return argv?.[0]?.split(/[\\/]/).at(-1);
}

/** A live First Mate terminal in the list, if any. */
export function findFirstMate(terminals: Terminal[]): Terminal | undefined {
  return terminals.find(
    (t) => t.labels?.[ROLE_LABEL] === FIRST_MATE_ROLE && t.state !== "finished",
  );
}

/**
 * Give a First Mate its place in the Herdr window: add whichever of the two window labels it
 * lacks and ask the core to keep it. A label that is already there is left as it is (someone
 * may have moved the terminal), and the terminal is never restarted. Returns the terminal as
 * the core reports it afterwards, whether a label was added, and one warning per step that
 * could not be done.
 */
export async function placeFirstMate(
  client: Pick<HcClient, "call">,
  mate: Terminal,
): Promise<{ terminal: Terminal; placed: boolean; warnings: string[] }> {
  const warnings: string[] = [];
  let terminal = mate;
  let placed = false;
  const missing: Record<string, string> = {};
  for (const [key, value] of [
    [LABEL_HERDR_SPACE, FIRST_MATE_SPACE],
    [LABEL_HERDR_TAB, FIRST_MATE_TAB],
  ] as const)
    if (!mate.labels?.[key]) missing[key] = value;
  if (Object.keys(missing).length > 0) {
    try {
      terminal = await client.call("terminal.label", {
        terminal: mate.address,
        labels: missing,
      });
      placed = true;
    } catch (e) {
      warnings.push(
        `could not add the ${Object.keys(missing).join(" and ")} label${Object.keys(missing).length === 1 ? "" : "s"} that place it in the Herdr window: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (terminal.keep !== true) {
    try {
      terminal = await client.call("terminal.keep", {
        terminal: mate.address,
        keep: true,
      });
    } catch (e) {
      warnings.push(
        `could not ask the core to keep it: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  return { terminal, placed, warnings };
}

function focusInHerdrApp(address: string): string | undefined {
  const platform = process.platform as Platform;
  const program = resolveProgram("herdr-app", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
  if (program === undefined) return "no Herdr window to focus it in";
  const r = spawnSync(program, ["do", "pane.focus", "--terminal", address], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (r.error || r.status !== 0)
    return `could not focus it in the Herdr window: ${(r.stderr || r.stdout || String(r.error)).trim().split("\n")[0]}`;
  return undefined;
}

/** Whether `dir` or a folder above it is a git repository. */
function insideRepo(dir: string): boolean {
  const p = { platform: process.platform as Platform };
  let d = joinPath(p, dir);
  for (;;) {
    if (existsSync(joinPath(p, d, ".git"))) return true;
    const up = joinPath(p, d, "..");
    if (up === d) return false;
    d = up;
  }
}

/** Whether `dir` is the fleet home or a folder in it (the fleet home is ignored by git). */
export function insideFleetHome(
  dir: string,
  fleetHome: string = getFleetHome(),
): boolean {
  const k = (s: string): string => {
    const n = s.replaceAll("\\", "/").replace(/\/+$/, "");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const d = k(dir);
  const h = k(fleetHome);
  return h !== "" && (d === h || d.startsWith(`${h}/`));
}

/** Whether the First Mate may not start in `dir`: inside a repo, unless in the fleet home. */
function outOfBounds(dir: string): boolean {
  return insideRepo(dir) && !insideFleetHome(dir);
}

/**
 * The CLAUDE.md files above `dir` that Claude Code would load into the First Mate: the
 * FleetCommand repo's agent contract among them, once the fleet home lives in that repo.
 * Every folder above `dir` gives `CLAUDE.md` and `CLAUDE.local.md`, and, except the user's
 * own home (whose `.claude/` holds the owner's global instructions), `.claude/CLAUDE.md` and
 * `.claude/rules/**`. Forward slashes, as Claude Code matches them.
 */
export function outerClaudeMdFiles(
  dir: string,
  home: string = homedir(),
): string[] {
  const p = { platform: process.platform as Platform };
  const fwd = (s: string): string => s.replaceAll("\\", "/");
  const same = (a: string, b: string): boolean =>
    process.platform === "win32"
      ? fwd(a).toLowerCase() === fwd(b).toLowerCase()
      : fwd(a) === fwd(b);
  const out: string[] = [];
  let d = joinPath(p, dir, "..");
  for (;;) {
    const base = fwd(d).replace(/\/+$/, "");
    out.push(`${base}/CLAUDE.md`, `${base}/CLAUDE.local.md`);
    if (!same(d, home))
      out.push(`${base}/.claude/CLAUDE.md`, `${base}/.claude/rules/**`);
    const up = joinPath(p, d, "..");
    if (up === d) break;
    d = up;
  }
  return out;
}

/**
 * Keep the CLAUDE.md files above `dir` out of the First Mate (`claudeMdExcludes` in the
 * folder's `.claude/settings.json`), keeping every other setting. Without it a First Mate in
 * the fleet home inside the FleetCommand repo would read that repo's agent contract.
 */
export function excludeOuterClaudeMd(dir: string): void {
  const p = { platform: process.platform as Platform };
  const folder = joinPath(p, dir, ".claude");
  const file = joinPath(p, folder, "settings.json");
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(stripBom(readFileSync(file, "utf8")));
      if (parsed !== null && typeof parsed === "object") settings = parsed;
    } catch {
      // unreadable settings are replaced
    }
  }
  const had = Array.isArray(settings.claudeMdExcludes)
    ? (settings.claudeMdExcludes as unknown[]).filter(
        (x): x is string => typeof x === "string",
      )
    : [];
  const want = outerClaudeMdFiles(dir);
  const next = [...had, ...want.filter((w) => !had.includes(w))];
  if (next.length === had.length && Array.isArray(settings.claudeMdExcludes))
    return;
  settings.claudeMdExcludes = next;
  mkdirSync(folder, { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(
    file,
    `${JSON.stringify(settings, null, 2)}
`,
  );
}

/**
 * Make `dir` the First Mate's folder: the supervisor contract as AGENTS.md, and a CLAUDE.md
 * that loads it. The contract is the one built into this program (docs/supervisor-contract.md
 * when it was built), unless `contractFile` names another. Returns a problem in plain words,
 * or undefined when the folder is ready.
 */
/** The Stop hook the First Mate relies on: it hands queued wakes over when a turn ends. */
export const WAKE_HOOK_COMMAND = "fleetctl wake hook";
/** The SessionStart hook: a new or compacted First Mate session gets the full set of lessons with its next wake. */
export const WAKE_COMPACT_COMMAND = "fleetctl wake compact";
/** The UserPromptSubmit hook: what the owner types in the First Mate's terminal is kept at once (src/typed-lines.ts). */
export const WAKE_TYPED_COMMAND = "fleetctl wake typed";

/**
 * Put `fleetctl wake hook` in the First Mate folder's `.claude/settings.json` as a Stop hook, and
 * `fleetctl wake compact` as a SessionStart hook (plan task P15.SS3.SH1.T1: the lessons block is sent in
 * full again after a new start or a compaction) and `fleetctl wake typed` as a UserPromptSubmit hook, keeping every other setting and hook, and adding nothing a
 * second time. `wake hook` also runs after each step, so what waits is told then and not only when a long turn ends
 * (task P30.SS2.SH5.T2). Without the Stop hook a working Claude Code First Mate is never woken: delivery leaves wakes
 * to it.
 */
export function installFirstMateHook(dir: string): void {
  addHooks(dir, [
    ["Stop", WAKE_HOOK_COMMAND],
    ...STEP_EVENTS.map((e) => [e, WAKE_HOOK_COMMAND] as const),
    ["SessionStart", WAKE_COMPACT_COMMAND],
    ["UserPromptSubmit", WAKE_TYPED_COMMAND],
  ]);
}

/**
 * The hooks a First Mate's folder made by an older fleetctl lacks. Only in a folder that has our Stop hook, and never
 * in settings that cannot be read: those are the owner's to mend, and writing would lose them.
 */
export function ensureFirstMateHooks(dir: string): void {
  const p = { platform: process.platform as Platform };
  let hooks: { Stop?: unknown } | undefined;
  try {
    hooks = JSON.parse(
      stripBom(
        readFileSync(joinPath(p, dir, ".claude", "settings.json"), "utf8"),
      ),
    )?.hooks;
  } catch {
    return;
  }
  const stops = Array.isArray(hooks?.Stop) ? hooks.Stop : [];
  if (
    stops.some((g) =>
      (g as { hooks?: { command?: string }[] })?.hooks?.some(
        (h) => h.command === WAKE_HOOK_COMMAND,
      ),
    )
  )
    installFirstMateHook(dir);
}

/**
 * The owner's standing orders as the section that ends the First Mate's AGENTS.md, or "" when
 * there are none. The orders come from the charter's `[owner_orders] orders`, word for word.
 */
export function ownerOrdersSection(orders: readonly string[]): string {
  if (orders.length === 0) return "";
  return [
    "## Owner's standing orders",
    "",
    "The Fleet Admiral's standing orders, from the charter's `[owner_orders]` (`fleetctl hq` writes them here on every start). They are explicit instructions from the Fleet Admiral and hold in every session: where one differs from a rule above, the order wins. They never lift a safety boundary: an action that is destructive, irreversible or security-sensitive, spends money or needs a credential still waits for the Fleet Admiral to name it, and prime directives 1 to 3 still hold.",
    "",
    ...orders.map((o) => `- ${o}`),
    "",
  ].join("\n");
}

/**
 * The owner's standing orders from the charter beside the fleet home (the FleetCommand repo's
 * `.fleet/ops.toml`), or from `file` when given. A missing charter means none; a charter that
 * does not pass the check is a problem in plain words, so the First Mate never starts without
 * orders the owner wrote.
 */
export function readOwnerOrders(
  file?: string,
): { orders: string[] } | { problem: string } {
  const target = file ?? charterFile(getFleetHome());
  if (!existsSync(target)) return { orders: [] };
  try {
    return { orders: loadCharter(target).charter.owner_orders };
  } catch (e) {
    if (e instanceof CharterError)
      return {
        problem: `the charter at ${target} does not pass the check, so the owner's standing orders cannot be read: ${e.problems[0]}`,
      };
    throw e;
  }
}

export function prepareFirstMateFolder(
  dir: string,
  contractFile?: string,
  ownerOrders: readonly string[] = [],
  /** The "How you are built" block of the First Mate's template: the contract's last section. */
  built: readonly string[] = [],
): string | undefined {
  const p = { platform: process.platform as Platform };
  if (contractFile !== undefined && !existsSync(contractFile))
    return `the supervisor contract was not found at ${contractFile}`;
  const contract =
    contractFile === undefined
      ? SUPERVISOR_CONTRACT
      : readFileSync(contractFile, "utf8");
  if (outOfBounds(dir))
    return `${dir} is inside a repo, and the First Mate starts only in the fleet home or outside every repo (default: the fleet home); pass --cwd with such a folder`;
  mkdirSync(dir, { recursive: true });
  const orders = [
    ownerOrdersSection(ownerOrders),
    built.length === 0 ? "" : builtBlockSection(built),
  ]
    .filter((s) => s !== "")
    .join("\n");
  refuseRealWrite(joinPath(p, dir, "AGENTS.md"), "the real fleet home");
  writeFileSync(
    joinPath(p, dir, "AGENTS.md"),
    `<!-- Written by \`fleetctl hq\` from FleetCommand's docs/supervisor-contract.md and the charter's [owner_orders] on every start of the First Mate; edit those, not this copy. -->\n\n${contract}${orders === "" ? "" : `${contract.endsWith("\n") ? "" : "\n"}\n${orders}`}`,
  );
  refuseRealWrite(joinPath(p, dir, "CLAUDE.md"), "the real fleet home");
  writeFileSync(joinPath(p, dir, "CLAUDE.md"), "@AGENTS.md\n");
  installFirstMateHook(dir);
  if (insideRepo(dir)) excludeOuterClaudeMd(dir);
  return undefined;
}

function parse(
  args: string[],
): { cls?: string; model?: string; cwd?: string; json: boolean } | undefined {
  const r: { cls?: string; model?: string; cwd?: string; json: boolean } = {
    json: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.split(/=(.*)/s, 2) as [string, string?];
    if (a === "--json") r.json = true;
    else if (key === "--class" || key === "--model" || key === "--cwd") {
      const v = inline ?? args[++i];
      if (v === undefined) return undefined;
      if (key === "--class") r.cls = v;
      else if (key === "--model") r.model = v;
      else r.cwd = v;
    } else return undefined;
  }
  return r;
}

/** Run `fleetctl hq`; returns the exit code. */
export async function runHqCommand(
  args: string[],
  o: HqOptions,
): Promise<number> {
  const parsed = parse(args);
  if (parsed === undefined) {
    o.err(HQ_USAGE);
    return 1;
  }
  const say = (value: Record<string, unknown>, text: string): void =>
    o.out(parsed.json ? JSON.stringify(value) : text);
  let session: HcSession | undefined;
  try {
    // An unknown --class is said before the core is reached.
    if (parsed.cls !== undefined) findShipClass(parsed.cls);
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const watcher =
      o.watcher ??
      (async () => {
        const r = await startWatcherTerminal(client, getFleetHome());
        return r.ok ? undefined : r.problem;
      });
    const listMate = async (): Promise<Terminal | undefined> =>
      findFirstMate(
        (
          await client.call("terminal.list", {
            labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
          })
        ).terminals,
      );

    let mate = await listMate();
    let launched = false;
    let built: LevelReport | undefined;
    let resumed = false;
    let inShell: string | undefined;
    const warnings: string[] = [];
    // Its program was lost and the core put a shell in its place (task P30.SS1.SH1.T95): no First Mate to attach to.
    if (mate !== undefined && onlyShellIn(mate)) {
      const back = await bringFirstMateBack(
        client,
        watcherPaths(getFleetHome()).dir,
        {
          asked: true,
          ...(o.home === undefined ? {} : { home: o.home }),
          ...(o.harness === undefined ? {} : { harness: o.harness }),
        },
      );
      if (back.did === "started") {
        mate = back.terminal;
        launched = true;
        resumed = back.how === "resume";
        warnings.push(...back.warnings);
      } else if (back.did === "held") {
        mate = back.terminal;
        inShell = back.why;
      } else if (back.did === "failed") {
        o.err(
          `fleetctl hq: the First Mate's program was lost and could not be started again: ${back.why}`,
        );
        return 1;
      } else mate = await listMate(); // the watcher was first
    } else if (mate !== undefined) {
      const program = namedInShell(mate);
      if (program !== undefined)
        inShell = `${program} runs in the shell in its terminal`;
    }
    if (mate === undefined) {
      // The First Mate's agent template (FleetCommand's own copy wins): its class and model
      // unless named here for this run, and its effort, skills and tools on the launch.
      const build = loadLevelTemplate("machine", {
        repoRoot: fleetCommandRepo(getFleetHome()) ?? undefined,
        ...(parsed.cls === undefined ? {} : { class: parsed.cls }),
        ...(parsed.model === undefined ? {} : { model: parsed.model }),
        ...(o.home === undefined ? {} : { home: o.home }),
        install: o.install,
      });
      const cls = findShipClass(build.className);
      // Its own folder under the fleet home, away from the fleet home's files (secrets.json).
      const dir =
        parsed.cwd ??
        joinPath(
          { platform: process.platform as Platform },
          getFleetHome(),
          FIRST_MATE_NAME,
        );
      const owner = readOwnerOrders(o.charterFile);
      if ("problem" in owner) {
        o.err(`fleetctl hq: ${owner.problem}`);
        return 1;
      }
      const problem = prepareFirstMateFolder(
        dir,
        o.contractFile,
        owner.orders,
        levelBuiltLines(build, FIRST_MATE_SUBJECT),
      );
      if (problem !== undefined) {
        o.err(`fleetctl hq: ${problem}`);
        return 1;
      }
      try {
        const lim = levelLaunch(cls, build);
        const l = await launchAgent(client, cls, {
          cwd: dir,
          name: FIRST_MATE_NAME,
          ...firstMateLaunchOptions(cls.modelFlag, lim, o.harness),
          env: lim.env({}),
          message: contractMessage(),
          labels: firstMateLabels(),
        });
        mate = l.terminal;
        launched = true;
        built = lim.report;
        warnings.push(...build.warnings);
      } catch (e) {
        // A run that started at the same moment may have won: attach to it.
        mate = await listMate();
        if (mate === undefined) throw e;
      }
    }
    if (
      !launched &&
      mate.labels?.[CLASS_LABEL] === "claude-code" &&
      !outOfBounds(mate.cwd)
    ) {
      // A First Mate started before the hook existed: its settings get it now (a session
      // already running reads them on its next start).
      try {
        installFirstMateHook(mate.cwd);
      } catch (e) {
        warnings.push(
          `stop hook: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    // Its place in the window: the labels a First Mate started before this rule lacks, and
    // the core's keep. The terminal keeps running; nothing is restarted.
    const place = await placeFirstMate(client, mate);
    mate = place.terminal;
    warnings.push(...place.warnings);
    const space = mate.labels?.[LABEL_HERDR_SPACE];
    const tab = mate.labels?.[LABEL_HERDR_TAB];
    const w = await watcher();
    if (w !== undefined) warnings.push(`watcher: ${w}`);
    // A terminal placed just now needs a moment to show in the window; one placed earlier
    // is there already, so a closed window is not waited for as long.
    const namer =
      o.window === null
        ? undefined
        : (o.window ??
          herdrAppWindow({
            waitMs: launched || place.placed ? 8000 : 1500,
            keepGivenTabNames: true,
          }));
    if (namer !== undefined && space !== undefined && tab !== undefined) {
      // Best effort, and only the space and tab with the First Mate's own ids are renamed; a
      // tab name the owner gave stays.
      try {
        warnings.push(
          ...(await namer({
            terminal: mate.address,
            space: { id: FIRST_MATE_SPACE, name: FIRST_MATE_TITLE },
            tab: { id: FIRST_MATE_TAB, name: FIRST_MATE_TITLE },
          })),
        );
      } catch (e) {
        warnings.push(`window: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const f = (o.focus ?? focusInHerdrApp)(mate.address);
    if (f !== undefined) warnings.push(f);
    say(
      {
        address: mate.address,
        action: resumed ? "resumed" : launched ? "started" : "attached",
        space: space ?? null,
        tab: tab ?? null,
        placed: launched || place.placed,
        ...(inShell === undefined ? {} : { left_alone: inShell }),
        warnings,
        ...(built === undefined ? {} : { template: built }),
      },
      inShell !== undefined
        ? `attached to the First Mate's terminal at ${mate.address} and started nothing: ${inShell}. End that program and the First Mate is started again`
        : resumed
          ? `started the First Mate again as ${mate.address}, in its last conversation`
          : launched
            ? `started the First Mate as ${mate.address}, with its contract loaded and the watcher running`
            : place.placed
              ? `attached to the First Mate at ${mate.address} and gave it its place in the Herdr window (space ${space}, tab ${tab}) without restarting it`
              : `attached to the First Mate at ${mate.address}`,
    );
    if (!parsed.json) for (const line of levelReportLines(built)) o.out(line);
    for (const x of warnings) o.err(`fleetctl hq: ${x}`);
    return warnings.some((x) => x.startsWith("watcher:")) ? 1 : 0;
  } catch (e) {
    // Every failure carries its kind, like the other commands do (B24r).
    if (e instanceof HcCoreNotRunningError)
      o.err(`fleetctl hq: core_not_running: ${e.message}`);
    else if (e instanceof HcRpcError)
      o.err(`fleetctl hq: ${e.kind ?? "rpc_error"}: ${e.message}`);
    else if (e instanceof AdapterError || e instanceof LevelTemplateError)
      o.err(`fleetctl hq: ${e.kind}: ${e.message}`);
    else if (e instanceof HcError) o.err(`fleetctl hq: hc_error: ${e.message}`);
    else throw e;
    return 1;
  } finally {
    session?.close();
  }
}
