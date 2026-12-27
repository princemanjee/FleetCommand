// `fleetctl guard` (task P17.SS1.SH1.T1): the command guard's setting, a way to try a command
// against the rules, and the hook the harnesses run before each shell command.
//   fleetctl guard [on|off] [--json]
//   fleetctl guard check [--shell posix|powershell|cmd|any] <command...>
//   fleetctl guard hook --repo <path> --task <id> [--harness claude-code|codex|antigravity|opencode]
//   fleetctl guard level --level <admiral|commodore|captain> [--repo <path>] [--ship|--station|--planet <id>]
//     the hook of an orchestrator below the First Mate (task P28.SS2.SH1.T1, src/level-bash.ts)
import { checkCommand, type GuardShell } from "./command-guard.ts";
import {
  GUARD_USAGE,
  GuardSettingError,
  readGuardSetting,
  runGuardHook,
  writeGuardSetting,
} from "./command-guard-hook.ts";
import type { FleetHomeOptions } from "./fleet-home.ts";
import { checkHeredocWrite } from "./heredoc-guard.ts";
import { levelRefusalMessage, runLevelHook } from "./level-bash.ts";
import { fileGuardRefusal } from "./memory-filing.ts";

export interface GuardCommandOptions extends FleetHomeOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Standard input for `hook`; default: the process's. */
  stdin?: () => Promise<string>;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function runGuardCommand(
  args: string[],
  o: GuardCommandOptions,
): Promise<number> {
  if (args[0] === "hook") {
    const repo = flag(args, "--repo");
    const task = flag(args, "--task");
    if (repo === undefined || task === undefined) {
      o.err(GUARD_USAGE);
      return 1;
    }
    const harness = flag(args, "--harness") ?? "claude-code";
    const text = await (o.stdin ?? readStdin)();
    const r = await runGuardHook(
      text,
      { repo, task, harness },
      {
        ...o,
        file: async (info) => {
          await fileGuardRefusal(repo, info, o);
        },
      },
    );
    // Antigravity reads its answer from standard output: a gate exits 0 with {"decision":"deny"};
    // `{}` (no decision) lets the call go on to its normal permission checks.
    if (harness === "antigravity") {
      o.out(
        JSON.stringify(
          r.code === 2 ? { decision: "deny", reason: r.message } : {},
        ),
      );
      return 0;
    }
    if (r.message !== undefined) o.err(r.message);
    return r.code;
  }
  if (args[0] === "level") {
    // This is the hook of a launch: whatever goes wrong, the command it was asked about does
    // not run. Claude Code lets a command through on any exit but 2, so every end here is 0
    // (run it) or 2 (refused, with words that say why and how to go on).
    const level = flag(args, "--level");
    if (level === undefined || level.startsWith("--")) {
      o.err(
        levelRefusalMessage(
          "level not named",
          "the guard was started without --level, so it cannot tell which commands are yours; fleetctl guard level --level <admiral|commodore|captain> [--repo <path>]",
        ),
      );
      return 2;
    }
    try {
      const repoRoot = flag(args, "--repo");
      // The plan item the level holds: a Captain's Ship, a Commodore's Space Station, an Admiral's Planet.
      const holds =
        flag(args, "--ship") ??
        flag(args, "--station") ??
        flag(args, "--planet");
      const r = runLevelHook(await (o.stdin ?? readStdin)(), {
        level,
        ...(repoRoot === undefined ? {} : { repoRoot }),
        ...(holds === undefined ? {} : { holds }),
        ...(o.home === undefined ? {} : { home: o.home }),
      });
      if (r.message !== undefined) o.err(r.message);
      return r.code;
    } catch (e) {
      o.err(
        levelRefusalMessage(
          level,
          `the guard failed (${e instanceof Error ? e.message : String(e)})`,
        ),
      );
      return 2;
    }
  }
  if (args[0] === "check") {
    const shell = (flag(args, "--shell") ?? "any") as GuardShell;
    const rest = args.slice(1).filter((a, i, all) => {
      return a !== "--shell" && all[i - 1] !== "--shell";
    });
    if (!/^(posix|powershell|cmd|any)$/.test(shell) || rest.length === 0) {
      o.err(GUARD_USAGE);
      return 1;
    }
    const text = rest.join(" ");
    const wrecks = checkCommand(text, shell);
    const v = wrecks.blocked
      ? wrecks
      : checkHeredocWrite(text, { inside: [process.cwd()] });
    o.out(v.blocked ? `refused: ${v.rule}: ${v.reason}` : "allowed");
    return v.blocked ? 2 : 0;
  }
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  if (
    rest.length > 1 ||
    (rest[0] !== undefined && !/^(on|off)$/.test(rest[0]))
  ) {
    o.err(GUARD_USAGE);
    return 1;
  }
  let value: "on" | "off";
  try {
    value =
      rest[0] === undefined
        ? readGuardSetting(o)
        : writeGuardSetting(rest[0] as "on" | "off", o);
  } catch (e) {
    if (e instanceof GuardSettingError) {
      o.err(`fleetctl guard: ${e.message}`);
      return 1;
    }
    throw e;
  }
  o.out(
    json ? JSON.stringify({ command_guard: value }) : `command guard: ${value}`,
  );
  return 0;
}
