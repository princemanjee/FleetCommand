// File reservations (plan task 107), ported from HyperView's `hp reserve` (the HyperView engine script is no longer in the tree):
// advisory leases on paths or globs relative to the repository root, kept in
// `.fleet/ledger/reservations.json`. A reservation is exclusive by default, ends when its lease
// runs out, and is released when the Target it was made for is done. Two reservations by
// different owners conflict when their patterns may overlap and either is exclusive; the
// overlap test is conservative (it may report a few false overlaps, which is the safe side).
// Patterns are compared lower-cased with forward slashes, as HyperView does, so the same
// reservation means the same files on Windows and macOS. Every change holds the ledger's lock
// and replaces the file by an atomic rename. Standard library only.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { SILO_DIR } from "./commission.ts";
import { type LedgerOptions, withLedgerLock } from "./ledger.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";

export const RESERVATIONS_FILE = "reservations.json";
/** The lease a reservation gets when none is asked for: one hour. */
export const DEFAULT_LEASE_SECONDS = 3600;
export const MAX_LEASE_SECONDS = 86_400;

export class ReservationError extends Error {
  /** `usage`, `conflict` or `store`. */
  readonly kind: string;
  /** For `conflict`: the live reservations that stand in the way. */
  readonly conflicts: Reservation[];
  constructor(kind: string, message: string, conflicts: Reservation[] = []) {
    super(message);
    this.kind = kind;
    this.conflicts = conflicts;
  }
}

export interface Reservation {
  id: number;
  /** The path or glob, normalized (see {@link normalizeGlob}). */
  pattern: string;
  /** Who holds it. */
  owner: string;
  exclusive: boolean;
  /** The Target (or other work item) it was made for. */
  task: string;
  reason: string;
  created: string;
  /** When the lease runs out (ISO 8601). */
  expires: string;
}

export interface ReservationOptions
  extends Pick<LedgerOptions, "lockTimeoutMs" | "staleMs"> {
  platform?: Platform;
  home?: string;
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Globs

/**
 * A pattern as it is stored and compared: forward slashes, no leading `./` or `/`, lower case.
 * Throws for an empty pattern, a drive or absolute path, or one that climbs out with `..`.
 */
export function normalizeGlob(input: string): string {
  let g = input.replaceAll("\\", "/").trim();
  while (g.startsWith("./")) g = g.slice(2);
  if (/^[a-zA-Z]:/.test(g) || g.startsWith("//"))
    throw new ReservationError(
      "usage",
      `"${input}": give paths relative to the repository root`,
    );
  g = g.replace(/^\/+/, "").toLowerCase();
  if (g === "")
    throw new ReservationError(
      "usage",
      "an empty path or glob cannot be reserved",
    );
  if (g.split("/").includes(".."))
    throw new ReservationError(
      "usage",
      `"${input}": a reserved path cannot leave the repository with ..`,
    );
  return g;
}

function globRegex(g: string): RegExp {
  let out = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string;
    if (c === "*" && g[i + 1] === "*") {
      out += ".*";
      i++;
      if (g[i + 1] === "/") {
        i++;
        out += "/?";
      }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out.replace(/\/+$/, "")}(/.*)?$`);
}

/** Whether a file (or folder) is covered by a pattern. */
export function globMatch(pattern: string, path: string): boolean {
  return globRegex(normalizeGlob(pattern)).test(normalizeGlob(path));
}

/** The part of a glob before its first wildcard. */
function staticPart(g: string): string {
  const i = g.search(/[*?[]/);
  return i < 0 ? g : g.slice(0, i);
}

/** Whether two patterns may cover the same file. Conservative: false overlaps are possible. */
export function globOverlap(a: string, b: string): boolean {
  const na = normalizeGlob(a);
  const nb = normalizeGlob(b);
  const sa = staticPart(na);
  const sb = staticPart(nb);
  if (sb !== "" && globRegex(na).test(sb)) return true;
  if (sa !== "" && globRegex(nb).test(sa)) return true;
  if (sa !== "" && sb !== "" && (sa.startsWith(sb) || sb.startsWith(sa)))
    return true;
  // A pattern that starts with a wildcard can reach anywhere.
  return sa === "" || sb === "";
}

// ---------------------------------------------------------------------------
// The store

function plat(o: ReservationOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** `<repo>/.fleet/ledger/reservations.json` for a repository root. */
export function reservationsPath(
  root: string,
  o: ReservationOptions = {},
): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(
    p,
    normalizePath(root, p),
    SILO_DIR,
    "ledger",
    RESERVATIONS_FILE,
  );
}

function readAll(file: string): Reservation[] {
  if (!existsSync(file)) return [];
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ReservationError(
      "store",
      `${file} is not valid JSON: ${(e as Error).message}`,
    );
  }
  if (!Array.isArray(v))
    throw new ReservationError("store", `${file} is not a list`);
  return v as Reservation[];
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
}

function isLive(r: Reservation, now: Date): boolean {
  const t = Date.parse(r.expires);
  return Number.isFinite(t) && t > now.getTime();
}

function nowOf(o: ReservationOptions): Date {
  return (o.now ?? (() => new Date()))();
}

/** The reservations whose lease has not run out. */
export function readReservations(
  root: string,
  o: ReservationOptions = {},
): Reservation[] {
  const now = nowOf(o);
  return readAll(reservationsPath(root, o)).filter((r) => isLive(r, now));
}

export interface ReserveInput {
  /** Who holds the reservation (the Fighter, by its Target). */
  owner: string;
  /** Paths or globs relative to the repository root. */
  patterns: string[];
  /** Default true. */
  exclusive?: boolean;
  /** Default {@link DEFAULT_LEASE_SECONDS}. */
  leaseSeconds?: number;
  /** The Target the reservation is for. */
  task?: string;
  reason?: string;
  /** Reservations to look past, such as those of a Target that is already done. */
  ignore?: (r: Reservation) => boolean;
}

/**
 * Reserve the patterns for `owner`. Refuses, changing nothing, when another owner's live
 * reservation overlaps one of them and either is exclusive. Renewing an owner's own reservation of
 * the same pattern keeps its id and extends the lease. Returns the reservations now held.
 */
export async function reserve(
  root: string,
  input: ReserveInput,
  o: ReservationOptions = {},
): Promise<Reservation[]> {
  const patterns = [...new Set(input.patterns.map(normalizeGlob))];
  if (patterns.length === 0)
    throw new ReservationError("usage", "name at least one path or glob");
  const lease = input.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  if (!Number.isInteger(lease) || lease < 1 || lease > MAX_LEASE_SECONDS)
    throw new ReservationError(
      "usage",
      `the lease is a whole number of seconds from 1 to ${MAX_LEASE_SECONDS}`,
    );
  const exclusive = input.exclusive ?? true;
  const file = reservationsPath(root, o);
  mkdirSync(joinPath({ platform: plat(o) }, file, ".."), { recursive: true });
  return withLedgerLock(file, o, () => {
    const now = nowOf(o);
    const all = readAll(file);
    const live = all.filter((r) => isLive(r, now));
    const conflicts = live.filter(
      (r) =>
        r.owner !== input.owner &&
        (exclusive || r.exclusive) &&
        input.ignore?.(r) !== true &&
        patterns.some((g) => globOverlap(g, r.pattern)),
    );
    if (conflicts.length > 0)
      throw new ReservationError(
        "conflict",
        `reserved by another: ${conflicts
          .map(
            (r) =>
              `${r.pattern} (${r.owner}${r.exclusive ? ", exclusive" : ""})`,
          )
          .join(", ")}`,
        conflicts,
      );
    let next = 1 + Math.max(0, ...all.map((r) => r.id));
    const expires = new Date(now.getTime() + lease * 1000).toISOString();
    const held: Reservation[] = [];
    const list = [...live];
    for (const g of patterns) {
      const own = list.find((r) => r.owner === input.owner && r.pattern === g);
      if (own !== undefined) {
        own.expires = expires;
        own.exclusive = exclusive;
        if (input.task !== undefined) own.task = input.task;
        held.push(own);
        continue;
      }
      const r: Reservation = {
        id: next++,
        pattern: g,
        owner: input.owner,
        exclusive,
        task: input.task ?? "",
        reason: input.reason ?? "",
        created: now.toISOString(),
        expires,
      };
      list.push(r);
      held.push(r);
    }
    writeAtomic(file, `${JSON.stringify(list, null, 1)}\n`);
    return held;
  });
}

/** Release an owner's reservations (all of them, or those made for one `task`); returns how many. */
export async function release(
  root: string,
  match: { owner?: string; task?: string },
  o: ReservationOptions = {},
): Promise<number> {
  const file = reservationsPath(root, o);
  if (!existsSync(file)) return 0;
  return withLedgerLock(file, o, () => {
    const now = nowOf(o);
    const all = readAll(file);
    const live = all.filter((r) => isLive(r, now));
    const keep = live.filter(
      (r) =>
        !(
          (match.owner === undefined || r.owner === match.owner) &&
          (match.task === undefined || r.task === match.task)
        ),
    );
    const released = live.length - keep.length;
    if (released > 0 || keep.length !== all.length)
      writeAtomic(file, `${JSON.stringify(keep, null, 1)}\n`);
    return released;
  });
}
