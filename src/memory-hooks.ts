// Harness memory hooks (plan task 90): MemPalace's session hooks for Claude Code and Codex,
// pointed at Memory Alpha's hub. The hook command is MemPalace's own program called directly
// (`mempalace hook run ...`), never a `.sh` script or a `bash` wrapper, so it runs on Windows
// with no Bash. The hub's address and the agent's name reach the hook through environment
// values in the harness settings (the agent's name makes the diary entry land in that agent's
// Service Jacket). This module only edits the harness settings file it is given. Standard
// library only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { readRecord, type MemoryOptions } from "./memory-alpha.ts";
import { joinPath, stripBom, type Platform } from "./paths.ts";

export class HookError extends Error {}

export const HARNESSES = ["claude-code", "codex"] as const;
export type Harness = (typeof HARNESSES)[number];
/** MemPalace's hook events, and the harness event each one is wired to. */
export const HOOK_EVENTS = ["session-start", "stop", "precompact"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HUB_ENV = "MEMPALACE_HUB_URL";
export const AGENT_ENV = "MEMPALACE_AGENT_NAME";
/** What marks a hook entry as installed here, so a second install replaces and never duplicates it. */
const OWNED = "mempalace hook run";

const HARNESS_EVENT: Record<Harness, Record<HookEvent, string>> = {
  "claude-code": {
    "session-start": "SessionStart",
    stop: "Stop",
    precompact: "PreCompact",
  },
  codex: {
    "session-start": "SessionStart",
    stop: "Stop",
    precompact: "PreCompact",
  },
};

/** The program and arguments of one hook: MemPalace itself, no shell and no Bash. */
export function hookArgv(harness: Harness, event: HookEvent): string[] {
  return ["mempalace", "hook", "run", "--hook", event, "--harness", harness];
}

/** The command line stored in the settings: plain words, nothing a shell must interpret. */
export function hookCommand(harness: Harness, event: HookEvent): string {
  return hookArgv(harness, event).join(" ");
}

/** Where a harness keeps its user-level hooks file. */
export function defaultHooksFile(
  harness: Harness,
  o: { platform?: Platform; home?: string } = {},
): string {
  const p = {
    platform: o.platform ?? (process.platform as Platform),
  };
  const h = o.home ?? homedir();
  return harness === "claude-code"
    ? joinPath(p, h, ".claude", "settings.json")
    : joinPath(p, h, ".codex", "hooks.json");
}

type Json = Record<string, unknown>;

function readJson(file: string): Json {
  if (!existsSync(file)) return {};
  try {
    const v = JSON.parse(stripBom(readFileSync(file, "utf8")));
    if (v === null || typeof v !== "object" || Array.isArray(v))
      throw new Error("not an object");
    return v as Json;
  } catch {
    throw new HookError(`${file} is not a JSON object; left unchanged`);
  }
}

function isOwned(group: unknown): boolean {
  const hooks = (group as { hooks?: unknown })?.hooks;
  return (
    Array.isArray(hooks) &&
    hooks.some(
      (h) =>
        typeof (h as { command?: unknown })?.command === "string" &&
        ((h as { command: string }).command as string).includes(OWNED),
    )
  );
}

export interface InstallOptions extends MemoryOptions {
  harness: Harness;
  /** The settings file to edit; the harness's user-level file when omitted. */
  file?: string;
  /** Hub address; Memory Alpha's recorded hub when omitted. */
  hub?: string;
  /** The agent whose Service Jacket the diary entries go to. */
  agent?: string;
}

export interface InstallResult {
  file: string;
  hub: string;
  events: string[];
  commands: string[];
}

function hubAddress(o: InstallOptions): string {
  if (o.hub !== undefined) return o.hub;
  const h = readRecord(o).hub;
  const a = h?.public_address ?? h?.address;
  if (a === undefined)
    throw new HookError(
      "no hub recorded for Memory Alpha: start it with fleetctl memory hub start, or pass --hub <url>",
    );
  return a;
}

/**
 * Add the session hooks to a harness settings file. Existing hooks and settings stay; a
 * previous install is replaced, so running twice changes nothing.
 */
export function installHooks(o: InstallOptions): InstallResult {
  const file = o.file ?? defaultHooksFile(o.harness, o);
  const hub = hubAddress(o);
  const doc = readJson(file);
  const hooks = (
    typeof doc.hooks === "object" &&
    doc.hooks !== null &&
    !Array.isArray(doc.hooks)
      ? doc.hooks
      : {}
  ) as Record<string, unknown[]>;
  const commands: string[] = [];
  const events: string[] = [];
  for (const ev of HOOK_EVENTS) {
    const name = HARNESS_EVENT[o.harness][ev];
    const kept = (Array.isArray(hooks[name]) ? hooks[name] : []).filter(
      (g) => !isOwned(g),
    );
    const command = hookCommand(o.harness, ev);
    kept.push({ hooks: [{ type: "command", command }] });
    hooks[name] = kept;
    commands.push(command);
    events.push(name);
  }
  doc.hooks = hooks;
  const env = (
    typeof doc.env === "object" && doc.env !== null && !Array.isArray(doc.env)
      ? doc.env
      : {}
  ) as Record<string, string>;
  env[HUB_ENV] = hub;
  if (o.agent !== undefined) env[AGENT_ENV] = o.agent;
  doc.env = env;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return { file, hub, events, commands };
}

/** Every hook command in the file that this module installed, for `status` and the tests. */
export function installedHooks(file: string): string[] {
  const hooks = readJson(file).hooks;
  if (typeof hooks !== "object" || hooks === null) return [];
  const out: string[] = [];
  for (const groups of Object.values(hooks as Record<string, unknown>))
    if (Array.isArray(groups))
      for (const g of groups)
        if (isOwned(g))
          for (const h of (g as { hooks: { command?: string }[] }).hooks)
            if (h.command?.includes(OWNED)) out.push(h.command);
  return out;
}
