// Plan task 71: the `hp` compatibility command. Agents whose instructions still name HyperView's
// `hp` run `hp <verb> ...`; this maps the arguments to fleetctl and runs the same code, so
// `hp task list --json` and `fleetctl task list --json` print the same output. Commands that are
// the same in both (task, plan, agent, secret set ...) pass through unchanged; `docs/verb-map.md`
// lists the ones that differ, and the renames that are plain word swaps are the table below.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname } from "node:path";
import { joinPath, type Platform } from "./paths.ts";

type Rewrite = (rest: string[]) => string[];

/** An hp command that must not run as typed; the message says why. */
export class HpRefusal extends Error {}

/**
 * `project rm` names its spacedock (a path or `--p <name>`); without one, `decommission` would act on
 * the current folder, so it is refused. The `--confirm <name>` hp asks for is dropped.
 */
function spacedockToRemove(rest: string[]): string[] {
  const out: string[] = [];
  let named = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--p" || a === "--confirm") {
      const v = rest[++i];
      if (a === "--p" && v !== undefined && !v.startsWith("--")) {
        out.push(v);
        named = true;
      }
    } else {
      out.push(a);
      if (!a.startsWith("--")) named = true;
    }
  }
  if (!named)
    throw new HpRefusal(
      "fleetctl hp project rm: name the spacedock to remove (a path or --p <name>); it never acts on the current folder",
    );
  return out;
}

/** hp commands whose fleetctl form is a different word or a status move. */
const REWRITES: Record<string, Rewrite> = {
  "secret rm": (r) => ["secret", "remove", ...r],
  "task backlog": (r) => [
    "task",
    "set",
    ...r.slice(0, 1),
    "--status",
    "backlog",
    ...r.slice(1),
  ],
  "task todo": (r) => [
    "task",
    "set",
    ...r.slice(0, 1),
    "--status",
    "todo",
    ...r.slice(1),
  ],
  "task review": (r) => [
    "task",
    "set",
    ...r.slice(0, 1),
    "--status",
    "review",
    ...r.slice(1),
  ],
  "worktree prune": (r) => [
    "berth",
    "return",
    ...r.slice(0, 1),
    "--discard",
    ...r.slice(1),
  ],
  "worktree diff": (r) => ["berth", "diff", ...r],
  "worktree merge": (r) => ["berth", "merge", ...r],
  "project new": (r) => ["commission", ...r],
  "project rm": (r) => ["decommission", ...spacedockToRemove(r)],
  "project docs": (r) => ["brief", "render", ...r],
  "nudges flush": (r) => ["nudge", "flush", ...r],
  "mr approve": (r) => ["mr", "approve", ...r],
};

/** Map hp arguments to fleetctl arguments. An unknown command is passed through unchanged. */
export function mapHpArgs(args: string[]): string[] {
  if (args[0] === "say" && args.length >= 3)
    return ["inbox", "send", ...args.slice(1)];
  if (args.length >= 2) {
    const rewrite = REWRITES[`${args[0]} ${args[1]}`];
    if (rewrite) return rewrite(args.slice(2));
  }
  return args;
}

/** True when this process was started under the name `hp` (a shim or a copy of the binary). */
export function invokedAsHp(argv0: string | undefined): boolean {
  if (argv0 === undefined) return false;
  return /^hp(\.exe|\.cmd|\.ps1|\.ts)?$/i.test(
    basename(argv0.replaceAll("\\", "/")),
  );
}

const HP_USAGE =
  "Usage: fleetctl hp <hp command> [args...] | fleetctl hp install [--dir <folder>]";

export interface HpDeps {
  /** Run a fleetctl command (the program's own `main`). */
  run: (args: string[]) => number | Promise<number>;
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  /** The folder fleetctl is in, for `install` (the binary's folder). */
  binDir?: string;
  pathEnv?: string;
}

/** The two shims: `hp.cmd` for cmd and PowerShell, `hp` for Bash and Zsh (Git Bash included). */
export function shimFiles(): { name: string; mode: number; text: string }[] {
  return [
    {
      name: "hp.cmd",
      mode: 0o644,
      text: '@echo off\r\n"%~dp0fleetctl.exe" hp %*\r\nexit /b %errorlevel%\r\n',
    },
    {
      name: "hp",
      mode: 0o755,
      text:
        '#!/bin/sh\nd=$(dirname "$0")\nif [ -x "$d/fleetctl" ]; then exec "$d/fleetctl" hp "$@"; fi\n' +
        'if [ -x "$d/fleetctl.exe" ]; then exec "$d/fleetctl.exe" hp "$@"; fi\nexec fleetctl hp "$@"\n',
    },
  ];
}

export function installHp(
  dir: string,
  pathEnv: string,
  platform: Platform,
  out: (l: string) => void,
): void {
  mkdirSync(dir, { recursive: true });
  for (const s of shimFiles()) {
    const file = joinPath({ platform }, dir, s.name);
    writeFileSync(file, s.text);
    chmodSync(file, s.mode);
    out(`wrote ${file}`);
  }
  const onPath = pathEnv
    .split(platform === "win32" ? ";" : delimiter)
    .some(
      (p) =>
        p !== "" &&
        (platform === "win32"
          ? p.toLowerCase() === dir.toLowerCase()
          : p === dir),
    );
  out(
    onPath
      ? `${dir} is on PATH: hp works in PowerShell, cmd, Bash and Zsh`
      : `${dir} is not on PATH: add it to PATH so hp is found beside fleetctl`,
  );
}

/** `fleetctl hp ...`, and the program run under the name `hp`. */
export async function runHpCommand(
  args: string[],
  deps: HpDeps,
): Promise<number> {
  if (args.length === 0) {
    deps.err(HP_USAGE);
    return 1;
  }
  if (args[0] === "install") {
    let dir = deps.binDir;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--dir" && args[i + 1] !== undefined) dir = args[++i];
      else {
        deps.err(HP_USAGE);
        return 1;
      }
    }
    if (dir === undefined || !existsSync(dirname(dir))) {
      deps.err(
        "fleetctl hp install: no folder to install into; pass --dir <folder>",
      );
      return 1;
    }
    installHp(
      dir,
      deps.pathEnv ?? process.env.PATH ?? "",
      deps.platform ?? (process.platform as Platform),
      deps.out,
    );
    return 0;
  }
  let mapped: string[];
  try {
    mapped = mapHpArgs(args);
  } catch (e) {
    if (e instanceof HpRefusal) {
      deps.err(e.message);
      return 1;
    }
    throw e;
  }
  return deps.run(mapped);
}
