// A shared plan that exists but cannot be read is never overwritten (task P30.SS1.SH1.T73).
//
// A fleetctl that met a plan it could not read (a key or value from a newer fleetctl, a damaged file) used to take
// that copy as "no plan there" and send its own over it: a new Task was lost, a blocked Task went back to todo, and
// `plan conflicts` said none. Now every place two copies meet keeps both and stops the sync for that plan
// (src/plan-share.ts, src/private-share.ts, src/plan-home.ts), and writes what it found here:
// `.fleet/ledger/plan.unreadable.json`, one record per copy. `fleetctl doctor` names each record, and the First
// Mate is told once per record (`tellFirstMateOfUnreadable`). A record goes when its copy is read again.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface UnreadablePlan {
  /**
   * Which copy: `here` (this checkout's `.fleet-plan/v2/plan.json`), `home` (the plan home's) or `sector:<name>`; or a
   * sync that did not get through: `home-busy`, `busy:<name>`; or the file older FleetCommands know (src/plan-old.ts):
   * `old-file` (what one wrote could not be taken in), `old-copy` (the copy for them could not be written).
   */
  where: string;
  /** The copy in words: its file here, or the machine that holds it. */
  file: string;
  /** Why it could not be read. */
  why: string;
  /** When it was first found so (ISO 8601). */
  at: string;
  /** The First Mate has been told. */
  told?: true;
}

export function unreadablePath(root: string): string {
  return join(root, ".fleet", "ledger", "plan.unreadable.json");
}

/** The copies of this project's plan that could not be read and still stand so. */
export function readUnreadable(root: string): UnreadablePlan[] {
  try {
    const v = JSON.parse(readFileSync(unreadablePath(root), "utf8"));
    if (!Array.isArray(v)) return [];
    return v.filter(
      (r): r is UnreadablePlan =>
        r !== null &&
        typeof r === "object" &&
        typeof r.where === "string" &&
        typeof r.file === "string" &&
        typeof r.why === "string" &&
        // Dealt with once somebody deleted the file kept.
        (r.where !== "old-file" || existsSync(r.file)),
    );
  } catch {
    return [];
  }
}

function store(root: string, list: UnreadablePlan[]): void {
  const file = unreadablePath(root);
  try {
    if (list.length === 0) {
      if (existsSync(file)) unlinkSync(file);
      return;
    }
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${JSON.stringify(list, null, 1)}\n`);
  } catch {
    // a read-only silo: the command's own line still says it
  }
}

/** Record that the copy `where` cannot be read. The same finding again changes nothing (it stays told). */
export function noteUnreadable(
  root: string,
  r: { where: string; file: string; why: string; now?: string },
): void {
  if (!existsSync(join(root, ".fleet"))) return;
  const list = readUnreadable(root);
  const had = list.find((x) => x.where === r.where);
  if (had !== undefined && had.why === r.why && had.file === r.file) return;
  store(root, [
    ...list.filter((x) => x.where !== r.where),
    {
      where: r.where,
      file: r.file,
      why: r.why,
      at: r.now ?? new Date().toISOString(),
    },
  ]);
}

/** The copy `where` was read: its record goes. */
export function clearUnreadable(root: string, where: string): void {
  if (!existsSync(unreadablePath(root))) return;
  const list = readUnreadable(root);
  if (list.some((x) => x.where === where))
    store(
      root,
      list.filter((x) => x.where !== where),
    );
}

/**
 * A record of a sync that did not get through (task P30.SS1.SH1.T76): `home-busy` for the plan home, `busy:<machine>`
 * for another machine. Both copies read fine; one changed at every try, or that machine's FleetCommand is too old.
 * `home-away`: the plan home could not be reached or written. `share-late`: a save is in this machine's plan and not
 * in its shared copy yet.
 */
function isBusy(where: string): boolean {
  return (
    where === "home-busy" ||
    where === "home-away" ||
    where === "share-late" ||
    where.startsWith("busy:")
  );
}

/** The reason git gives a file it stopped a merge on (src/decision-files.ts). */
export const UNMERGED_WHY =
  "git stopped a merge on it: both sides changed it and it is not merged yet";

/**
 * What kind of copy `why` describes: `damaged` (not JSON at all), `unmerged` (git stopped a merge on it) or `newer`
 * (JSON that this fleetctl's plan check refuses: a value or shape a newer FleetCommand wrote).
 */
export function unreadableKind(why: string): "damaged" | "unmerged" | "newer" {
  if (why === UNMERGED_WHY) return "unmerged";
  return /^not (valid JSON|a JSON object)/.test(why) ? "damaged" : "newer";
}

/**
 * What to do about such a copy. Never "remove it": removing a newer machine's plan is the very loss this guards
 * against.
 */
export function unreadableAdvice(why: string): string {
  const kind = unreadableKind(why);
  if (kind === "newer")
    return "a newer FleetCommand than this machine's wrote it: upgrade FleetCommand on this machine (fleetctl upgrade) and remove nothing; the plan syncs again after the upgrade";
  if (kind === "unmerged")
    return "finish the merge (fleetctl plan sync merges the plan's two sides) and remove nothing";
  return "repair that copy from the other one and remove nothing; the plan syncs again once it reads";
}

/** One record as a line for doctor and the First Mate. */
export function unreadableLine(r: UnreadablePlan): string {
  if (isBusy(r.where))
    return `plan not synced: ${r.file} was not written: ${r.why}; both copies are kept as they are, and the next sync tries again`;
  if (r.where === "old-copy") return `plan synced, but ${r.why} (${r.file})`;
  if (r.where === "old-file")
    return `plan: what a machine on an older FleetCommand wrote was not taken in: ${r.why}; it is kept as ${r.file}: put its changes in the plan by hand, then delete that file`;
  const kind = unreadableKind(r.why);
  const what =
    kind === "unmerged"
      ? `git stopped a merge on ${r.file}, so it was not added or committed`
      : kind === "newer"
        ? `${r.file} cannot be read by this machine's FleetCommand (${r.why})`
        : `${r.file} exists but cannot be read (${r.why})`;
  return `${r.where === "git" ? "plan and decisions not committed" : "plan not synced"}: ${what}; it was not overwritten and this machine's plan is kept as it is; ${unreadableAdvice(r.why)}`;
}

/**
 * Tell the First Mate of each record not told yet, once. Never throws; returns the lines sent. `send` is the chat
 * (tests pass a stand-in); the chat module is loaded here, not at import, to keep it out of the plan store's cycle.
 */
export async function tellFirstMateOfUnreadable(
  root: string,
  send?: (line: string) => Promise<void>,
): Promise<string[]> {
  const out: string[] = [];
  try {
    const list = readUnreadable(root);
    if (list.every((r) => r.told === true)) return out;
    const post =
      send ??
      (async (line: string) => {
        const { say } = await import("./mailbox.ts");
        await say(root, "watcher", "first-mate", line);
      });
    for (const r of list) {
      if (r.told === true) continue;
      const line = unreadableLine(r);
      await post(line);
      out.push(line);
      // Marked one at a time, against the file as it is now: a record cleared meanwhile stays cleared.
      store(
        root,
        readUnreadable(root).map((x) =>
          x.where === r.where && x.why === r.why ? { ...x, told: true } : x,
        ),
      );
    }
  } catch {
    // the chat is away: doctor still names it, and the next command tries again
  }
  return out;
}
