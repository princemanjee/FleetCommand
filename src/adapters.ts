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
import { HcError, type HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";

/** A question a harness asks before it will work, and the keys that answer it. */
export interface TrustPrompt {
  /** Text that identifies the prompt on screen (matched ignoring case). */
  text: string;
  /** The keys that accept it (`enter`, `y`, ...). */
  keys: string[];
}

/** One harness, as data. */
export interface ShipClass {
  /** The class name: the label value on its terminals and the CLI argument. */
  name: string;
  description: string;
  /** The program, found through PATH by the core. */
  program: string;
  /** Arguments that always go first. */
  args: string[];
  /** The flag that picks a model, followed by the model name. */
  modelFlag: string;
  /** The cheapest model the harness offers: what proof runs use. */
  cheapModel: string;
  /** Environment overrides for the program; omit to keep the core's own. */
  env?: Record<string, string>;
  /** Prompts to answer when they show up while the agent starts. */
  trustPrompts: TrustPrompt[];
}

/** What an agent is doing, in the words `fleetctl agent ls` prints. */
export type AgentState =
  | "starting" // running, but the program has not reported a status yet
  | "idle" // waiting for a message (the harness says idle, or done with a turn)
  | "working"
  | "blocked" // waiting for a person: permission, a question or sign-in
  | "error"
  | "exited" // the program ended
  | "unknown"; // a status word this build does not know

/** The label that marks a terminal as an agent and names its class. */
export const CLASS_LABEL = "fleet.class";

export const SHIP_CLASSES: readonly ShipClass[] = [
  {
    name: "claude-code",
    description: "Claude Code",
    program: "claude",
    args: [],
    modelFlag: "--model",
    cheapModel: "haiku",
    // The safety check starts on "No, exit": Enter alone would end the program.
    trustPrompts: [
      {
        text: "Is this a project you created or one you trust",
        keys: ["down", "enter"],
      },
    ],
  },
  {
    name: "codex",
    description: "OpenAI Codex CLI",
    program: "codex",
    args: [],
    modelFlag: "--model",
    cheapModel: "gpt-5.1-codex-mini",
    trustPrompts: [
      {
        text: "Do you trust the contents of this directory",
        keys: ["enter"],
      },
    ],
  },
];

export class AdapterError extends HcError {
  /** `unknown_class`, `exited`, `error` or `not_ready`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** A class by name, or an AdapterError listing the known names. */
export function findShipClass(
  name: string,
  classes: readonly ShipClass[] = SHIP_CLASSES,
): ShipClass {
  const found = classes.find((c) => c.name === name);
  if (found === undefined)
    throw new AdapterError(
      "unknown_class",
      `unknown ship class "${name}"; known: ${classes.map((c) => c.name).join(", ")}`,
    );
  return found;
}

/** The argument list that starts the class: program first, no shell involved. */
export function buildArgv(
  cls: ShipClass,
  opts: { model?: string; extraArgs?: readonly string[] } = {},
): string[] {
  return [
    cls.program,
    ...cls.args,
    ...(opts.model === undefined ? [] : [cls.modelFlag, opts.model]),
    ...(opts.extraArgs ?? []),
  ];
}

const STATE_WORDS: Record<string, AgentState> = {
  idle: "idle",
  done: "idle",
  working: "working",
  blocked: "blocked",
  error: "error",
};

/** The state of a terminal, from what the core reports for it. */
export function agentState(t: Terminal): AgentState {
  if (t.state === "finished") return "exited";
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
  labels?: Record<string, string>;
  /** How long to wait for the agent to become idle. Default 60000 ms. */
  readyTimeoutMs?: number;
  /** How often to look at the terminal. Default 500 ms. */
  pollMs?: number;
}

export interface LaunchDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface Launched {
  address: string;
  class: string;
  /** The terminal as the core reported it when the agent became idle. */
  terminal: Terminal;
  /** Whether the first message was sent, and whether the agent started on it. */
  message?: { started: boolean | null };
  /** Trust prompts that were answered while starting. */
  answered: string[];
}

/** The pause between the keys that answer a prompt, in ms. */
const KEY_GAP_MS = 400;

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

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
  const run = await ops.run(buildArgv(cls, opts), {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.name === undefined ? {} : { name: opts.name }),
    ...(cls.env === undefined ? {} : { env: cls.env }),
    labels: { ...opts.labels, [CLASS_LABEL]: cls.name },
    no_parent: true,
    no_notify: true,
  });
  const address = run.address;
  const deadline = now() + (opts.readyTimeoutMs ?? 60_000);
  const pollMs = opts.pollMs ?? 500;
  const answered: string[] = [];
  const asked = new Set<string>();
  let terminal: Terminal | undefined;
  let state: AgentState = "starting";
  try {
    for (;;) {
      terminal = await client.call("terminal.get", { terminal: address });
      state = agentState(terminal);
      if (state === "idle") break;
      if (state === "exited" || state === "error")
        throw new AdapterError(
          state,
          state === "exited"
            ? `${cls.name} ended before it was ready (${terminal.reason ?? "no reason given"}, exit code ${terminal.exit_code ?? "none"})`
            : `${cls.name} reported an error before it was ready${terminal.status?.msg ? `: ${terminal.status.msg}` : ""}`,
        );
      // Not idle yet: a trust prompt may be what it is waiting on.
      const screen = (await ops.read(address)).text.toLowerCase();
      for (const p of cls.trustPrompts) {
        if (asked.has(p.text) || !screen.includes(p.text.toLowerCase()))
          continue;
        asked.add(p.text);
        // One key at a time: a menu that gets "down" and "enter" together can
        // take the Enter before the move, and the default there is "No, exit".
        for (const key of p.keys) {
          await ops.keys(address, [key]);
          await sleep(KEY_GAP_MS);
        }
        answered.push(p.text);
      }
      if (now() >= deadline)
        throw new AdapterError(
          "not_ready",
          `${cls.name} was still ${state} after ${opts.readyTimeoutMs ?? 60_000} ms`,
        );
      await sleep(pollMs);
    }
  } catch (e) {
    await closeAgent(client, address).catch(() => undefined);
    throw e;
  }
  const launched: Launched = {
    address,
    class: cls.name,
    terminal,
    answered,
  };
  if (opts.message !== undefined) {
    const sent = await ops.send(address, opts.message);
    launched.message = { started: sent.started ?? null };
  }
  return launched;
}

/** End the agent's program and remove its terminal. Safe on one already gone. */
export async function closeAgent(
  client: Pick<HcClient, "call">,
  address: string,
): Promise<void> {
  const ops = createTerminalOps(client);
  const t = await ops.kill(address);
  if (t.state === "finished") await ops.remove(address);
}

export interface AgentRow {
  address: string;
  name: string | null;
  class: string;
  state: AgentState;
  /** The program's own status word (`done`, `working`, ...), null if it has none. */
  status: string | null;
  turn: number;
  cwd: string;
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
      status: t.status?.state ?? null,
      turn: t.turn ?? 0,
      cwd: t.cwd,
    }));
}
