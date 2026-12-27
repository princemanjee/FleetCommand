// The sign that the owner's own hand runs a command (task P29.SS2.SH1.T1). "No agent variable is set" was taken for the
// owner, so an agent became the owner by leaving a variable out. What is read here is not the caller's to leave out: the
// programs that started this one, as the system lists them. From this command up to a terminal the owner opened there
// may be shells only. An agent's program (claude, codex, node, ...) in between is no shell, and a command that was cut
// loose from its parents reaches no terminal; both give no sign.
//
// In a terminal of herdr-core, the core itself says which terminal this is: the process of the terminal named by
// HC_TERMINAL_ID must be one of the parents, with no agent's role on it and not started from another terminal.
//
// What this does not stop: a program that makes the owner's desktop start the command for it. That takes a deliberate
// step; leaving something out no longer does.
import { processStarted } from "./check-procs.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { sampleParents } from "./process-tree.ts";

type Env = Record<string, string | undefined>;

/** A program above this one: its process id and its name, in lower case, with no folder and no `.exe`. */
export interface Ancestor {
  pid: number;
  name: string;
}

/** A terminal of herdr-core as the core knows it. */
export interface CoreTerminal {
  pid?: number | null;
  /** Its role label, when it has one. */
  role?: string;
  /** The terminal that started it. */
  parent?: string | null;
}

/** Shells, and what starts fleetctl itself. */
const SHELLS = new Set(
  "cmd powershell pwsh bash sh zsh fish dash nu login sudo conhost openconsole bun fleetctl".split(
    " ",
  ),
);
/** Programs a person opens a shell with. */
const TERMINALS = new Set(
  "windowsterminal explorer mintty terminal iterm2 ghostty alacritty kitty wezterm-gui gnome-terminal-server konsole xterm".split(
    " ",
  ),
);
const CORE = new Set(["herdr-core", "hc"]);

const plainName = (command: string) =>
  (command.split(/[\\/]/).pop() ?? "")
    .toLowerCase()
    .replace(/^-/, "")
    .replace(/\.exe$/, "");

/** Windows keeps the id of a parent that has ended, and gives that id to a later program: that one is no parent. */
function startedLater(parent: number, child: number): boolean {
  if (process.platform !== "win32") return false;
  const p = processStarted(parent);
  const c = processStarted(child);
  return p === undefined || c === undefined || BigInt(p) > BigInt(c);
}

/** The programs above this one, the nearest first; undefined when the system cannot say. */
export function ancestors(): Ancestor[] | undefined {
  const names = new Map<number, string>();
  const parents = sampleParents(names);
  if (parents === undefined) return undefined;
  const out: Ancestor[] = [];
  const seen = new Set([process.pid]);
  let child = process.pid;
  for (;;) {
    const pid = parents.get(child);
    const name = pid === undefined ? undefined : names.get(pid);
    if (pid === undefined || name === undefined || seen.has(pid)) return out;
    if (startedLater(pid, child)) return out;
    seen.add(pid);
    out.push({ pid, name: plainName(name) });
    child = pid;
  }
}

const NO_SIGN = "nothing shows that this is the owner's own terminal";

/** Why these parents are no sign of the owner's hand, or undefined when they are one. */
export function unsigned(
  chain: readonly Ancestor[] | undefined,
  terminal: CoreTerminal | undefined,
  agentRoles: readonly string[],
): string | undefined {
  for (const a of chain ?? []) {
    if (SHELLS.has(a.name)) continue;
    if (TERMINALS.has(a.name)) return undefined;
    if (!CORE.has(a.name)) return `${NO_SIGN}: it was started by ${a.name}`;
    const own =
      terminal !== undefined &&
      typeof terminal.pid === "number" &&
      (chain ?? []).some((x) => x.pid === terminal.pid);
    if (!own)
      return `${NO_SIGN}: herdr-core does not know this command's terminal`;
    if (terminal.role !== undefined && agentRoles.includes(terminal.role))
      return `this runs in an agent's terminal (${terminal.role})`;
    return terminal.parent
      ? `${NO_SIGN}: another terminal (${terminal.parent}) started this one`
      : undefined;
  }
  return NO_SIGN;
}

async function coreTerminal(env: Env): Promise<CoreTerminal | undefined> {
  const id = (env.HC_TERMINAL_ID ?? "").trim();
  if (id === "") return undefined;
  try {
    const session = await connectHc();
    try {
      const client = createHcClient(session);
      await client.hello();
      const t = await client.call("terminal.get", { terminal: id });
      const role = t.labels?.["fleet.role"];
      return {
        pid: t.pid,
        parent: t.parent,
        ...(role === undefined ? {} : { role }),
      };
    } finally {
      session.close();
    }
  } catch {
    return undefined;
  }
}

/** Why this command is not signed by the owner's own hand, or undefined when it is. */
export async function readOwnerSign(
  env: Env,
  agentRoles: readonly string[],
): Promise<string | undefined> {
  return unsigned(ancestors(), await coreTerminal(env), agentRoles);
}

/** How the sign is read. Only the test preload changes it: the suite itself may run under an agent. */
export const ownerSign: { read: typeof readOwnerSign } = {
  read: readOwnerSign,
};
