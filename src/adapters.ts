// Ship Class adapters (plan task 44): launching Claude Code and Codex. A Ship
// Class is the blueprint's name for a harness; an adapter is a plain data entry
// (program, fixed arguments, the flag that picks a model, the cheapest model,
// environment, trust prompts), so a third harness is one more entry in
// SHIP_CLASSES. The launch goes through the terminal operations over the typed
// herdr-core client (src/herdr/terminal.ts): the program is always an argument
// list, never a shell line. Whether the agent is working or idle is what the
// core reports for the terminal (`status`, from the program's own OSC 7501
// report); the screen is read only to answer a trust prompt, which no status
// word describes. Standard library only.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_LABEL, modelOf, routeOf } from "./agent-model.ts";
import { type StopOptions, type Stopped, stopTerminal } from "./agent-tree.ts";
import { headlessPlaced } from "./agent-window.ts";
import {
  AGY_PROBE_TIMEOUT_MS,
  agyMaySignIn,
  agyProbeEnv,
  agySignedInHere,
  isAgyProgram,
} from "./agy-guard.ts";
import {
  ASK_DESCRIPTION,
  ASK_INPUT_SCHEMA,
  ASK_TOOL,
  REPORT_DESCRIPTION,
  REPORT_INPUT_SCHEMA,
  REPORT_TOOL,
  REPORT_TOOL_STATES,
} from "./ask-schema.ts";
import {
  type BerthBoundary,
  SANDBOX_LABEL,
  sandboxedArgv,
  sandboxedClassArgs,
} from "./berth-sandbox.ts";
import type { WindowsLaunchDeps } from "./berth-sandbox-windows.ts";
import { getFleetHome, readFleetSettings, thisSector } from "./fleet-home.ts";
import {
  agyLimits,
  claudeLimits,
  codexLimits,
  type HarnessLimits,
  type LimitsContext,
  type LimitsLaunch,
  opencodeLimits,
  piLimits,
  unsupportedLimits,
} from "./harness-limits.ts";
import {
  type HcClient,
  HcError,
  HcRpcError,
  HcTimeoutError,
} from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { linuxLaunchEnv } from "./linux-launch-env.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  claudeModeArgs,
  claudeRecordedMode,
  claudeShownMode,
} from "./permission-mode.ts";
import { type FoundProgram, findProgram } from "./program-path.ts";
import { selfCommand } from "./self-command.ts";
import { caLaunchEnv } from "./starfleet-tls.ts";
import { runningTest } from "./test-guard.ts";
import { lowerTreePriority } from "./work-priority.ts";

/** Where a harness keeps its session transcripts, and how to tell one turn in them. */
export interface TranscriptLocation {
  /** The folder holding the transcript files (`.jsonl`, searched recursively). */
  dir: string;
  /** The turn a parsed line records: an id (one turn is counted once per id), `""` for a turn with no id, or undefined for a line that is no turn. */
  turnId(line: unknown): string | undefined;
}

/** A question a harness asks before it will work, and the keys that answer it. */
export interface TrustPrompt {
  /** Text that identifies the prompt on screen (matched ignoring case). */
  text: string;
  /** The keys that accept it (`enter`, `y`, ...). */
  keys: string[];
  /**
   * For a menu whose first entry is the safe default (Claude Code's folder-trust check
   * starts on "No, exit"): the entry to select before `keys` are pressed, and the key that
   * moves the selection. The keys are pressed only once the screen shows that entry
   * selected, so a move the harness lost is made again and Enter can never accept the
   * wrong entry.
   */
  select?: { choice: string; key: string };
}

/** What a harness needs to send its model requests through StarFleet Command. */
export interface RoutingInput {
  /** StarFleet Command's address as reached from the agent's Sector (no trailing slash). */
  baseUrl: string;
  /** The API key the requests carry. It goes in the environment only. */
  key: string;
  /** The id to tag requests with, as the session header; omit to send none. */
  task?: string;
  /** The model asked for, as StarFleet Command names it (`omlx/<model>`), for a harness that needs it in its settings. */
  model?: string;
  /** The Berth the harness runs in, for a harness whose settings are files in it (Pi). */
  berth?: string;
}

/** A file a route writes before the harness starts (absolute path). It never holds a key. */
export interface RouteFile {
  path: string;
  content: string;
}

/** The environment and arguments that point a harness at StarFleet Command. */
export interface RoutingLaunch {
  env: Record<string, string>;
  extraArgs: string[];
  /** Files to write before the launch (Pi's provider file). */
  files?: RouteFile[];
  /** The model to launch with in place of the one asked for (OpenCode's `<provider>/<model>`). */
  model?: string;
  /** Whether the harness sends the task id as the session header on every request. */
  taggedByHeader: boolean;
}

/** What a supervisor's launch of an agent adds: routing and labels. */
export interface LaunchRouting {
  env: Record<string, string>;
  extraArgs: string[];
  /** The model to launch with in place of the one asked for, when the route names one. */
  model?: string;
  labels: Record<string, string>;
  /** Files to write before the launch; none holds a key. */
  files?: RouteFile[];
}

/** The header StarFleet Command reads as the session of a request; it carries the task id. */
export const SESSION_HEADER = "X-Session-Id";

/** The environment variable that carries the key to a harness that is routed. */
export const ROUTE_KEY_ENV = "FLEET_STARFLEET_KEY";

/** The provider id the harness's settings give StarFleet Command. */
export const STARFLEET_PROVIDER_ID = "starfleet";

/** An MCP server a single launch is given. */
export interface McpServer {
  name: string;
  command: string;
  args: string[];
}

/** Claude Code: `--mcp-config` takes the server as inline JSON and touches no settings file. */
function claudeMcp(s: McpServer): string[] {
  return [
    "--mcp-config",
    JSON.stringify({
      mcpServers: { [s.name]: { command: s.command, args: s.args } },
    }),
  ];
}

/**
 * OpenCode (2.x, checked against its current docs for task P21.SS1.SH1.T1): servers sit under `mcp.servers` in
 * its config, which a launch passes in OPENCODE_CONFIG_CONTENT. A route already sets that variable (its provider),
 * so the server is merged into what is there, never written over it.
 */
function opencodeMcpEnv(
  s: McpServer,
  env: Record<string, string>,
): Record<string, string> {
  let base: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}");
    if (parsed !== null && typeof parsed === "object")
      base = parsed as Record<string, unknown>;
  } catch {
    // an unreadable value is replaced; the route writes it again next launch
  }
  const mcp = (base.mcp ?? {}) as { servers?: Record<string, unknown> };
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...base,
      mcp: {
        ...mcp,
        servers: {
          ...mcp.servers,
          [s.name]: { type: "local", command: [s.command, ...s.args] },
        },
      },
    }),
  };
}

/** Codex: `-c` overrides for this launch only. */
function codexMcp(s: McpServer): string[] {
  const p = `mcp_servers.${s.name}`;
  return [
    `${p}.command=${JSON.stringify(s.command)}`,
    `${p}.args=${JSON.stringify(s.args)}`,
  ].flatMap((kv) => ["-c", kv]);
}

/**
 * agy's own switch that keeps its sign-in in a file of its own instead of the system store
 * ("Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set"). Task
 * P10.SS1.SH1.T96 set it on every agy; with it agy ignores the owner's sign-in, so FleetCommand
 * never sets it (task P10.SS1.SH1.T229). Named here so the tests can say it is absent.
 */
export const AGY_FILE_TOKEN_ENV = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";

/** The ways dispatch finds a session a program made itself (src/native-session.ts). */
export type SessionFind = "codex-rollout" | "opencode-session" | "acp-host";

/**
 * How a class's native session is recorded and resumed (task P16.SS1.SH1.T1). Claude Code is
 * given its id at launch (`--session-id`, checked in 2.1); Codex and OpenCode make theirs, so
 * it is found after start (`codex` rollout file, `opencode session list --format json`).
 */
export interface ResumeEntry {
  /** The flag that fixes the session id at launch; the id is made by dispatch. */
  fixedFlag?: string;
  /** How the id is found after the program started (src/native-session.ts); used without `fixedFlag`. */
  find?: SessionFind;
  /** The arguments that resume that session (after the program name). */
  resumeArgs: (session: string) => string[];
  /**
   * The program's permission mode (src/permission-mode.ts, task P30.SS1.SH1.T30), for a class that
   * picks it again on a resume: read from its screen at dispatch (`shown`) or from its session file
   * (`recorded`), and asked for with `args`.
   */
  mode?: {
    shown: (screen: string) => string | null;
    recorded: (file: string) => string | null;
    args: (mode: string) => string[];
  };
}

/**
 * How an agent program that speaks ACP is run (task P20.SS1.SH1.T1, ADR 0008). Such a class is
 * launched as `fleetctl acp-host --class <name>` in its herdr terminal; the host starts `launch`
 * on stdio, speaks ACP to it, prints its turns as text and reports OSC 7501 for it.
 */
export interface AcpEntry {
  /** The program and its arguments, started on stdio (no shell). */
  launch: string[];
  /** Environment for the program, over the host's own. */
  env?: Record<string, string>;
  /**
   * The program's own folder (sign-in, sessions), given to it in the environment variable
   * `env`; `dir` may start with `~/`. Made when missing.
   */
  home?: { env: string; dir: string };
  /** How this program differs from plain ACP. */
  flavour?: AcpFlavour;
  /**
   * The program that must be installed when `launch` starts something else (Cursor's driver is
   * this fleetctl; the program is `cursor-agent`). Default: the first word of `launch`.
   */
  requires?: string;
  /**
   * An environment variable filled at start from the secret store, never from a brief or a
   * file (Droid's key). The host refuses with a plain reason when the secret is not stored.
   */
  secretEnv?: { env: string; secret: string };
  /**
   * Where the program keeps its sessions (task P20.SS1.SH1.T2): read by the recovery preflight
   * (src/session-preflight.ts) and copied by teleport when it is a file. Absent: not known yet, so
   * the preflight goes by the ACP host's own record in the Berth and teleport refuses.
   */
  sessions?: AcpSessionStore;
}

/**
 * An ACP program's session store.
 *   - `file`: one file per session, `<dir>/<file(id)>`; `dir` may start with `~/`, and the
 *     environment variable `env`, when set, names the folder in its place. Teleport copies it.
 *   - `server`: the program keeps sessions on a server of its own (OpenClaw's gateway, Agent
 *     Zero's server); fleetctl cannot read it, and teleport refuses, since the server does not
 *     move with the Berth.
 */
export type AcpSessionStore =
  | { kind: "file"; dir: string; env?: string; file: (id: string) => string }
  | { kind: "server"; name: string };

/** The quirks of one ACP program; each is off when absent. */
export interface AcpFlavour {
  /**
   * The program may answer `session/prompt` before it sends the turn's text (Kimi, OpenClaw):
   * a turn that ended with no text waits this long (ms, default 5000) for text that comes late.
   */
  emptyTurn?: boolean | { waitMs: number };
  /** Each text chunk carries the whole message so far, not just the new part (Agent Zero). */
  cumulativeText?: boolean;
  /**
   * The program needs a server of its own running first (OpenClaw's gateway): `probe` exits 0
   * when it runs; `start` (left running on its own) starts it; the host waits `waitMs` (default
   * 20000) for the probe to pass before refusing to start.
   */
  needsGateway?: {
    name: string;
    probe: string[];
    start?: string[];
    waitMs?: number;
  };
}

/** How a program's own sign-in is billed; "unknown" when its words do not say. */
export type SignIn = "plan" | "key" | "unknown";

/**
 * What `codex login status` says (the words of Codex 0.172). With a key it prints a masked copy
 * of it too, so only the word returned here is ever kept (task P30.SS1.SH1.T131).
 */
export function codexSignIn(said: string): SignIn {
  if (/logged in using (an |amazon bedrock )+(api key|aws access)/i.test(said))
    return "key";
  return /logged in using chatgpt/i.test(said) ? "plan" : "unknown";
}

/** One harness, as data. */
export interface ShipClass {
  /** The class name: the label value on its terminals and the CLI argument. */
  name: string;
  description: string;
  /**
   * The program, found through PATH by the core; when the core cannot start it there (its
   * PATH is the system's), launchAgent finds it itself (src/program-path.ts, bug B21).
   */
  program: string;
  /** Arguments that always go first. */
  args: string[];
  /** Arguments placed after `extraArgs` (and before any `messageFlag`), on every start of the class. */
  tailArgs?: string[];
  /** The flag that picks a model, followed by the model name. */
  modelFlag: string;
  /** The cheapest model the harness offers: what proof runs use. */
  cheapModel: string;
  /** Environment overrides for the program; omit to keep the core's own. */
  env?: Record<string, string>;
  /**
   * The program reads the owner's own sign-in from the system store (the macOS login Keychain).
   * On a Mac it is started through `fleetctl owner-session` (src/owner-session.ts), which runs it
   * in the owner's desktop session when the core's session cannot read the Keychain (task
   * P10.SS1.SH1.T229). Elsewhere it changes nothing.
   */
  ownerSession?: boolean;
  /** Prompts to answer when they show up while the agent starts. */
  trustPrompts: TrustPrompt[];
  /**
   * The flag that starts the program on the first message (Antigravity's `-i`). Without it
   * the message is sent to the terminal once the agent is idle.
   */
  messageFlag?: string;
  /**
   * The program works the brief and ends (OpenCode's `run`): it reports no status to the core,
   * so it counts as launched once it has run RUN_SETTLE_MS without ending, or ended with exit
   * code 0 (the brief already done). It takes no message after the brief.
   */
  runsToEnd?: boolean;
  /** Turns the brief into the first message the program gets (Perplexity's route instructions). */
  wrapBrief?: (brief: string) => string;
  /** Screen text that means the program is not signed in: the launch is blocked, never retried or moved to another class. */
  loginPrompts?: string[];
  /**
   * The fleetctl command that signs this harness in so its workers can read the sign-in
   * (src/signin.ts); the not-signed-in message names it. Without it the message says to run
   * the program by hand.
   */
  signinCommand?: string;
  /**
   * How to ask the program how it is signed in: its arguments, and the reading of its answer.
   * A sign-in billed by use (a paid key) is refused unless the fleet settings allow it.
   */
  signIn?: { args: string[]; read: (said: string) => SignIn };
  /** Report a program that is not on PATH as a blocker, before anything is started. */
  requireProgram?: boolean;
  /** Doctor runs `<program> --version` and prints it (only for a program that answers it without side effects). */
  reportsVersion?: boolean;
  /**
   * Flags in `args` that only some versions of the program take: each is kept only when the
   * installed program's answer to `probe` (its help) names it, so an older version is not
   * ended at once by a flag it does not know. When the help cannot be read, `args` is used
   * as it is. Bug B23: OpenCode 1.19 has no `run --standalone`; 2.4 needs it.
   */
  versionFlags?: { probe: string[]; flags: string[] };
  /** How to install the program, for the "not installed" refusal (ACP classes). */
  installHint?: string;
  /** How to sign in to the program, for the "not signed in" refusal (ACP classes). */
  signinHint?: string;
  /** The most terminals of this class alive at once; a launch over it is refused. */
  maxLive?: number;
  /** What the class is called in the refusal message. */
  workerName?: string;
  /**
   * How the harness is pointed at StarFleet Command (plan task 85); a class without it cannot
   * be routed. A harness that cannot send a custom header says `taggedByHeader: false`, and
   * its requests are told apart by a key for each task instead.
   */
  routing?: (o: RoutingInput, platform?: string) => RoutingLaunch;
  /**
   * The arguments that give ONE launch an MCP server through the harness's own per-session
   * settings, never its machine-wide configuration (REA ticket 04). A class without it cannot
   * be given one.
   */
  mcpServer?: (server: McpServer) => string[];
  /**
   * The launch arguments for a template's effort, tool allow list and MCP servers (task
   * P23.SS1.SH1.T3, src/harness-limits.ts). A class without it takes none: each one asked for
   * is said "not supported" in the dispatch result.
   */
  limits?: (l: HarnessLimits, ctx: LimitsContext) => LimitsLaunch;
  /**
   * The same as `mcpServer`, for a program whose per-launch settings travel in the environment (OpenCode): the variables to
   * set, given the environment the launch has so far, so a route's own settings are merged, not lost.
   */
  mcpEnv?: (
    server: McpServer,
    env: Record<string, string>,
  ) => Record<string, string>;
  /** How the native session is recorded and resumed; a class without it records nothing. */
  resume?: ResumeEntry;
  /** Locates the transcripts of a session run in `cwd` (plan task 52). */
  transcripts?: (o: {
    home: string;
    cwd: string;
    platform?: Platform;
  }) => TranscriptLocation;
  /**
   * Relative path inside a Berth where dispatch copies skills named on a Task or agent card
   * (task P18.SS4.SH1.T1). Defaults to `.claude/skills`.
   */
  skillsDir?: string;
  /**
   * An agent program that speaks ACP (task P20.SS1.SH1.T1): the class runs under the ACP host,
   * and `program` and `args` are not used to start it.
   */
  acp?: AcpEntry;
}

/** What an agent is doing, in the words `fleetctl agent ls` prints. */
export type AgentState =
  | "starting" // running, but the program has not reported a status yet
  | "idle" // waiting for a message (the harness says idle, or done with a turn)
  | "working"
  | "blocked" // waiting for a person: permission, a question or sign-in
  | "error"
  | "exited" // the program ended, or was lost and left only a shell (agentMissing)
  | "asleep" // closed after being idle, keeping its Berth and session; its next message wakes it (task P16.SS2.SH1.T1)
  | "unknown"; // a status word this build does not know

/** The label that marks a terminal as an agent and names its class. */
export const CLASS_LABEL = "fleet.class";

/** On an agent: the address of the tunnel terminal it reaches its model server through. */
export const TUNNEL_LABEL = "fleet.tunnel";

/** On an agent started for a task: the task's id (the label dispatch sets as LABEL_TASK). */
export const TASK_LABEL = "fleet.task";

/** On an agent: the spacedock it works in (the label dispatch sets as LABEL_SPACEDOCK). */
const SPACEDOCK_LABEL = "fleet.spacedock";

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null
    ? (v as Record<string, unknown>)
    : undefined;
}

/** Claude Code: `<home>/.claude/projects/<cwd with every non-alphanumeric as "-">/`; a turn is an assistant message (one line for each of its content blocks, one message id). */
function claudeTranscripts(o: {
  home: string;
  cwd: string;
  platform?: Platform;
}): TranscriptLocation {
  const platform = o.platform ?? (process.platform as Platform);
  return {
    dir: joinPath(
      { platform },
      o.home,
      ".claude",
      "projects",
      o.cwd.replace(/[^A-Za-z0-9]/g, "-"),
    ),
    turnId(line) {
      const l = record(line);
      if (l?.type !== "assistant") return undefined;
      const id = record(l.message)?.id ?? l.uuid;
      return typeof id === "string" ? id : "";
    },
  };
}

/** Codex: `<home>/.codex/sessions/` (dated folders); a turn is an agent message event. */
function codexTranscripts(o: {
  home: string;
  cwd: string;
  platform?: Platform;
}): TranscriptLocation {
  const platform = o.platform ?? (process.platform as Platform);
  return {
    dir: joinPath({ platform }, o.home, ".codex", "sessions"),
    turnId(line) {
      const l = record(line);
      return l?.type === "event_msg" &&
        record(l.payload)?.type === "agent_message"
        ? ""
        : undefined;
    },
  };
}

/** Claude Code: base address, token and the custom-headers variable, all in the environment. */
function claudeRouting(o: RoutingInput): RoutingLaunch {
  return {
    env: {
      ANTHROPIC_BASE_URL: o.baseUrl,
      ANTHROPIC_AUTH_TOKEN: o.key,
      ...(o.task === undefined
        ? {}
        : { ANTHROPIC_CUSTOM_HEADERS: `${SESSION_HEADER}: ${o.task}` }),
    },
    extraArgs: [],
    taggedByHeader: o.task !== undefined,
  };
}

/**
 * OpenCode (task P8.SS1.SH1.T80): StarFleet Command as an OpenAI-compatible provider in
 * settings passed for this launch only (OPENCODE_CONFIG_CONTENT), its key read from the
 * environment by OpenCode itself and the task id sent as the session header. The model is
 * StarFleet Command's own name for it (`omlx/<model>`), launched as `starfleet/omlx/<model>`.
 */
function opencodeRouting(o: RoutingInput): RoutingLaunch {
  const model = o.model ?? "";
  return {
    env: {
      [ROUTE_KEY_ENV]: o.key,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: `${STARFLEET_PROVIDER_ID}/${model}`,
        provider: {
          [STARFLEET_PROVIDER_ID]: {
            npm: "@ai-sdk/openai-compatible",
            name: "StarFleet Command",
            options: {
              baseURL: `${o.baseUrl}/v1`,
              apiKey: `{env:${ROUTE_KEY_ENV}}`,
              ...(o.task === undefined
                ? {}
                : { headers: { [SESSION_HEADER]: o.task } }),
            },
            models: { [model]: { name: model } },
          },
        },
      }),
    },
    extraArgs: [],
    model: `${STARFLEET_PROVIDER_ID}/${model}`,
    taggedByHeader: o.task !== undefined,
  };
}

/** Codex: a provider in `-c` overrides, with the task id as a fixed header and the key in the environment. */
function codexRouting(
  o: RoutingInput,
  platform: string = process.platform,
): RoutingLaunch {
  const q = (v: string) => JSON.stringify(v);
  const p = `model_providers.${STARFLEET_PROVIDER_ID}`;
  return {
    env: { [ROUTE_KEY_ENV]: o.key },
    extraArgs: [
      `model_provider=${q(STARFLEET_PROVIDER_ID)}`,
      `${p}.name=${q("StarFleet Command")}`,
      `${p}.base_url=${q(`${o.baseUrl}/v1`)}`,
      `${p}.env_key=${q(ROUTE_KEY_ENV)}`,
      `${p}.wire_api=${q("responses")}`,
      ...(o.task === undefined
        ? []
        : [`${p}.http_headers={ ${q(SESSION_HEADER)} = ${q(o.task)} }`]),
      "features.shell_snapshot=false",
      ...(platform === "win32" ? [`windows.sandbox=${q("unelevated")}`] : []),
    ].flatMap((kv) => ["-c", kv]),
    taggedByHeader: o.task !== undefined,
  };
}

/** Where Pi's own folder (settings, provider file, extensions, sessions) sits in a Berth; `/.fleet/` is already ignored there. */
export const PI_AGENT_DIR = ".fleet/pi-agent";

/**
 * The extension Pi loads from its own folder: Pi sends no status of its own, so this tells
 * herdr-core what it is doing (OSC 7501: idle, working, done), as Claude Code does.
 */
export const PI_STATUS_EXTENSION = `// Written by fleetctl: reports Pi's state to herdr-core (OSC 7501).
export default function (pi) {
  const osc = (s) => process.stdout.write("\\x1b]7501;" + s + "\\x07");
  pi.on("session_start", () => osc("state=idle"));
  pi.on("agent_start", () => osc("state=working"));
  pi.on("agent_end", () => osc("state=done"));
}
`;

/**
 * The ask tool for Pi (task P21.SS1.SH1.T1). Pi takes no MCP servers, so its own extension registers `ask_owner`
 * and runs `fleetctl ask-owner` (the same call the MCP tool makes), which holds the question and waits.
 */
export const PI_ASK_EXTENSION = `// Written by fleetctl: the ask_owner tool (a question for the owner, held on the Decisions page).
import { spawn } from "node:child_process";
const schema = ${JSON.stringify(ASK_INPUT_SCHEMA)};
export default function (pi) {
  pi.registerTool({
    name: ${JSON.stringify(ASK_TOOL)},
    label: "Ask the owner",
    description: ${JSON.stringify(ASK_DESCRIPTION)},
    parameters: schema,
    async execute(_id, params, signal) {
      const text = await new Promise((resolve) => {
        const p = spawn("fleetctl", ["ask-owner"], { stdio: ["pipe", "pipe", "pipe"], signal, windowsHide: true });
        let out = "";
        p.stdout.on("data", (d) => (out += d));
        p.stderr.on("data", (d) => (out += d));
        p.on("error", (e) => resolve("ask_owner could not run fleetctl: " + e.message + ". Go on with your own recommendation and say so in your next report."));
        p.on("close", () => resolve(out.trim()));
        p.stdin.end(JSON.stringify(params));
      });
      return { content: [{ type: "text", text }], details: {} };
    },
  });
  // report_status (task P23.SS1.SH1.T10): fleetctl report, for a Pi launch with no bash tool. No shell: argv only.
  pi.registerTool({
    name: ${JSON.stringify(REPORT_TOOL)},
    label: "Report to the supervisor",
    description: ${JSON.stringify(REPORT_DESCRIPTION)},
    parameters: ${JSON.stringify(REPORT_INPUT_SCHEMA)},
    async execute(_id, params, signal) {
      const states = ${JSON.stringify(REPORT_TOOL_STATES)};
      if (!states.includes(params.state))
        return { content: [{ type: "text", text: "report_status refused: state must be one of " + states.join(", ") }], details: {} };
      const argv = ["report", params.state, String(params.line ?? "")];
      if (params.key) argv.push("--key", String(params.key));
      if (params.proof) argv.push("--proof", String(params.proof));
      const text = await new Promise((resolve) => {
        const p = spawn("fleetctl", argv, { stdio: ["ignore", "pipe", "pipe"], signal, windowsHide: true });
        let out = "";
        p.stdout.on("data", (d) => (out += d));
        p.stderr.on("data", (d) => (out += d));
        p.on("error", (e) => resolve("report_status could not run fleetctl: " + e.message));
        p.on("close", (code) => resolve((code === 0 ? "Reported. " : "report_status failed: ") + out.trim()));
      });
      return { content: [{ type: "text", text }], details: {} };
    },
  });
}
`;

/**
 * Pi (task P18.SS2.SH1.T1): StarFleet Command (OmniRoute) as an OpenAI-compatible provider in
 * a models.json inside the Berth, read because PI_CODING_AGENT_DIR points there. The file names
 * the key's environment variable, never its value; the key reaches Pi in the environment only.
 * The model is OmniRoute's own name for it, launched as `starfleet/<model>`. Pi has no
 * permission prompts, so an unattended Commander is never held up by one.
 */
function piRouting(o: RoutingInput, platform?: string): RoutingLaunch {
  const model = (o.model ?? "").replace(/^omniroute\//, "");
  if (model === "")
    throw new AdapterError(
      "blocked",
      "pi takes an OmniRoute model: name one with --model (for example omniroute/local-coder)",
    );
  const p = { platform: (platform ?? process.platform) as Platform };
  const dir = joinPath(p, o.berth ?? ".", ...PI_AGENT_DIR.split("/"));
  return {
    env: {
      [ROUTE_KEY_ENV]: o.key,
      PI_CODING_AGENT_DIR: dir,
      PI_TELEMETRY: "0",
      PI_SKIP_VERSION_CHECK: "1",
    },
    extraArgs: [],
    model: `${STARFLEET_PROVIDER_ID}/${model}`,
    // Told apart by a key of its own for the Task, not by a header.
    taggedByHeader: false,
    files: [
      {
        path: joinPath(p, dir, "models.json"),
        content: `${JSON.stringify(
          {
            providers: {
              [STARFLEET_PROVIDER_ID]: {
                baseUrl: `${o.baseUrl}/v1`,
                api: "openai-completions",
                apiKey: ROUTE_KEY_ENV,
                compat: {
                  supportsDeveloperRole: false,
                  supportsReasoningEffort: false,
                },
                models: [{ id: model }],
              },
            },
          },
          null,
          2,
        )}\n`,
      },
      {
        path: joinPath(p, dir, "extensions", "fleet-status.ts"),
        content: PI_STATUS_EXTENSION,
      },
      {
        path: joinPath(p, dir, "extensions", "fleet-ask.ts"),
        content: PI_ASK_EXTENSION,
      },
    ],
  };
}

/** The questions Claude Code asks on its first start in a folder, with their safe answers. */
const CLAUDE_START_PROMPTS: readonly TrustPrompt[] = [
  // The safety check starts on "No, exit": Enter alone would end the program.
  {
    text: "Is this a project you created or one you trust",
    keys: ["enter"],
    select: { choice: "Yes, I trust this folder", key: "down" },
  },
  // Claude Code 2.1.353 (seen 18 Dec 2026, task P16.SS1.SH1.T4) asks "Trust this folder?", or
  // "Trust this repository?" in a git repository, with "No, exit" first and "Yes, I trust this
  // folder" (or "repository") second; unanswered, a dispatch into a new folder failed as blocked.
  {
    text: "Trust this folder?",
    keys: ["enter"],
    select: { choice: "Yes, I trust this", key: "down" },
  },
  {
    text: "Trust this repository?",
    keys: ["enter"],
    select: { choice: "Yes, I trust this", key: "down" },
  },
  // A berth inside a folder whose CLAUDE.md imports files from outside it (plan task 156: a
  // scratch spacedock under the First Mate's own folder pulled in its contract): the safe answer is
  // the default, "No", so a Commander loads only its own project's files. Unanswered, the launch
  // waited on this question and failed as "still starting".
  {
    text: "Allow external CLAUDE.md file imports",
    keys: ["enter"],
    select: { choice: "No, disable external imports", key: "up" },
  },
  // A repo whose .mcp.json declares an MCP server (bug B3: the mempalace repo's server opens the
  // owner's real palace). The safe answer is to go on without it; the menu starts on "Use this MCP
  // server", so the third entry is selected first. Unanswered, dispatch failed as "still starting".
  {
    text: "New MCP server found in this project",
    keys: ["enter"],
    select: { choice: "Continue without using this MCP server", key: "down" },
  },
  // More than one: a checklist that starts with every server ticked. Esc is its "reject all".
  { text: "new MCP servers found in this project", keys: ["esc"] },
];

/**
 * One ACP agent program as a Ship Class (task P20.SS1.SH1.T3): data only, run by the ACP host.
 * `program` is the real program, so doctor's version table and the "not installed" refusal name
 * it; `launch` is what the host starts on stdio.
 */
function acpProgramClass(
  c: Pick<ShipClass, "name" | "description" | "program" | "versionFlags"> & {
    workerName: string;
    installHint: string;
    signinHint: string;
    acp: AcpEntry;
  },
): ShipClass {
  return {
    ...c,
    args: [],
    modelFlag: "--model",
    // The program picks its own model; the host says so when one is asked for.
    cheapModel: "default",
    trustPrompts: [],
    requireProgram: true,
    reportsVersion: true,
    maxLive: 5,
    resume: { find: "acp-host", resumeArgs: (id) => ["--session", id] },
    skillsDir: ".agents/skills",
  };
}

/**
 * The seven ACP agent programs. Each command and flag was read from the program's own current
 * documentation (see docs/ship-classes.md, "ACP programs"); `versionFlags` names the flag or
 * subcommand the ACP launch needs, and dispatch refuses a version whose help does not list it.
 */
export const ACP_SHIP_CLASSES: readonly ShipClass[] = [
  acpProgramClass({
    name: "hermes",
    description: "Hermes Agent (over ACP)",
    program: "hermes",
    workerName: "Hermes",
    versionFlags: { probe: ["--help"], flags: ["acp"] },
    installHint:
      "install Hermes Agent from https://hermes-agent.nousresearch.com/docs (it needs its ACP extra)",
    signinHint: "run `hermes` once by hand and set up a model provider",
    acp: {
      launch: ["hermes", "acp"],
      home: { env: "HERMES_HOME", dir: "~/.hermes" },
    },
  }),
  acpProgramClass({
    name: "droid",
    description: "Factory Droid (over ACP)",
    program: "droid",
    workerName: "Droid",
    versionFlags: { probe: ["exec", "--help"], flags: ["--output-format"] },
    installHint: "install the Factory CLI from https://docs.factory.ai",
    signinHint:
      "store your Factory key with `fleetctl secret set factory-api-key` (create it at https://app.factory.ai/settings/api-keys)",
    acp: {
      launch: ["droid", "exec", "--output-format", "acp"],
      secretEnv: { env: "FACTORY_API_KEY", secret: "factory-api-key" },
    },
  }),
  acpProgramClass({
    name: "kimi",
    description: "Kimi CLI (over ACP)",
    program: "kimi",
    workerName: "Kimi",
    versionFlags: { probe: ["--help"], flags: ["acp"] },
    installHint: "install it with `uv tool install --python 3.13 kimi-cli`",
    signinHint: "run `kimi` by hand and send /login",
    acp: {
      launch: ["kimi", "acp"],
      home: { env: "KIMI_SHARE_DIR", dir: "~/.kimi" },
      flavour: { emptyTurn: true },
    },
  }),
  acpProgramClass({
    name: "devin",
    description: "Devin for Terminal (over ACP)",
    program: "devin",
    workerName: "Devin",
    versionFlags: { probe: ["--help"], flags: ["acp"] },
    installHint:
      "install it with `curl -fsSL https://cli.devin.ai/install.sh | bash` (Windows: the PowerShell line on https://cli.devin.ai)",
    signinHint: "run `devin` by hand and sign in",
    acp: { launch: ["devin", "acp"] },
  }),
  acpProgramClass({
    name: "openclaw",
    description: "OpenClaw (over ACP, through its gateway)",
    program: "openclaw",
    workerName: "OpenClaw",
    versionFlags: { probe: ["--help"], flags: ["acp"] },
    installHint: "install it with `npm install -g openclaw`",
    signinHint:
      "run `openclaw onboard` by hand; its gateway must be set up and running",
    acp: {
      launch: ["openclaw", "acp"],
      home: { env: "OPENCLAW_STATE_DIR", dir: "~/.openclaw" },
      sessions: { kind: "server", name: "the OpenClaw gateway" },
      flavour: {
        emptyTurn: true,
        needsGateway: {
          name: "the OpenClaw gateway",
          probe: ["openclaw", "gateway", "status"],
          start: ["openclaw", "gateway"],
          waitMs: 30_000,
        },
      },
    },
  }),
  acpProgramClass({
    name: "agent-zero",
    description: "Agent Zero (over ACP, through the a0 CLI)",
    program: "a0",
    workerName: "Agent Zero",
    versionFlags: { probe: ["--help"], flags: ["acp"] },
    installHint:
      "install the A0 CLI with `curl -LsSf https://cli.agent-zero.ai/install.sh | sh` (Windows: `irm https://cli.agent-zero.ai/install.ps1 | iex`); an Agent Zero server must be running",
    signinHint:
      "run `a0` by hand once, pick your Agent Zero server and sign in (`a0 acp` uses the server it remembers)",
    acp: {
      // `a0 acp` uses the server A0 CLI remembers, or finds a local one in Docker.
      launch: ["a0", "acp"],
      sessions: { kind: "server", name: "the Agent Zero server" },
      flavour: { cumulativeText: true },
    },
  }),
  acpProgramClass({
    name: "cursor",
    description: "Cursor Agent (over ACP, through a small driver)",
    program: "cursor-agent",
    workerName: "Cursor",
    versionFlags: { probe: ["--help"], flags: ["--print"] },
    installHint:
      "install it with `curl https://cursor.com/install -fsS | bash` (Windows: `irm 'https://cursor.com/install?win32=true' | iex`)",
    signinHint:
      "run `cursor-agent login` by hand, or set CURSOR_API_KEY in your own environment",
    acp: {
      // `fleetctl cursor-driver` speaks the ACP subset and runs `cursor-agent -p` per prompt.
      launch: [...selfCommand(), "cursor-driver"],
      requires: "cursor-agent",
    },
  }),
];

export const SHIP_CLASSES: readonly ShipClass[] = [
  {
    name: "claude-code",
    description: "Claude Code",
    program: "claude",
    args: [],
    modelFlag: "--model",
    cheapModel: "haiku",
    trustPrompts: [...CLAUDE_START_PROMPTS],
    routing: claudeRouting,
    mcpServer: claudeMcp,
    limits: (l, ctx) => claudeLimits(l, ctx),
    resume: {
      fixedFlag: "--session-id",
      resumeArgs: (id) => ["--resume", id],
      mode: {
        shown: claudeShownMode,
        recorded: claudeRecordedMode,
        args: claudeModeArgs,
      },
    },
    transcripts: claudeTranscripts,
    skillsDir: ".claude/skills",
  },
  {
    name: "codex",
    description: "OpenAI Codex CLI",
    program: "codex",
    args: [],
    // Every start switches Codex's startup update check off (proved on 0.172: `-c
    // check_for_update_on_startup=false`), so a key pressed during start can never pick "Update now".
    // The Esc for "Skip until next version" stays below in case a version still shows that menu.
    tailArgs: ["-c", "check_for_update_on_startup=false"],
    modelFlag: "--model",
    // The cheapest current model in Codex 0.172's own list (`codex debug models`): "Fast and
    // affordable model for easier tasks". gpt-5.1-codex-mini is gone from that list (task
    // P10.SS1.SH1.T147); dev/codex-models-live.ts, run by hand, fails when it is not in the installed list.
    cheapModel: "gpt-6-luna",
    trustPrompts: [
      // A newer Codex is out: the menu offers "Update now", "Skip" and "Skip until next version";
      // Esc skips. A worker never updates the program (seen on the Mac with 0.172, 18 Dec 2026,
      // task P16.SS1.SH1.T4: unanswered, dispatch failed as "still starting").
      { text: "Skip until next version", keys: ["esc"] },
      // The wording of the folder prompt in Codex 0.170; the first option is "Trust and continue".
      { text: "Trust this folder?", keys: ["enter"] },
      {
        text: "Do you trust the contents of this directory",
        keys: ["enter"],
      },
      // Codex asks to review hooks that are new or changed in its own settings; a worker never
      // trusts them (the menu starts on "Review hooks", so the third entry is selected first).
      {
        text: "Hooks need review",
        keys: ["enter"],
        select: { choice: "Continue without trusting", key: "down" },
      },
    ],
    signIn: { args: ["login", "status"], read: codexSignIn },
    routing: codexRouting,
    mcpServer: codexMcp,
    limits: codexLimits,
    resume: { find: "codex-rollout", resumeArgs: (id) => ["resume", id] },
    transcripts: codexTranscripts,
    skillsDir: ".agents/skills",
  },
  {
    // Antigravity's `agy` program (plan task P9.SS1.SH2.T8). The brief is the first message,
    // given with `-i`; a missing program or a failed sign-in blocks the launch, and the owner's
    // standing limit is 5 live workers.
    name: "antigravity",
    description: "Antigravity (agy)",
    program: "agy",
    // An unattended Commander has no one to answer agy's command approvals: its auto mode
    // asked before `fleetctl report done` and the worker sat blocked (plan task P8.SS1.SH1.T50).
    args: ["--dangerously-skip-permissions"],
    modelFlag: "--model",
    cheapModel: "gemini-3.8-flash-medium",
    // agy 1.5 opens on a folder-trust menu in a folder it has not seen (every new berth); the
    // core reports it as blocked/permission. The menu starts on "Yes, I trust this folder".
    trustPrompts: [
      {
        text: "Do you trust the contents of this project",
        keys: ["enter"],
        select: { choice: "Yes, I trust this folder", key: "up" },
      },
    ],
    messageFlag: "-i",
    // Task P10.SS1.SH1.T229: a worker uses the sign-in the owner made by running agy himself,
    // kept in the system store (the macOS login Keychain, Windows Credential Manager). agy reads
    // it first whatever else it is told ("ChainedAuth: authenticated via keyring"). Task
    // P10.SS1.SH1.T96 forced agy's file store instead (AGY_CLI_FORCE_FILE_TOKEN_STORAGE), which
    // held no sign-in on any machine, so workers saw "not signed in"; that is gone. On a Mac whose
    // core cannot read the Keychain (error 36), agy is started in the owner's desktop session.
    ownerSession: true,
    // agy 1.5.22 not signed in (bug B24, read from a core terminal on the Mac): "You are
    // currently not signed in." with "Signing in..." while it tries a silent sign-in, then a
    // "Select login method" menu. Only the menu is a login screen; choosing a method starts the
    // owner's sign-in, so no key is ever sent to it.
    loginPrompts: [
      "please sign in",
      "please log in",
      "agy auth login",
      "not logged in",
      "select login method",
    ],
    limits: agyLimits,
    requireProgram: true,
    maxLive: 5,
    workerName: "Antigravity",
    skillsDir: ".agents/skills",
  },
  {
    // OpenCode (plan task P8.SS1.SH1.T50), as `opencode run`: the brief is the last argument,
    // the program works it and ends. Its interactive screen in 2.4 has no model flag and keeps
    // the model last picked by hand whatever the settings say; `run` takes `--model`. With
    // `--standalone` it runs a private server that reads the settings this launch passes (a
    // local route's provider), not the background service's. `--auto` approves the tools
    // (fleetctl report, git, bun) an unattended Commander runs. Needs OpenCode 2.x.
    name: "opencode",
    description: "OpenCode",
    program: "opencode",
    args: ["run", "--standalone", "--auto"],
    // Bug B23: OpenCode 1.19 (npm, on the PC) has no `--standalone`: given it, `run` prints its
    // help and exits 1 at once. Its `run` already starts a private server of its own.
    versionFlags: { probe: ["run", "--help"], flags: ["--standalone"] },
    modelFlag: "--model",
    cheapModel: "opencode/big-pickle",
    trustPrompts: [],
    messageFlag: "",
    runsToEnd: true,
    requireProgram: true,
    maxLive: 5,
    workerName: "OpenCode",
    routing: opencodeRouting,
    limits: opencodeLimits,
    mcpEnv: opencodeMcpEnv,
    resume: {
      find: "opencode-session",
      resumeArgs: (id) => ["run", "--session", id],
    },
    skillsDir: ".agents/skills",
  },
  {
    // Google's Gemini CLI (plan task P8.SS1.SH1.T50). The brief is the first message, given
    // with `-i` (run it, then stay interactive); `--approval-mode yolo` lets it run its tools
    // (fleetctl report, git, bun) without a person at the keyboard, as a Commander must, and
    // `--skip-trust` trusts the berth for this session only. A missing program or a sign-in
    // screen blocks the launch; at most 5 live workers. Gemini CLI 0.56 refuses the Google
    // sign-in for individuals ("This client is no longer supported for Gemini Code Assist for
    // individuals ... migrate to the Antigravity suite"): every launch is blocked. The
    // owner set Gemini aside for now (2026-11-28); no API key is used for it.
    name: "gemini",
    description: "Gemini CLI",
    program: "gemini",
    args: ["--approval-mode", "yolo", "--skip-trust"],
    modelFlag: "--model",
    cheapModel: "gemini-2.5-flash",
    trustPrompts: [],
    messageFlag: "-i",
    loginPrompts: [
      "how would you like to authenticate",
      "waiting for auth",
      "no longer supported for gemini code assist",
    ],
    requireProgram: true,
    maxLive: 5,
    workerName: "Gemini",
    skillsDir: ".agents/skills",
  },
  {
    // Perplexity in Chrome (plan task P8.SS1.SH1.T50): no API and no key. Perplexity has no
    // program that works in a berth, so the worker is Claude Code with Claude in Chrome on,
    // driving perplexity.ai in the owner's Chrome, already signed in. It asks Perplexity, reads
    // the answer back and reports it; it does not answer from its own knowledge.
    name: "perplexity",
    description: "Perplexity in Chrome (driven by Claude in Chrome)",
    program: "claude",
    args: ["--chrome"],
    modelFlag: "--model",
    cheapModel: "haiku",
    trustPrompts: [...CLAUDE_START_PROMPTS],
    wrapBrief: perplexityBrief,
    limits: (l, ctx) =>
      claudeLimits(l, ctx, { chromeInArgs: true, harness: "perplexity" }),
    requireProgram: true,
    maxLive: 5,
    workerName: "Perplexity",
    skillsDir: ".claude/skills",
  },
  {
    // Pi (task P18.SS2.SH1.T1), `@mariozechner/pi-coding-agent`, as its TUI. The brief is the
    // last argument, its first message. Its models come from the provider file the route writes
    // in the Berth, so it takes only OmniRoute models. It has no permission prompts, no trust
    // prompt and no sign-in; the route's extension reports its status to herdr-core.
    name: "pi",
    description: "Pi (on OmniRoute models)",
    program: "pi",
    args: [],
    modelFlag: "--model",
    cheapModel: "starfleet/local-coder",
    trustPrompts: [],
    messageFlag: "",
    requireProgram: true,
    reportsVersion: true,
    maxLive: 5,
    workerName: "Pi",
    routing: piRouting,
    limits: piLimits,
  },
  ...ACP_SHIP_CLASSES,
];

/** The fake ACP program (test/fixtures/fake-acp.mjs), present in a source checkout only. */
export const FAKE_ACP_PROGRAM = join(
  import.meta.dir,
  "..",
  "test",
  "fixtures",
  "fake-acp.mjs",
);

/** The fake ACP program's session folder, and the variable that names another (tests). */
export const FAKE_ACP_STORE_DIR = "~/.fleet-fake-acp/sessions";
export const FAKE_ACP_STORE_ENV = "FAKE_ACP_STORE";

/**
 * The folder an ACP file store is in on this machine: the store's variable when set, else its
 * `dir` with `~/` read as `home`.
 */
export function acpStoreDir(
  store: Extract<AcpSessionStore, { kind: "file" }>,
  home: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const set = store.env === undefined ? undefined : env[store.env];
  if (set !== undefined && set !== "") return set;
  const d = store.dir;
  return d === "~" ? home : d.startsWith("~/") ? join(home, d.slice(2)) : d;
}

/** A test class backed by the fake ACP program in one flavour (task P20.SS1.SH1.T1). */
function fakeAcpClass(
  name: string,
  flavour: string,
  quirks: AcpFlavour,
): ShipClass {
  const bun = process.versions.bun === undefined ? "bun" : process.execPath;
  return {
    name,
    description: `Test only: the fake ACP program (${flavour})`,
    program: "fleetctl",
    args: [],
    modelFlag: "--model",
    cheapModel: "fake",
    trustPrompts: [],
    acp: {
      launch: [bun, FAKE_ACP_PROGRAM, "--flavour", flavour],
      flavour: quirks,
      // The fake keeps one JSONL file per session, as test/fixtures/fake-acp.mjs says.
      sessions: {
        kind: "file",
        dir: FAKE_ACP_STORE_DIR,
        env: FAKE_ACP_STORE_ENV,
        file: (id) => `${id}.jsonl`,
      },
    },
    resume: { find: "acp-host", resumeArgs: (id) => ["--session", id] },
  };
}

/**
 * Ship Classes for tests and proofs: found by name (`--class acp-fake`) but never listed with
 * the real ones, so doctor, the version table and the class lists leave them out.
 */
export const TEST_SHIP_CLASSES: readonly ShipClass[] = [
  fakeAcpClass("acp-fake", "normal", {}),
  fakeAcpClass("acp-fake-empty", "empty", { emptyTurn: { waitMs: 3000 } }),
  fakeAcpClass("acp-fake-cumulative", "cumulative", { cumulativeText: true }),
  fakeAcpClass("acp-fake-gateway", "gateway", {
    needsGateway: {
      name: "the fake gateway",
      probe: [
        process.versions.bun === undefined ? "bun" : process.execPath,
        FAKE_ACP_PROGRAM,
        "gateway",
        "status",
      ],
      start: [
        process.versions.bun === undefined ? "bun" : process.execPath,
        FAKE_ACP_PROGRAM,
        "gateway",
        "start",
      ],
      waitMs: 10_000,
    },
  }),
];

/**
 * The argument list that starts an ACP class: this fleetctl running `acp-host` for the class.
 * The class's model flag and any extra arguments (a resume's `--session`) follow it.
 */
export function acpHostArgv(
  cls: ShipClass,
  self: string[] = selfCommand(),
): { program: string; args: string[] } {
  return {
    program: self[0] as string,
    args: [...self.slice(1), "acp-host", "--class", cls.name],
  };
}

/**
 * The first message of a Perplexity worker: the route (perplexity.ai in Chrome) before the
 * brief. `perplexity.ai/search?q=<question>` asks at once in the signed-in session.
 */
export function perplexityBrief(brief: string): string {
  return [
    "You are a Perplexity worker. Get every answer from Perplexity in Chrome, never from your own knowledge.",
    "Use your Claude in Chrome tools: open a new tab at https://www.perplexity.ai/search?q=<your question, URL-encoded>",
    "(Chrome is already signed in), wait until the answer shows Finished, read it with get_page_text, then close the tab.",
    'Report the answer with `fleetctl report done "<the answer, under 450 characters>"`; if Perplexity cannot be reached, `fleetctl report blocked "<why>"`.',
    "",
    "The brief:",
    brief,
  ].join("\n");
}

export class AdapterError extends HcError {
  /** `unknown_class`, `exited`, `error`, `not_ready`, `blocked` (a missing program or no sign-in) or `limit`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** A class by name, or an AdapterError listing the known names. */
/**
 * A recorded class by name, or undefined: `classes` when given, else the real classes and then
 * the test ones (a fake-ACP Commander is resumed, put to sleep and teleported like any other).
 */
export function shipClassNamed(
  name: string,
  classes?: readonly ShipClass[],
): ShipClass | undefined {
  if (classes !== undefined) return classes.find((c) => c.name === name);
  return (
    SHIP_CLASSES.find((c) => c.name === name) ??
    TEST_SHIP_CLASSES.find((c) => c.name === name)
  );
}

export function findShipClass(
  name: string,
  classes: readonly ShipClass[] = SHIP_CLASSES,
): ShipClass {
  const found =
    classes.find((c) => c.name === name) ??
    TEST_SHIP_CLASSES.find((c) => c.name === name);
  if (found === undefined)
    throw new AdapterError(
      "unknown_class",
      `unknown ship class "${name}"; known: ${classes.map((c) => c.name).join(", ")}`,
    );
  return found;
}

/**
 * What one launch of the class gets for a template's effort, tools and MCP servers; a class
 * that takes none of them (gemini, the ACP programs) says "not supported" for each.
 */
export function harnessLimits(
  cls: ShipClass,
  l: HarnessLimits,
  ctx: LimitsContext = {},
): LimitsLaunch {
  return cls.limits === undefined
    ? unsupportedLimits(cls.name, l)
    : cls.limits(l, ctx);
}

/** The refusal for an ACP program that is not installed: what is missing and how to install it. */
export function acpNotInstalled(cls: ShipClass, program: string): string {
  return `${program} is not installed (not found on PATH), so ${cls.name} cannot start; to install it, ${cls.installHint ?? "see the program's own install page"}; then ${cls.signinHint ?? "sign in to it"} (nothing was bought, and no other class was tried)`;
}

/** The argument list that starts the class: program first, no shell involved. */
/**
 * The arguments with one `--agent <name>` only, the last given (task P10.SS1.SH1.T168): OpenCode
 * 2.4.3 given `--agent fleet_local --agent fleet` printed its help and exited ("cli process
 * failed: Help requested"). The last is the template's agent, whose settings the launch carries.
 */
export function oneAgentFlag(args: readonly string[]): string[] {
  let last = -1;
  for (let i = 0; i < args.length - 1; i++) if (args[i] === "--agent") last = i;
  if (last < 0) return [...args];
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--agent" && i !== last && i < args.length - 1) {
      i++;
      continue;
    }
    out.push(args[i] as string);
  }
  return out;
}

/**
 * The program's own last error line on its screen (task P10.SS1.SH1.T168): the last line that
 * names an error or a failure, else the last line with text; null for an empty screen.
 */
export function lastErrorLine(screen: string): string | null {
  const lines = screen
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return null;
  for (let i = lines.length - 1; i >= 0; i--)
    if (/error|fail|fatal|limit reached/i.test(lines[i] as string))
      return lines[i] as string;
  return lines[lines.length - 1] as string;
}

export function buildArgv(
  cls: ShipClass,
  opts: {
    model?: string;
    extraArgs?: readonly string[];
    /** A program path to use in place of the class's own. */
    program?: string;
    /** The first message, put in the argument list for a class with a `messageFlag`. */
    message?: string;
  } = {},
): string[] {
  return [
    opts.program ?? cls.program,
    ...cls.args,
    ...(opts.model === undefined ? [] : [cls.modelFlag, opts.model]),
    ...oneAgentFlag(opts.extraArgs ?? []),
    ...(cls.tailArgs ?? []),
    // An empty flag puts the brief in as the last argument by itself (`opencode run <brief>`).
    ...(cls.messageFlag !== undefined && opts.message !== undefined
      ? cls.messageFlag === ""
        ? [opts.message]
        : [cls.messageFlag, opts.message]
      : []),
  ];
}

/**
 * Windows CreateProcessW takes at most 32,767 UTF-16 code units on the whole command line; keep a
 * margin for node, codex.js, flags and quoting when passing a brief as Codex's `[PROMPT]`.
 */
export const WIN_CODEX_PROMPT_MAX = 28_000;

/**
 * On Windows, dispatch starts Codex with its brief as its `[PROMPT]` argument (`messageFlag: ""`)
 * whenever the brief fits on a Windows command line and does not look like a flag: pasting a long
 * brief into Codex 0.172 over ConPTY leaves `[Pasted Content N chars]` unsent in its input box,
 * and ConPTY drops the Kitty-protocol Enter that `terminal.keys` sends after it (task
 * P30.SS1.SH1.T130).
 */
export function codexDispatchClass(
  cls: ShipClass,
  platform: string,
  message: string | undefined,
): ShipClass {
  if (
    cls.name !== "codex" ||
    platform !== "win32" ||
    message === undefined ||
    message.trim() === "" ||
    message.startsWith("-") ||
    message.length > WIN_CODEX_PROMPT_MAX
  )
    return cls;
  // With the brief on `argv`, only short inbox lines (<= 500 chars) are typed over ConPTY;
  // `disable_paste_burst=true` keeps Codex 0.172 from swallowing the trailing Enter on a 250+ char
  // inbox order (seen live when testing post-Turn-1 `fleetctl inbox send`).
  return {
    ...cls,
    messageFlag: "",
    tailArgs: [...(cls.tailArgs ?? []), "-c", "disable_paste_burst=true"],
  };
}

/**
 * The program an npm command shim on Windows (`gemini.cmd`, `opencode.cmd`) starts, as the
 * start of an argument list: `[node, <script>]` or `[<program>.exe]`; null for anything else.
 * A batch file cannot take an argument with a line break, so a brief given in the argument
 * list must go to the program the shim runs (plan task P8.SS1.SH1.T50: "gemini.CMD is a batch
 * file: it can't take an argument with a line break").
 */
export function unwrapNpmShim(
  shimPath: string,
  read: (path: string) => string | null = (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
  exists: (path: string) => boolean = existsSync,
): string[] | null {
  if (!/\.cmd$/i.test(shimPath)) return null;
  const text = read(shimPath);
  if (text === null) return null;
  const dir = shimPath.replace(/[\\/][^\\/]*$/, "");
  const inDir = (rel: string) => `${dir}\\${rel.replace(/^[\\/]+/, "")}`;
  // `"%_prog%"  "%dp0%\node_modules\...\cli.js" %*`: a script run by node.
  const script = /"%_prog%"\s+"%dp0%([^"]+)"\s+%\*/.exec(text);
  if (script?.[1] !== undefined) {
    const node = inDir("node.exe");
    return [exists(node) ? node : "node", inDir(script[1])];
  }
  // `"%dp0%\node_modules\...\program.exe"   %*`: a program of its own.
  const exe = /"%dp0%([^"]+\.exe)"\s+%\*/i.exec(text);
  if (exe?.[1] !== undefined) return [inDir(exe[1])];
  return null;
}

const STATE_WORDS: Record<string, AgentState> = {
  idle: "idle",
  done: "idle",
  working: "working",
  blocked: "blocked",
  error: "error",
};

/** The shells herdr-core may open in a kept terminal whose program was lost. */
const SHELLS = new Set([
  "ash",
  "bash",
  "cmd",
  "csh",
  "dash",
  "elvish",
  "fish",
  "ksh",
  "nu",
  "powershell",
  "pwsh",
  "sh",
  "tcsh",
  "xonsh",
  "zsh",
]);

/** A shell at its own prompt: not one that runs a script or a command and then ends. */
export function isPromptShell(argv: readonly string[] | undefined): boolean {
  const [program, ...args] = argv ?? [];
  if (program === undefined) return false;
  const name = (program.split(/[\\/]/).at(-1) ?? "")
    .toLowerCase()
    .replace(/\.exe$/, "")
    .replace(/^-/, ""); // a login shell's own name: `-zsh`
  if (!SHELLS.has(name)) return false;
  // On Windows the core starts PowerShell with a command that sets its prompt up, and stays in it.
  if (args.some((a) => /^-noexit$/i.test(a))) return true;
  return args.every((a) =>
    /^-(?:l|i|il|li|-login|-interactive|nologo|noprofile)$/i.test(a),
  );
}

/**
 * True for a live terminal labelled as an agent's that holds only a shell (task P30.SS1.SH1.T25).
 * An agent runs in a kept terminal; when its program is lost (a core restart, a kill) the core puts
 * the machine's shell in its place, still `live`, with the agent's name and labels and no status.
 * Anything else in the foreground may be an agent a person started there, so it is not called
 * missing. A shell opened for a Task (`fleetctl term open`) never held one.
 */
export function agentMissing(
  t: Pick<Terminal, "state" | "argv" | "labels" | "status" | "foreground">,
): boolean {
  if (t.state === "finished" || t.status) return false;
  const labels = t.labels ?? {};
  if (labels["fleet.role"] === "shell") return false;
  if (labels[CLASS_LABEL] === undefined && labels[TASK_LABEL] === undefined)
    return false;
  return (
    isPromptShell(t.argv) && (!t.foreground || isPromptShell(t.foreground.argv))
  );
}

/**
 * `agentMissing` for a terminal of this machine's own core. Only its own machine may close such a
 * terminal and start the agent again; another's (`rog/t7`) is left to the watcher there.
 */
export function agentMissingHere(t: Terminal): boolean {
  return !t.address.includes("/") && agentMissing(t);
}

/**
 * Close a terminal whose agent is missing, so its name is free for the agent's return. It is looked
 * at once more first: an agent that came back in it meanwhile is left alone.
 */
export async function closeIfAgentMissing(
  client: Pick<HcClient, "call">,
  address: string,
): Promise<void> {
  const now = await client.call("terminal.get", { terminal: address });
  if (agentMissing(now)) await closeAgent(client, address);
}

/** The state of a terminal, from what the core reports for it. */
export function agentState(t: Terminal): AgentState {
  if (t.state === "finished" || agentMissing(t)) return "exited";
  const word = t.status?.state;
  if (word === undefined) return "starting";
  return STATE_WORDS[word] ?? "unknown";
}

export interface LaunchOptions {
  cwd?: string;
  /** Terminal name: 1-32 of a-z 0-9 - _ . */
  name?: string;
  /** A model for the harness; its flag is the class's. */
  model?: string;
  /** Sent once the agent is idle. */
  message?: string;
  extraArgs?: string[];
  /** MCP servers this one launch is given (the ask tool, task P21.SS1.SH1.T1), by the class's own way of taking one. */
  mcpServers?: McpServer[];
  /** A program path to use in place of the class's own (a private install). */
  program?: string;
  /** Environment for the program, on top of the class's own. */
  env?: Record<string, string>;
  labels?: Record<string, string>;
  /**
   * Start the agent as a child of this terminal (it ends with its parent). Without it the
   * agent has no parent, even when started from a terminal.
   */
  parent?: string;
  /** How long to wait for the agent to become idle. Default 60000 ms. */
  readyTimeoutMs?: number;
  /** How often to look at the terminal. Default 500 ms. */
  pollMs?: number;
  /**
   * Start the harness inside the Berth sandbox with this boundary (task P9.SS2.SH3.T1;
   * src/berth-sandbox.ts). Unset: no boundary, as before.
   */
  sandbox?: BerthBoundary;
}

export interface LaunchDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Finds a program on PATH (null when absent). Default: Bun.which. */
  which?: (program: string) => string | null;
  /** The platform the agent starts on. Default: this process's. */
  platform?: string;
  /** Turns a Windows npm shim into the program it runs. Default: unwrapNpmShim. */
  unwrapShim?: (path: string) => string[] | null;
  /** The CA environment every harness gets. Default: the fleet's (`caLaunchEnv`). */
  caEnv?: Record<string, string>;
  /** The Linux kill-order and thread-count environment. Default: `linuxLaunchEnv` (empty off Linux). */
  linuxEnv?: Record<string, string>;
  /** Windows Berth sandbox: how the launch file is written and programs are found. */
  sandboxLaunch?: WindowsLaunchDeps;
  /** Runs the program with arguments and returns what it printed, or null. Default: probeProgram. */
  probe?: (argv: string[]) => string | null;
  /**
   * Finds a program the core could not start, on this PATH, the login shell's PATH and the
   * install folders (bug B21). Default: findProgram. Also backs the `requireProgram` check
   * when no `which` is given.
   */
  findProgram?: (program: string) => FoundProgram;
  /** The command that runs this fleetctl, for an ACP class's host. Default: selfCommand(). */
  self?: string[];
  /**
   * Puts the started program and what it has started below normal priority (task P30.SS1.SH1.T71).
   * Default: `lowerTreePriority` (src/work-priority.ts).
   */
  lowerPriority?: (pid: number) => void;
  /** Says a line about a start that goes on. Default: standard error. */
  warn?: (line: string) => void;
  /** Where Codex's own TEMP folder is made on Windows. Default: this machine's temp folder. */
  tempRoot?: string;
}

/**
 * On Windows, Codex's sandbox setup gives its sandbox users write access to the whole of `%TEMP%`
 * before every command, and Windows passes that down to every file there. With 164,000 entries in
 * Temp it never ended, so every shell command hung (Codex 0.172, task P30.SS1.SH1.T134). Codex is
 * started with a small TEMP of its own, one for each working folder, which also leaves the rest
 * of Temp closed to its sandbox. None when the working folder is not on this machine.
 */
function codexTempEnv(cwd: string, root: string): Record<string, string> {
  if (!existsSync(cwd)) return {};
  const key = createHash("sha256")
    .update(cwd.toLowerCase())
    .digest("hex")
    .slice(0, 12);
  const dir = join(root, "fc-codex", key);
  mkdirSync(dir, { recursive: true });
  return { TEMP: dir, TMP: dir };
}

/** How long `codex login status` may take to answer. */
const SIGN_IN_TIMEOUT_MS = 10_000;

/** The owner allows paid keys with `"paid_keys": "allow"` in the fleet home's settings.json. */
function paidKeysAllowed(): boolean {
  return readFleetSettings(getFleetHome())?.paid_keys === "allow";
}

/**
 * Refuse to start a program signed in with a paid key (task P30.SS1.SH1.T131). The program is
 * asked itself, with the environment it will be started with; what it prints is read and
 * dropped. A launch pointed at another model provider (StarFleet Command, a local model) does
 * not use the program's sign-in, so it is not asked.
 */
function checkSignIn(
  cls: ShipClass,
  opts: LaunchOptions,
  deps: LaunchDeps,
  find: (program: string) => FoundProgram,
): void {
  if (cls.signIn === undefined) return;
  // The suite's switch (test/preload.ts). It counts only in a test run or a program that run
  // started, so setting it never starts a paid program for real.
  if (process.env.FLEETCTL_NO_SIGNIN_CHECK === "1" && runningTest() !== null)
    return;
  if (opts.extraArgs?.some((a) => /^model_provider=(?!"?openai"?$)/.test(a)))
    return;
  if (paidKeysAllowed()) return;
  const program = opts.program ?? cls.program;
  const env: NodeJS.ProcessEnv = { ...process.env, ...cls.env, ...opts.env };
  // Bun.which reads the PATH this process started with, so the launch's own is passed.
  let path =
    deps.which !== undefined
      ? deps.which(program)
      : Bun.which(program, { PATH: env.PATH ?? env.Path ?? "" });
  let foundOn: Record<string, string> = {};
  if (path === null && deps.which === undefined) {
    const found = find(program);
    path = found.path;
    if (found.path !== null) foundOn = { PATH: found.pathEnv };
  }
  let signIn: SignIn = "unknown";
  if (path !== null) {
    const real = unwrapNpmShim(path) ?? [path];
    const r = spawnSync(
      real[0] as string,
      [...real.slice(1), ...cls.signIn.args],
      {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: SIGN_IN_TIMEOUT_MS,
        env: { ...env, ...foundOn },
      },
    );
    if (!r.error) signIn = cls.signIn.read(`${r.stdout}${r.stderr}`);
  }
  if (signIn === "plan") return;
  const asked = `\`${cls.program} ${cls.signIn.args.join(" ")}\``;
  if (signIn === "unknown") {
    const say = deps.warn ?? ((l: string) => process.stderr.write(`${l}\n`));
    say(
      `could not tell how ${cls.description} is signed in on ${thisSector()} (${asked} did not say), so it was not checked for a paid key; starting it`,
    );
    return;
  }
  throw new AdapterError(
    "blocked",
    `${cls.description} was not started: on ${thisSector()} it is signed in with a paid API key, which is billed by use. Sign it in with your plan (\`${cls.program} login\`), or allow paid keys with "paid_keys": "allow" in ${join(getFleetHome(), "settings.json")} (no other class was tried)`,
  );
}

const probed = new Map<string, string | null>();

/**
 * What a program prints for `argv` (standard output and error together), or null when it
 * cannot be run. Each argument list is run once per process. A Windows npm shim is run
 * through the program it starts, since a batch file cannot be run without a shell.
 */
export function probeProgram(
  argv: string[],
  deps: { agySignedIn?: () => boolean } = {},
): string | null {
  const key = argv.join("\u0000");
  if (probed.has(key)) return probed.get(key) ?? null;
  const isAgy = isAgyProgram(argv[0] as string);
  // agy without a sign-in it can read opens a browser page and waits for a code nobody sees
  // (tasks P10.SS1.SH1.T185, P10.SS1.SH1.T229): never start it for anything but help or a version
  // unless the owner's own sign-in is readable from this process.
  if (
    isAgy &&
    agyMaySignIn(argv) &&
    !(deps.agySignedIn ?? (() => agySignedInHere()))()
  ) {
    probed.set(key, null);
    return null;
  }
  const real = unwrapNpmShim(argv[0] as string) ?? [argv[0] as string];
  const r = spawnSync(real[0] as string, [...real.slice(1), ...argv.slice(1)], {
    encoding: "utf8",
    windowsHide: true,
    // No standard input: a probe must never wait for a person.
    stdio: ["ignore", "pipe", "pipe"],
    timeout: isAgy ? AGY_PROBE_TIMEOUT_MS : 20_000,
    ...(isAgy ? { env: agyProbeEnv() } : {}),
  });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  // A program that could not be started is help that cannot be read. Usually that is r.error
  // (ENOENT), but Bun under x86_64 emulation on an arm64 Mac reports it as exit 127 with no
  // output instead (P2.SS1.SH1.T53), which would otherwise read as help naming no flag.
  const out = r.error || (r.status === 127 && text.trim() === "") ? null : text;
  probed.set(key, out);
  return out;
}

/**
 * The class's fixed arguments as the installed program takes them: a `versionFlags` flag the
 * program's help does not name is left out. `program` is the path PATH finds.
 */
export function supportedArgs(
  cls: ShipClass,
  probe: (argv: string[]) => string | null,
  program: string,
): string[] {
  if (cls.versionFlags === undefined) return cls.args;
  const help = probe([program, ...cls.versionFlags.probe]);
  if (help === null) return cls.args;
  const missing = cls.versionFlags.flags.filter((f) => !help.includes(f));
  return cls.args.filter((a) => !missing.includes(a));
}

export interface Launched {
  address: string;
  class: string;
  /** The terminal as the core reported it when the agent became idle. */
  terminal: Terminal;
  /** Whether the first message was sent, and whether the agent started on it. */
  message?: {
    started: boolean | null;
    resubmitted?: true;
    /** The send timed out but its turn started a moment later (task P10.SS1.SH1.T140). */
    landedLate?: true;
    /** The send timed out and never landed, so it was sent once more. */
    resent?: true;
  };
  /** Trust prompts that were answered while starting. */
  answered: string[];
}

/** The pause between the keys that answer a prompt, in ms. */
const KEY_GAP_MS = 400;

/**
 * How long a prompt stays on screen before its first key, in ms. Claude Code draws the
 * folder-trust prompt and about 130 ms later draws it again with the selection back on
 * "No, exit"; a key pressed inside that window is lost and the Enter after it ends the
 * program (exit code 1).
 */
export const PROMPT_SETTLE_MS = 400;

/** How long a `runsToEnd` program must run without ending before it counts as launched, in ms. */
export const RUN_SETTLE_MS = 3000;

/**
 * How long the core may report blocked/auth before the launch counts as not signed in, in ms:
 * agy shows that status while it tries a silent sign-in that may still succeed (bug B24).
 */
export const AUTH_SETTLE_MS = 10_000;

/** How many times a prompt's selection is moved and checked before the launch gives up. */
const SELECT_ATTEMPTS = 8;

/** Whether the menu line that names `choice` carries the selection marker. */
export function isSelected(screen: string, choice: string): boolean {
  const want = choice.toLowerCase();
  for (const line of screen.split(/\r?\n/)) {
    if (!line.toLowerCase().includes(want)) continue;
    if (/^\s*[❯›▶▸>]/.test(line)) return true;
  }
  return false;
}

/**
 * Names the prompt a starting agent is stuck on, for a blocked launch: the core's status
 * message and the screen's first lines of text (bug B24: "still blocked" said neither).
 */
export function promptNamed(t: Terminal, screen: string): string {
  const said = t.status?.msg ? `it says "${t.status.msg}"` : "";
  const lines = screen
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /[a-z]{2}/i.test(l))
    .slice(0, 3)
    .join(" / ");
  const shows =
    lines === ""
      ? ""
      : `its screen shows "${lines.length > 200 ? `${lines.slice(0, 199)}…` : lines}"`;
  return [said, shows].filter((x) => x !== "").join("; ") || "no prompt text";
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Move a prompt's selection onto `select.choice` and see it stay there. Each round reads the
 * screen: on the choice, it waits and reads again (a redraw that puts the selection back
 * shows then); off it, it presses the move key. Returns `gone` when the prompt left the
 * screen, `failed` when the choice was not held within SELECT_ATTEMPTS rounds.
 */
async function selectChoice(
  ops: ReturnType<typeof createTerminalOps>,
  address: string,
  p: TrustPrompt,
  select: { choice: string; key: string },
  sleep: (ms: number) => Promise<void>,
): Promise<"selected" | "gone" | "failed"> {
  const text = p.text.toLowerCase();
  for (let n = 0; n < SELECT_ATTEMPTS; n++) {
    const screen = (await ops.read(address)).text;
    if (!screen.toLowerCase().includes(text)) return "gone";
    if (isSelected(screen, select.choice)) {
      await sleep(KEY_GAP_MS);
      const again = (await ops.read(address)).text;
      if (!again.toLowerCase().includes(text)) return "gone";
      if (isSelected(again, select.choice)) return "selected";
    } else {
      await ops.keys(address, [select.key]);
      await sleep(KEY_GAP_MS);
    }
  }
  return "failed";
}

/**
 * Start the class in a new terminal and wait until the core reports it idle,
 * answering its trust prompts on the way; then send the first message, if any.
 * The agent keeps running: close it with closeAgent.
 */
export async function launchAgent(
  client: Pick<HcClient, "call">,
  cls: ShipClass,
  opts: LaunchOptions = {},
  deps: LaunchDeps = {},
): Promise<Launched> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const ops = createTerminalOps(client);
  if (cls.wrapBrief !== undefined && opts.message !== undefined)
    opts = { ...opts, message: cls.wrapBrief(opts.message) };
  // An ACP program runs under this fleetctl's ACP host (task P20.SS1.SH1.T1).
  // The program it runs is still the one that must be installed (task P20.SS1.SH1.T3).
  const acpProgram =
    cls.acp === undefined
      ? undefined
      : (cls.acp.requires ?? cls.acp.launch[0] ?? cls.program);
  const acpCls = cls.acp === undefined ? undefined : cls;
  if (cls.acp !== undefined)
    cls = { ...cls, ...acpHostArgv(cls, deps.self ?? selfCommand()) };
  const find =
    deps.findProgram ??
    ((p: string) =>
      findProgram(p, { platform: deps.platform ?? process.platform }));
  if (acpCls !== undefined && acpProgram !== undefined) {
    const there =
      deps.which !== undefined
        ? deps.which(acpProgram)
        : (Bun.which(acpProgram) ?? find(acpProgram).path);
    if (there === null || there === undefined)
      throw new AdapterError("blocked", acpNotInstalled(acpCls, acpProgram));
    if (acpCls.versionFlags !== undefined) {
      const help = (deps.probe ?? probeProgram)([
        there,
        ...acpCls.versionFlags.probe,
      ]);
      const missing =
        help === null
          ? []
          : acpCls.versionFlags.flags.filter((f) => !help.includes(f));
      if (missing.length > 0)
        throw new AdapterError(
          "blocked",
          `this version of ${acpProgram} does not list ${missing.join(", ")} in its help, which ${acpCls.name} needs to run over ACP; update ${acpProgram} (${acpCls.installHint ?? "see its install page"}) (no other class was tried)`,
        );
    }
    cls = { ...cls, requireProgram: false, versionFlags: undefined };
  }
  if (cls.requireProgram) {
    const program = opts.program ?? cls.program;
    // A shell reached over ssh may not have ~/.local/bin on its PATH: without a `which`
    // given, the login shell's PATH and the install folders are searched too (bug B21).
    const there =
      deps.which !== undefined
        ? deps.which(program) !== null
        : Bun.which(program) !== null || find(program).path !== null;
    if (!there)
      throw new AdapterError(
        "blocked",
        `the ${program} program was not found on PATH, so ${cls.name} cannot start; install it and sign in (no other class was tried)`,
      );
  }
  if (cls.versionFlags !== undefined) {
    // Found the way the requireProgram check finds it, login shell PATH included (bug B21).
    const program = opts.program ?? cls.program;
    const found =
      deps.which !== undefined
        ? deps.which(program)
        : (Bun.which(program) ?? find(program).path);
    if (found !== null)
      cls = {
        ...cls,
        args: supportedArgs(cls, deps.probe ?? probeProgram, found),
      };
  }
  if (cls.maxLive !== undefined) {
    const live = (await listAgents(client)).filter(
      (a) => a.class === cls.name && a.state !== "exited",
    ).length;
    if (live >= cls.maxLive)
      throw new AdapterError(
        "limit",
        `at most ${cls.maxLive} ${cls.workerName ?? cls.name} workers may run at once and ${live} ${live === 1 ? "is" : "are"} running; close one or wait for one to finish`,
      );
  }
  // Every start passes here: dispatch, `agent launch`, a resume and the watcher's restart.
  checkSignIn(cls, opts, deps, find);
  if (opts.mcpServers !== undefined && opts.mcpServers.length > 0) {
    const args = [...(opts.extraArgs ?? [])];
    let env = { ...opts.env };
    for (const s of opts.mcpServers) {
      if (cls.mcpServer !== undefined) args.push(...cls.mcpServer(s));
      if (cls.mcpEnv !== undefined)
        env = { ...env, ...cls.mcpEnv(s, { ...cls.env, ...env }) };
    }
    opts = {
      ...opts,
      extraArgs: args,
      ...(Object.keys(env).length === 0 ? {} : { env }),
    };
  }
  if (opts.sandbox !== undefined) {
    const own = sandboxedClassArgs(cls.name);
    if (own.length > 0)
      opts = { ...opts, extraArgs: [...own, ...(opts.extraArgs ?? [])] };
  }
  let argv = buildArgv(cls, opts);
  let shimPath: Record<string, string> = {};
  // A brief in the argument list cannot pass through a Windows batch file (an npm shim).
  if (
    (deps.platform ?? process.platform) === "win32" &&
    cls.messageFlag !== undefined &&
    opts.message !== undefined
  ) {
    let found = (deps.which ?? ((p) => Bun.which(p)))(argv[0] as string);
    if (found === null && deps.which === undefined) {
      const f = find(argv[0] as string);
      found = f.path;
      if (f.path !== null) shimPath = { PATH: f.pathEnv };
    }
    const real =
      found === null ? null : (deps.unwrapShim ?? unwrapNpmShim)(found);
    if (real !== null) argv.splice(0, 1, ...real);
  }
  const caEnv = {
    ...(deps.caEnv ?? caLaunchEnv()),
    // Linux Sectors only: kill order and thread counts (task P17.SS4.SH1.T1).
    ...(deps.linuxEnv ??
      linuxLaunchEnv(
        deps.platform === undefined ? {} : { platform: deps.platform },
      )),
  };
  // The Berth sandbox wraps the program last, so it bounds whatever the shim ran. On Windows
  // the program starts as the Commander account, which takes the folder and environment with it.
  if (opts.sandbox !== undefined)
    argv = sandboxedArgv(
      argv,
      opts.sandbox,
      (deps.platform ?? process.platform) as Platform,
      {
        cwd: opts.cwd ?? process.cwd(),
        env: { ...caEnv, ...cls.env, ...opts.env },
      },
      deps.sandboxLaunch ?? {},
    );
  // The owner's sign-in is in his Keychain (task P10.SS1.SH1.T229): on a Mac the program goes
  // through the hop that starts it in his desktop session when the core's session cannot read it.
  // Outermost, so a Berth sandbox still bounds the program inside the hop.
  // The core always finds the hop (a full path), so the program inside it is found here as bug
  // B21's fallback finds it: by its full path, with a PATH that finds the owner's programs.
  let hopPath: Record<string, string> = {};
  if (
    cls.ownerSession === true &&
    (deps.platform ?? process.platform) === "darwin"
  ) {
    const name = argv[0] as string;
    if (!/[\\/]/.test(name)) {
      const found = find(name);
      if (found.path !== null) {
        argv = [found.path, ...argv.slice(1)];
        hopPath = { PATH: found.pathEnv };
      }
    }
    argv = [...(deps.self ?? selfCommand()), "owner-session", "--", ...argv];
  }
  // A Berth sandbox starts the program as another account, with its own temp folder.
  const codexTemp =
    cls.name === "codex" &&
    opts.sandbox === undefined &&
    (deps.platform ?? process.platform) === "win32"
      ? codexTempEnv(opts.cwd ?? process.cwd(), deps.tempRoot ?? tmpdir())
      : {};
  const runEnv =
    cls.env === undefined &&
    opts.env === undefined &&
    Object.keys(caEnv).length === 0 &&
    Object.keys(codexTemp).length === 0 &&
    shimPath.PATH === undefined &&
    hopPath.PATH === undefined
      ? undefined
      : {
          ...caEnv,
          ...cls.env,
          ...shimPath,
          ...hopPath,
          ...codexTemp,
          ...opts.env,
        };
  const runParams = (env: Record<string, string> | undefined) => ({
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.name === undefined ? {} : { name: opts.name }),
    // Every harness trusts the fleet's CA for StarFleet Command's https (task P8.SS1.SH1.T80).
    ...(env === undefined ? {} : { env }),
    labels: {
      ...opts.labels,
      [CLASS_LABEL]: cls.name,
      ...(opts.model === undefined ? {} : { [MODEL_LABEL]: opts.model }),
      ...(opts.sandbox === undefined ? {} : { [SANDBOX_LABEL]: "on" }),
    },
    // A headless agent (task P10.SS1.SH1.T171: placed by fleet.space, no window label) is kept
    // by the core itself, as the window's adoption kept a shown one.
    ...(headlessPlaced(opts.labels) ? { keep: true } : {}),
    ...(opts.parent === undefined
      ? { no_parent: true }
      : { parent: opts.parent }),
    no_notify: true,
  });
  let run: Awaited<ReturnType<typeof ops.run>>;
  try {
    run = await ops.run(argv, runParams(runEnv));
  } catch (e) {
    // The core could not start the program by name (bug B21: a Mac core started by launchd
    // has only the system's PATH). Find it here, then start it by its full path with the
    // PATH it was found on, so the harness finds fleetctl, bun and git as well.
    const name = argv[0] as string;
    if (
      !(e instanceof HcRpcError && e.kind === "spawn_failed") ||
      /[\\/]/.test(name)
    )
      throw e;
    const found = find(name);
    if (found.path === null)
      throw new AdapterError(
        "blocked",
        `the ${name} program was not found, so ${cls.name} cannot start: the core could not start it by name, and it is not in ${found.searched.join(", ")}; install it and sign in (no other class was tried)`,
      );
    const full = [found.path, ...argv.slice(1)];
    run = await ops.run(full, runParams({ ...runEnv, PATH: found.pathEnv }));
  }
  const address = run.address;
  // The fleet's work runs below normal priority, behind the owner's own programs; the First Mate
  // stays normal so the fleet answers at once on a busy machine (task P30.SS1.SH1.T71,
  // src/work-priority.ts). The terminal core started the program, at its own normal priority, so
  // it is lowered here, with what it has started; what it starts from now on inherits it.
  const staysNormal = opts.labels?.["fleet.role"] === "first-mate";
  const goBehind = (pid: number | null | undefined): boolean => {
    if (staysNormal || typeof pid !== "number") return false;
    (deps.lowerPriority ?? lowerTreePriority)(pid);
    return true;
  };
  let behind = false;
  const deadline = now() + (opts.readyTimeoutMs ?? 60_000);
  const pollMs = opts.pollMs ?? 500;
  const answered: string[] = [];
  const asked = new Set<string>();
  let terminal: Terminal | undefined;
  let state: AgentState = "starting";
  let shown = "";
  let authSince: number | undefined;
  const started = now();
  try {
    for (;;) {
      terminal = await client.call("terminal.get", { terminal: address });
      if (!behind) behind = goBehind(terminal.pid);
      state = agentState(terminal);
      if (state === "idle") {
        // Codex given its brief in `argv` (`messageFlag`) may report startup `idle` at turn 0
        // before its first turn begins (up to 30 s on a busy PC). Wait until that turn starts (or
        // already ended as `done` / `turn > 0`), and refuse if it never begins.
        if (
          cls.name === "codex" &&
          cls.messageFlag !== undefined &&
          opts.message !== undefined &&
          terminal.status?.app !== undefined &&
          terminal.status.state !== "done" &&
          (terminal.turn ?? 0) === 0
        ) {
          const turnDeadline = now() + PROMPT_START_WAIT_MS;
          const checks = Math.ceil(PROMPT_START_WAIT_MS / SUBMIT_CHECK_MS);
          let began = false;
          for (let i = 0; i < checks; i++) {
            await sleep(SUBMIT_CHECK_MS);
            terminal = await client.call("terminal.get", { terminal: address });
            state = agentState(terminal);
            if (state === "exited" || state === "error") break;
            if (
              state === "working" ||
              state === "blocked" ||
              terminal.status?.state === "done" ||
              (terminal.turn ?? 0) > 0
            ) {
              began = true;
              break;
            }
            if (now() >= turnDeadline) break;
          }
          if (began) break;
          if (state !== "exited" && state !== "error")
            throw new AdapterError(
              "not_ready",
              `${cls.name} did not start working: its brief was not sent`,
            );
        } else break;
      }
      // A program that works the brief and ends reports no status: still running after the
      // settle time, or ended cleanly, is launched.
      if (cls.runsToEnd) {
        if (state === "exited" && terminal.exit_code === 0) break;
        if (state !== "exited" && now() - started >= RUN_SETTLE_MS) break;
      }
      // A class given its brief in the argument list (`messageFlag`) goes from its prompts
      // straight to work on it: working is started, and waiting for idle would wait for the
      // whole brief (plan task P8.SS1.SH1.T50: "still blocked after 60000 ms").
      if (
        state === "working" &&
        cls.messageFlag !== undefined &&
        opts.message !== undefined
      )
        break;
      if (state === "exited" || state === "error") {
        // The program's own words say why (task P10.SS1.SH1.T168: "Help requested").
        let said: string | null = null;
        try {
          said = lastErrorLine((await ops.read(address)).text);
        } catch {
          said = null;
        }
        const own = said === null ? "" : `: ${said}`;
        throw new AdapterError(
          state,
          state === "exited"
            ? `${cls.name} ended before it was ready (${terminal.reason ?? "no reason given"}, exit code ${terminal.exit_code ?? "none"})${own}`
            : `${cls.name} reported an error before it was ready${terminal.status?.msg ? `: ${terminal.status.msg}` : own}`,
        );
      }
      // Not idle yet: a trust prompt may be what it is waiting on.
      shown = (await ops.read(address)).text;
      const screen = shown.toLowerCase();
      // The core's own blocked/auth status counts as a login screen too once it has held for
      // AUTH_SETTLE_MS (bug B24: agy 1.5.22's sign-in menu matched no login words and the
      // launch timed out instead). It also shows while agy tries a silent sign-in, so not at once.
      if (
        terminal.status?.state === "blocked" &&
        terminal.status.kind === "auth"
      )
        authSince ??= now();
      else authSince = undefined;
      const auth =
        authSince !== undefined && now() - authSince >= AUTH_SETTLE_MS;
      if (auth || cls.loginPrompts?.some((l) => screen.includes(l)))
        throw new AdapterError(
          "blocked",
          cls.signinCommand === undefined
            ? `${cls.name} is not signed in (${promptNamed(terminal, shown)}); run ${cls.program} in a terminal on this machine, sign in, and launch again (no other class was tried)`
            : `${cls.name} is not signed in (${promptNamed(terminal, shown)}); run \`${cls.signinCommand}\` on this machine, sign in, and launch again (no other class was tried)`,
        );
      for (const p of cls.trustPrompts) {
        if (asked.has(p.text) || !screen.includes(p.text.toLowerCase()))
          continue;
        asked.add(p.text);
        // Let the prompt finish drawing; keys sent while it is still being redrawn are lost.
        await sleep(PROMPT_SETTLE_MS);
        if (p.select !== undefined) {
          const got = await selectChoice(ops, address, p, p.select, sleep);
          if (got === "gone") continue; // it went away by itself: no key belongs to it
          if (got === "failed")
            throw new AdapterError(
              "not_ready",
              `${cls.name} asked "${p.text}" and "${p.select.choice}" could not be selected after ${SELECT_ATTEMPTS} tries`,
            );
        }
        // One key at a time: a menu that gets two keys together can take the
        // later one first.
        for (const key of p.keys) {
          await ops.keys(address, [key]);
          await sleep(KEY_GAP_MS);
        }
        answered.push(p.text);
      }
      if (now() >= deadline)
        throw new AdapterError(
          "not_ready",
          `${cls.name} was still ${state} after ${opts.readyTimeoutMs ?? 60_000} ms${state === "blocked" ? ` (${promptNamed(terminal, shown)})` : ""}`,
        );
      await sleep(pollMs);
    }
  } catch (e) {
    await closeAgent(client, address).catch(() => undefined);
    throw e;
  }
  // Once more now that it is ready: what it started before the first time is reached too.
  goBehind(terminal?.pid);
  const launched: Launched = {
    address,
    class: cls.name,
    terminal,
    answered,
  };
  if (opts.message !== undefined && cls.messageFlag !== undefined)
    launched.message = { started: true };
  else if (opts.message !== undefined) {
    const beforeTurn = terminal.turn ?? 0;
    const delivered = await sendFirstMessage(
      client,
      address,
      opts.message,
      beforeTurn,
      sleep,
    );
    if (delivered.landedLate || delivered.resent)
      launched.message = {
        started: delivered.started,
        ...(delivered.landedLate ? { landedLate: true as const } : {}),
        ...(delivered.resent ? { resent: true as const } : {}),
      };
    let started = delivered.started;
    // Codex 0.172 on Windows shows a long brief as "[Pasted Content N chars]" and the Enter
    // after the paste did not submit it: the Commander sat idle with its brief unsent (plan
    // task P8.SS1.SH1.T50). When no turn starts, press Enter once more, as a person would. For
    // Codex, or whenever `[Pasted Content N chars]` still stands on screen, close and refuse
    // plainly; every other class keeps its healthy slow-starting agent open (task P30.SS1.SH1.T130).
    if (started !== true) {
      const working = async (): Promise<boolean> => {
        for (let i = 0; i < SUBMIT_CHECKS; i++) {
          await sleep(SUBMIT_CHECK_MS);
          const t = await client.call("terminal.get", { terminal: address });
          if (agentState(t) !== "idle") return true;
        }
        return false;
      };
      if (await working()) started = true;
      else {
        await ops.keys(address, ["enter"]);
        if (await working()) {
          started = true;
          launched.message = {
            ...launched.message,
            started,
            resubmitted: true,
          };
          return launched;
        }
      }
    }
    if (started !== true) {
      const unsent = await ops
        .read(address)
        .then((r) => r.text)
        .catch(() => "");
      const pasted = /\[Pasted Content \d+ chars\]/i.exec(unsent)?.[0];
      if ((cls.name === "codex" && started === false) || pasted !== undefined) {
        await closeAgent(client, address).catch(() => undefined);
        throw new AdapterError(
          "not_ready",
          `${cls.name} did not start working: its brief was pasted${pasted === undefined ? "" : ` (${pasted})`} and not sent`,
        );
      }
    }
    launched.message = { ...launched.message, started };
  }
  return launched;
}

/** After a send that timed out: how often and how many times to look for its turn. */
export const SEND_LAND_CHECK_MS = 1000;
export const SEND_LAND_CHECKS = 10;

/**
 * Send the first message, once more if the first send timed out and never landed (task
 * P10.SS1.SH1.T140). The core pastes only into a quiet screen, so a send into a program still
 * drawing its start-up screen can outlast the reply limit while the core still holds it. Before
 * sending again, look for the turn that send would start (the turn counter moved past `turn`, or
 * the program is working): a brief that landed late is not pasted twice. A second timeout, or
 * any other error, is thrown to the caller.
 */
export async function sendFirstMessage(
  client: Pick<HcClient, "call">,
  address: string,
  message: string,
  turn: number,
  sleep: (ms: number) => Promise<void>,
): Promise<{ started: boolean | null; landedLate?: true; resent?: true }> {
  const ops = createTerminalOps(client);
  try {
    const sent = await ops.send(address, message);
    return { started: sent.started ?? null };
  } catch (e) {
    if (!(e instanceof HcTimeoutError)) throw e;
  }
  for (let i = 0; i < SEND_LAND_CHECKS; i++) {
    const t = await client.call("terminal.get", { terminal: address });
    if ((t.turn ?? 0) > turn || agentState(t) === "working")
      return { started: true, landedLate: true };
    const state = agentState(t);
    if (state === "exited" || state === "error")
      throw new AdapterError(
        state,
        `the first message timed out and the program then ${state === "exited" ? "ended" : "reported an error"}`,
      );
    await sleep(SEND_LAND_CHECK_MS);
  }
  const again = await ops.send(address, message);
  return { started: again.started ?? null, resent: true };
}

/** After a first message that started no turn: how often and how many times to look for one. */
const SUBMIT_CHECK_MS = 1000;
const SUBMIT_CHECKS = 5;

/** After a Codex `[PROMPT]` start that first reports `idle` at turn 0: how long to wait for Turn 1. */
export const PROMPT_START_WAIT_MS = 30_000;

/**
 * End the agent's program and remove its terminal, and the tunnel it was given
 * (see TUNNEL_LABEL), if any. Safe on one already gone.
 *
 * Everything the program started ends with it (ticket W5, src/agent-tree.ts): a test run or a
 * server the agent left going does not outlive its terminal. Teardown, sleep, rewind and every
 * other caller close an agent through here, so they all end the whole tree.
 */
export async function closeAgent(
  client: Pick<HcClient, "call">,
  address: string,
  o: StopOptions = {},
): Promise<Stopped> {
  const ops = createTerminalOps(client);
  const before = await client
    .call("terminal.get", { terminal: address })
    .catch(() => undefined);
  const tunnel = before?.labels?.[TUNNEL_LABEL];
  const s = await stopTerminal(client, address, {
    ...o,
    before: before ?? null,
  });
  if (s.terminal.state === "finished") await ops.remove(address);
  if (tunnel !== undefined) {
    const k = await stopTerminal(client, tunnel, o).catch(() => undefined);
    if (k?.terminal.state === "finished") await ops.remove(tunnel);
  }
  // What the look after the ending found: a caller that says "closed" reads it first (`stopLine`).
  return s;
}

/**
 * End the agent's program and everything it started, and leave its finished terminal where it
 * is (the Stop button: the agent can be started again and its last screen read).
 */
export function stopAgent(
  client: Pick<HcClient, "call">,
  address: string,
  o: StopOptions = {},
): Promise<Stopped> {
  return stopTerminal(client, address, o);
}

export interface AgentRow {
  address: string;
  name: string | null;
  class: string;
  state: AgentState;
  /** Its terminal is live but holds only a shell: the agent stopped responding. */
  agent_missing?: true;
  /** The program's own status word (`done`, `working`, ...), null if it has none. */
  status: string | null;
  turn: number;
  cwd: string;
  /** The model it was started with; absent when the harness chose its own. */
  model?: string;
  /** "local" or "starfleet" (OmniRoute); absent on the harness's own login. */
  route?: string;
  /** The task the agent was started for, when it carries one. */
  task?: string;
  /**
   * The spacedock (repo) the agent works in, from its `fleet.spacedock` label. Two repos can
   * hold the same task id, so a task is the pair of this and `task` (task P2.SS1.SH1.T74).
   */
  spacedock?: string;
}

/** The terminals started as agents (those with a class label), with their states. */
export async function listAgents(
  client: Pick<HcClient, "call">,
  opts: { all?: boolean } = {},
): Promise<AgentRow[]> {
  const { terminals } = await client.call("terminal.list", {
    ...(opts.all ? { all: true } : {}),
  });
  return terminals
    .filter((t) => typeof t.labels?.[CLASS_LABEL] === "string")
    .map((t) => ({
      address: t.address,
      name: t.name ?? null,
      class: t.labels[CLASS_LABEL] as string,
      state: agentState(t),
      ...(agentMissing(t) ? { agent_missing: true as const } : {}),
      status: t.status?.state ?? null,
      turn: t.turn ?? 0,
      cwd: t.cwd,
      ...(modelOf(t) === null ? {} : { model: modelOf(t) as string }),
      ...(routeOf(t) === null ? {} : { route: routeOf(t) as string }),
      ...(typeof t.labels[TASK_LABEL] === "string"
        ? { task: t.labels[TASK_LABEL] }
        : {}),
      ...(typeof t.labels[SPACEDOCK_LABEL] === "string"
        ? { spacedock: t.labels[SPACEDOCK_LABEL] }
        : {}),
    }));
}
