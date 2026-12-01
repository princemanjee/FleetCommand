// `fleetctl dev zero-token` (plan task 52): the zero-token measurement. The First Mate must
// spend no model turns while Commanders run without an actionable event (the watcher and the
// wake rules decide what is actionable). The check finds the First Mate's transcript through
// its Ship Class adapter (`transcripts` in src/adapters.ts), counts its turns, waits for the
// window, counts again, and passes only when no new turn appeared. The window is the same on
// Windows and macOS; only the transcript folder differs, and the adapter and the path module
// own that. Standard library only.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { findShipClass, type TranscriptLocation } from "../src/adapters.ts";
import { joinPath, type Platform } from "../src/paths.ts";

export const ZERO_TOKEN_USAGE =
  "Usage: fleetctl dev zero-token [--class <ship class>] [--window <seconds>] [--cwd <path>] [--home <path>]";

/** The default window: ten minutes. */
export const DEFAULT_WINDOW_SECONDS = 600;

/** Every `.jsonl` file under `dir`, recursively (a missing folder is empty). */
function transcriptFiles(dir: string, platform: Platform): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = joinPath({ platform }, dir, name);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue; // gone between the listing and the stat
    }
    if (isDir) found.push(...transcriptFiles(full, platform));
    else if (name.endsWith(".jsonl")) found.push(full);
  }
  return found;
}

/**
 * The number of turns in a transcript folder. A turn is one assistant message: Claude Code
 * writes one line for each content block of a message, all with the same message id, so ids
 * are counted once. A last line still being written is ignored.
 */
export function countTurns(
  location: TranscriptLocation,
  platform: Platform = process.platform as Platform,
): number {
  const seen = new Set<string>();
  let anonymous = 0;
  for (const file of transcriptFiles(location.dir, platform)) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      const id = location.turnId(value);
      if (id === undefined) continue;
      if (id === "") anonymous++;
      else seen.add(`${file}\u0000${id}`);
    }
  }
  return seen.size + anonymous;
}

export interface ZeroTokenResult {
  before: number;
  after: number;
  /** New First Mate turns in the window. */
  turns: number;
  windowSeconds: number;
  pass: boolean;
}

/** Count, wait for the window, count again. `wait` is a parameter so a test need not sleep. */
export async function measureZeroToken(o: {
  location: TranscriptLocation;
  windowSeconds: number;
  wait?: (ms: number) => Promise<void>;
  platform?: Platform;
}): Promise<ZeroTokenResult> {
  const wait =
    o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const before = countTurns(o.location, o.platform);
  await wait(o.windowSeconds * 1000);
  const after = countTurns(o.location, o.platform);
  const turns = after - before;
  return {
    before,
    after,
    turns,
    windowSeconds: o.windowSeconds,
    pass: turns === 0,
  };
}

/** The `dev zero-token` command: one PASS or FAIL line, exit 0 only on zero new turns. */
export async function runZeroTokenCommand(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  let className = "claude-code";
  let windowSeconds = DEFAULT_WINDOW_SECONDS;
  let cwd = process.cwd();
  let home = homedir();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const eq = a.indexOf("=");
    const flag = eq === -1 ? a : a.slice(0, eq);
    const value = (): string | undefined =>
      eq === -1 ? args[++i] : a.slice(eq + 1);
    if (flag === "--class") className = value() ?? "";
    else if (flag === "--cwd") cwd = value() ?? "";
    else if (flag === "--home") home = value() ?? "";
    else if (flag === "--window") {
      const v = Number(value());
      if (!Number.isFinite(v) || v < 0) {
        o.err(ZERO_TOKEN_USAGE);
        return 1;
      }
      windowSeconds = v;
    } else {
      o.err(ZERO_TOKEN_USAGE);
      return 1;
    }
  }
  if (className === "" || cwd === "" || home === "") {
    o.err(ZERO_TOKEN_USAGE);
    return 1;
  }
  try {
    const shipClass = findShipClass(className);
    if (shipClass.transcripts === undefined) {
      o.err(
        `fleetctl dev zero-token: ship class ${className} has no transcript locator`,
      );
      return 1;
    }
    const location = shipClass.transcripts({ home, cwd });
    if (
      transcriptFiles(location.dir, process.platform as Platform).length === 0
    ) {
      o.out(
        `FAIL zero-token: no First Mate transcript found at ${location.dir}`,
      );
      return 1;
    }
    const r = await measureZeroToken({ location, windowSeconds });
    const text = `zero-token: ${r.turns} new First Mate turns in ${r.windowSeconds} s (${r.before} before, ${r.after} after)`;
    o.out(`${r.pass ? "PASS" : "FAIL"} ${text}`);
    return r.pass ? 0 : 1;
  } catch (e) {
    o.err(
      `fleetctl dev zero-token: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
}
