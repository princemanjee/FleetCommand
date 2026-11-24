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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { AdapterError, findShipClass, launchAgent } from "./adapters.ts";
import { getFleetHome } from "./fleet-home.ts";
import {
  herdrAppWindow,
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
  type WindowNamer,
} from "./dispatch.ts";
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
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import { startWatcherBackground } from "./watch-cli.ts";
import { FIRST_MATE_ROLE, ROLE_LABEL } from "./wake-queue.ts";

export const HQ_USAGE = `Usage: fleetctl hq [--class C] [--model M] [--cwd DIR] [--json]
  Starts the First Mate in Herdr in its own folder with its contract loaded and one watcher
  running, or, when a First Mate terminal already exists, focuses it.
  --cwd DIR  the folder the First Mate starts in, outside any repo (default: the fleet home)`;

/** The terminal's name: `first-mate`. */
export const FIRST_MATE_NAME = "first-mate";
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
  /** The supervisor contract to copy (default: docs/supervisor-contract.md of this program). */
  contractFile?: string;
}

/** The instruction that loads the contract. */
export function contractMessage(): string {
  return "You are the First Mate. Read AGENTS.md in this folder now: it is your whole job description and you follow it exactly. Then run `fleetctl recover` and `fleetctl bearings` and report to the Fleet Admiral in plain words.";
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

/** The supervisor contract's file name, in the repo's docs/ and beside a release binary. */
const CONTRACT_NAME = "supervisor-contract.md";

/**
 * The supervisor contract shipped with this program: docs/ of the checkout when it runs from
 * source, else the copy the release puts beside the binary. Undefined when neither exists.
 */
export function supervisorContractFile(opts: {
  /** `import.meta.dir` of the running program. */
  srcDir: string;
  /** `process.execPath` of the running program. */
  execPath: string;
  exists?: (file: string) => boolean;
}): string | undefined {
  const p = { platform: process.platform as Platform };
  const exists = opts.exists ?? existsSync;
  return [
    joinPath(p, opts.srcDir, "..", "docs", CONTRACT_NAME),
    joinPath(p, opts.execPath, "..", CONTRACT_NAME),
  ].find(exists);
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

/**
 * Make `dir` the First Mate's folder: the supervisor contract as AGENTS.md, and a CLAUDE.md
 * that loads it. Returns a problem in plain words, or undefined when the folder is ready.
 */
export function prepareFirstMateFolder(
  dir: string,
  contractFile: string,
): string | undefined {
  const p = { platform: process.platform as Platform };
  if (!existsSync(contractFile))
    return `the supervisor contract was not found at ${contractFile}`;
  if (insideRepo(dir))
    return `${dir} is inside a repo, and the First Mate starts only outside one (default: the fleet home); pass --cwd with a folder outside any repo`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    joinPath(p, dir, "AGENTS.md"),
    `<!-- Written by \`fleetctl hq\` from FleetCommand's docs/supervisor-contract.md on every start of the First Mate; edit that file, not this copy. -->\n\n${readFileSync(contractFile, "utf8")}`,
  );
  writeFileSync(joinPath(p, dir, "CLAUDE.md"), "@AGENTS.md\n");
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
    const cls = findShipClass(parsed.cls ?? "claude-code");
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const watcher =
      o.watcher ??
      (async () => {
        const r = await startWatcherBackground(getFleetHome());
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
    if (mate === undefined) {
      // Its own folder under the fleet home, away from the fleet home's files (secrets.json).
      const dir =
        parsed.cwd ??
        joinPath(
          { platform: process.platform as Platform },
          getFleetHome(),
          FIRST_MATE_NAME,
        );
      const contract =
        o.contractFile ??
        supervisorContractFile({
          srcDir: import.meta.dir,
          execPath: process.execPath,
        }) ??
        `docs/${CONTRACT_NAME} (not found in this checkout or beside ${process.execPath})`;
      const problem = prepareFirstMateFolder(dir, contract);
      if (problem !== undefined) {
        o.err(`fleetctl hq: ${problem}`);
        return 1;
      }
      try {
        const l = await launchAgent(client, cls, {
          cwd: dir,
          name: FIRST_MATE_NAME,
          model: parsed.model,
          ...(o.harness === undefined
            ? {}
            : { program: o.harness.program, extraArgs: o.harness.args }),
          message: contractMessage(),
          labels: firstMateLabels(),
        });
        mate = l.terminal;
        launched = true;
      } catch (e) {
        // A run that started at the same moment may have won: attach to it.
        mate = await listMate();
        if (mate === undefined) throw e;
      }
    }
    const warnings: string[] = [];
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
          herdrAppWindow({ waitMs: launched || place.placed ? 8000 : 1500 }));
    if (namer !== undefined && space !== undefined && tab !== undefined) {
      // Best effort, and only the space and tab with the First Mate's own ids are renamed.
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
        action: launched ? "started" : "attached",
        space: space ?? null,
        tab: tab ?? null,
        placed: launched || place.placed,
        warnings,
      },
      launched
        ? `started the First Mate as ${mate.address}, with its contract loaded and the watcher running`
        : place.placed
          ? `attached to the First Mate at ${mate.address} and gave it its place in the Herdr window (space ${space}, tab ${tab}) without restarting it`
          : `attached to the First Mate at ${mate.address}`,
    );
    for (const x of warnings) o.err(`fleetctl hq: ${x}`);
    return warnings.some((x) => x.startsWith("watcher:")) ? 1 : 0;
  } catch (e) {
    // Every failure carries its kind, like the other commands do (B24r).
    if (e instanceof HcCoreNotRunningError)
      o.err(`fleetctl hq: core_not_running: ${e.message}`);
    else if (e instanceof HcRpcError)
      o.err(`fleetctl hq: ${e.kind ?? "rpc_error"}: ${e.message}`);
    else if (e instanceof AdapterError)
      o.err(`fleetctl hq: ${e.kind}: ${e.message}`);
    else if (e instanceof HcError) o.err(`fleetctl hq: hc_error: ${e.message}`);
    else throw e;
    return 1;
  } finally {
    session?.close();
  }
}
