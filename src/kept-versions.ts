// Each other machine's `fleetctl --version` answer, kept (task P10.SS1.SH1.T237). `fleetctl --fleet <machine>` used to
// ask it before every command, so every FleetView read of another machine started two programs there. It is now kept
// per machine in `<fleet home>/kept/versions.json`, shared by every fleetctl on this machine, and asked again only when
// the program there changed: the command is sent as `fleetctl --expect-version <kept> <command>`, and a fleetctl that is
// not that build refuses before doing anything (exit VERSION_CHANGED_CODE), so the caller asks once more and sends again.
// A fleetctl from before the flag prints its usage; its answer is then kept UNCHECKED_KEEP_MS without the check.
// Standard library only.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const EXPECT_FLAG = "--expect-version";
/** The exit code of a fleetctl that is not the build the caller kept (EX_TEMPFAIL: send again). */
export const VERSION_CHANGED_CODE = 75;
export const VERSION_CHANGED = "the installed fleetctl changed";
/** How long the answer of a fleetctl that cannot check the kept version is used before it is asked again. */
export const UNCHECKED_KEEP_MS = 10 * 60_000;

export interface KeptVersion {
  version: string;
  program: string;
  at: number;
  /** false: that fleetctl does not know EXPECT_FLAG, so the answer is kept only UNCHECKED_KEEP_MS. */
  checks?: false;
}

export interface KeptVersions {
  get(machine: string): KeptVersion | undefined;
  set(machine: string, v: Omit<KeptVersion, "at">): void;
  drop(machine: string): void;
  /** The kept answer still to be used now, if any. */
  usable(machine: string): KeptVersion | undefined;
}

function store(
  load: () => Record<string, KeptVersion>,
  save: (all: Record<string, KeptVersion>) => void,
  now: () => number,
): KeptVersions {
  const get = (m: string) => load()[m];
  return {
    get,
    set(m, v) {
      const all = load();
      all[m] = { ...v, at: now() };
      save(all);
    },
    drop(m) {
      const all = load();
      if (!(m in all)) return;
      delete all[m];
      save(all);
    },
    usable(m) {
      const k = get(m);
      if (k === undefined || typeof k.version !== "string") return undefined;
      if (k.checks === false && !(now() - k.at < UNCHECKED_KEEP_MS))
        return undefined;
      return k;
    },
  };
}

/** Kept in memory (one process; tests). */
export function memoryKeptVersions(now: () => number = Date.now): KeptVersions {
  let all: Record<string, KeptVersion> = {};
  return store(
    () => ({ ...all }),
    (a) => {
      all = a;
    },
    now,
  );
}

export const keptVersionsFile = (home: string): string =>
  join(home, "kept", "versions.json");

/** Kept in the fleet home, shared by every fleetctl on this machine. A file that cannot be read is no answer. */
export function fileKeptVersions(
  home: string,
  now: () => number = Date.now,
): KeptVersions {
  const file = keptVersionsFile(home);
  return store(
    () => {
      try {
        const j = JSON.parse(readFileSync(file, "utf8"));
        return j && typeof j === "object" && !Array.isArray(j) ? j : {};
      } catch {
        return {};
      }
    },
    (all) => {
      try {
        mkdirSync(join(home, "kept"), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(all, null, 1)}\n`);
        renameSync(tmp, file);
      } catch {
        // Not kept: the next command asks again, as before.
      }
    },
    now,
  );
}

/**
 * The leading `--expect-version <v>` of a command line: the rest to run, or why it is refused. A line without it
 * is passed through.
 */
export function takeExpectFlag(
  args: string[],
  mine: string,
): { rest: string[] } | { refusal: string; code: number } {
  if (args[0] !== EXPECT_FLAG) return { rest: args };
  const want = args[1];
  if (want === undefined || want === "")
    return {
      refusal: `Usage: fleetctl ${EXPECT_FLAG} <version> <command> [args...]`,
      code: 1,
    };
  if (want !== mine)
    return {
      refusal: `fleetctl: ${VERSION_CHANGED}: this is ${mine}, the caller kept ${want}`,
      code: VERSION_CHANGED_CODE,
    };
  return { rest: args.slice(2) };
}

/** Whether a command's answer says the fleetctl there is not the build that was kept. */
export const versionChanged = (code: number | null, stderr: string): boolean =>
  code === VERSION_CHANGED_CODE && stderr.includes(VERSION_CHANGED);

/** Whether a command's answer is the usage of a fleetctl from before EXPECT_FLAG. */
export const flagUnknown = (code: number | null, stderr: string): boolean =>
  code !== 0 && stderr.trimStart().startsWith("Usage: fleetctl <command>");
