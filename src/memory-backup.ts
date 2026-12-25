// Memory Alpha backup (plan task 116): copy the archive and its side files from the Sector that
// holds it to a second Sector, with the hub paused, sending only what changed and resuming a
// copy that was cut short. The copy is made by the destination Sector's own fleetctl (the same
// one `--fleet` commands run) through herdr-core's machine exec, one chunk of at most 4 MiB on
// its standard input per call, because herdr-core's file write swaps in whole files of 8 MB at
// most and an archive is larger. FleetCommand only READS the archive; the destination folder is
// the only thing written.
//
// On the destination, under `<dest>` (default `<fleet home>/memory-alpha-backup`):
//   data/<rel>         the copied files, with the source's modification time
//   .partial/          a file being received: `<key>.part` and `<key>.json` (its identity)
//   manifest.json      size, mtime and sha256 of each copied file, as the source had them
//   backup.json        the mark of the last complete copy (its time is what "newer than a day" reads)
// A file is skipped when the manifest holds the same size and mtime. A part is resumed when its
// recorded sha256 is the source file's current one, from the bytes already received. A finished
// file is checked against its sha256 before it replaces the old copy. Nothing on the
// destination is deleted: a file the archive no longer has stays in the copy.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { getFleetHome } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import {
  isDesignatedHere,
  localSector,
  MemoryError,
  type MemoryOptions,
  readRecord,
} from "./memory-alpha.ts";
import { takeLock } from "./memory-remote.ts";
import { joinPath, type Platform } from "./paths.ts";
import { execOnSector } from "./sector.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const BACKUP_FOLDER = "memory-alpha-backup";
export const CHUNK_BYTES = 4 * 1024 * 1024;
export const FRESH_SECONDS = 24 * 60 * 60;
export const DEFAULT_EVERY_HOURS = 12;

function native(): { platform: Platform } {
  return { platform: process.platform as Platform };
}

// ---------------------------------------------------------------------------
// What is copied

export interface SourceFile {
  /** Path inside the copy, always with `/`: `palace/...` or `side/<name>`. */
  rel: string;
  abs: string;
  size: number;
  /** Modification time in whole milliseconds. */
  mtime: number;
}

function walk(root: string, rel: string, out: SourceFile[]): void {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const abs = joinPath(native(), root, e.name);
    if (e.isDirectory()) walk(abs, `${rel}/${e.name}`, out);
    else if (e.isFile()) {
      const st = statSync(abs);
      out.push({
        rel: `${rel}/${e.name}`,
        abs,
        size: st.size,
        mtime: Math.floor(st.mtimeMs),
      });
    }
  }
}

/** The archive's files and the adopted side files that live outside it. Read only. */
export function listSources(o: MemoryOptions = {}): SourceFile[] {
  const rec = readRecord(o);
  if (rec.archive_path === undefined)
    throw new MemoryError(
      "no archive adopted: run fleetctl memory adopt on the Sector that holds it",
    );
  if (!existsSync(rec.archive_path))
    throw new MemoryError(`the archive is missing: ${rec.archive_path}`);
  const out: SourceFile[] = [];
  walk(rec.archive_path, "palace", out);
  const seen = new Set(out.map((f) => f.abs));
  for (const abs of rec.side_files ?? []) {
    if (seen.has(abs) || !existsSync(abs)) continue;
    const st = statSync(abs);
    const name = abs.split(/[\\/]/).pop() as string;
    out.push({
      rel: `side/${name}`,
      abs,
      size: st.size,
      mtime: Math.floor(st.mtimeMs),
    });
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

export function hashFile(file: string): string {
  const h = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest("hex");
}

export function readChunk(
  file: string,
  offset: number,
  length: number,
): Buffer {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, offset + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// The destination side (run by the destination Sector's own fleetctl)

export interface ChunkHeader {
  rel: string;
  offset: number;
  total: number;
  sha256: string;
  mtime: number;
}

export interface ManifestEntry {
  size: number;
  mtime: number;
  sha256: string;
}

export interface RemoteManifest {
  files: Record<string, ManifestEntry>;
  /** Files part-received: the bytes held and the sha256 of the file they belong to. */
  parts: Record<string, { size: number; sha256: string }>;
}

export interface BackupMark {
  v: 1;
  at: string;
  files: number;
  bytes: number;
  from?: string | null;
}

/** Where the copy lives on this machine when it is the destination. */
export function backupDest(o: MemoryOptions & { dest?: string } = {}): string {
  return o.dest ?? joinPath(native(), getFleetHome(o), BACKUP_FOLDER);
}

function checkRel(rel: string): string[] {
  const parts = rel.split("/");
  if (
    parts.length < 2 ||
    parts.some(
      (p) =>
        p === "" ||
        p === "." ||
        p === ".." ||
        /[\\:]/.test(p) ||
        p.includes("\0"),
    )
  )
    throw new MemoryError(`not a path inside the copy: ${rel}`);
  if (parts[0] !== "palace" && parts[0] !== "side")
    throw new MemoryError(`not a path inside the copy: ${rel}`);
  return parts;
}

function dataFile(dest: string, rel: string): string {
  return joinPath(native(), dest, "data", ...checkRel(rel));
}

function partBase(dest: string, rel: string): string {
  checkRel(rel);
  const key = createHash("sha256").update(rel).digest("hex").slice(0, 32);
  return joinPath(native(), dest, ".partial", key);
}

function writeJson(file: string, v: unknown): void {
  mkdirSync(joinPath(native(), file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(v)}\n`);
  renameSync(tmp, file);
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function manifestFile(dest: string): string {
  return joinPath(native(), dest, "manifest.json");
}

export function receiveManifest(dest: string): RemoteManifest {
  const files =
    readJson<{ files: Record<string, ManifestEntry> }>(manifestFile(dest))
      ?.files ?? {};
  const parts: RemoteManifest["parts"] = {};
  const dir = joinPath(native(), dest, ".partial");
  if (existsSync(dir))
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const meta = readJson<{ rel: string; sha256: string }>(
        joinPath(native(), dir, name),
      );
      const part = joinPath(native(), dir, `${name.slice(0, -5)}.part`);
      if (meta !== undefined && existsSync(part))
        parts[meta.rel] = { size: statSync(part).size, sha256: meta.sha256 };
    }
  return { files, parts };
}

/** Take one chunk. The last chunk of a file checks it and puts it in place. Returns true then. */
export function receiveChunk(
  dest: string,
  h: ChunkHeader,
  data: Buffer,
): boolean {
  const base = partBase(dest, h.rel);
  const part = `${base}.part`;
  const meta = `${base}.json`;
  if (!/^[0-9a-f]{64}$/.test(h.sha256))
    throw new MemoryError("a chunk needs the file's sha256");
  if (h.offset === 0) {
    mkdirSync(joinPath(native(), part, ".."), { recursive: true });
    refuseRealWrite(part, "the real fleet home");
    writeFileSync(part, data);
    writeJson(meta, { rel: h.rel, sha256: h.sha256, total: h.total });
  } else {
    const m = readJson<{ sha256: string }>(meta);
    const have = existsSync(part) ? statSync(part).size : -1;
    if (m?.sha256 !== h.sha256 || have !== h.offset)
      throw new MemoryError(
        `offset mismatch: have ${have}, chunk starts at ${h.offset}`,
      );
    refuseRealWrite(part, "the real fleet home");
    appendFileSync(part, data);
  }
  if (h.offset + data.length < h.total) return false;
  const size = statSync(part).size;
  if (size !== h.total || hashFile(part) !== h.sha256) {
    unlinkSync(part);
    unlinkSync(meta);
    throw new MemoryError(
      `checksum mismatch for ${h.rel}: the file is sent again`,
    );
  }
  const final = dataFile(dest, h.rel);
  mkdirSync(joinPath(native(), final, ".."), { recursive: true });
  renameSync(part, final);
  const t = h.mtime / 1000;
  utimesSync(final, t, t);
  unlinkSync(meta);
  const cur = readJson<{ files: Record<string, ManifestEntry> }>(
    manifestFile(dest),
  ) ?? { files: {} };
  cur.files[h.rel] = { size: h.total, mtime: h.mtime, sha256: h.sha256 };
  writeJson(manifestFile(dest), { v: 1, files: cur.files });
  return true;
}

export function receiveFinish(dest: string, mark: BackupMark): BackupMark {
  writeJson(joinPath(native(), dest, "backup.json"), mark);
  return mark;
}

export function receiveStatus(dest: string): BackupMark | null {
  return readJson<BackupMark>(joinPath(native(), dest, "backup.json")) ?? null;
}

// ---------------------------------------------------------------------------
// Where the copy goes

export interface BackupTarget {
  /** The destination Sector's name (or `this machine` for a folder). */
  label: string;
  dest?: string;
  manifest(): Promise<RemoteManifest>;
  chunk(h: ChunkHeader, data: Buffer): Promise<void>;
  finish(mark: BackupMark): Promise<BackupMark>;
  status(): Promise<BackupMark | null>;
}

/** A folder on this machine, for tests and for a second disk. */
export function folderTarget(
  dest: string,
  label = "this machine",
): BackupTarget {
  return {
    label,
    dest,
    manifest: async () => receiveManifest(dest),
    chunk: async (h, data) => {
      receiveChunk(dest, h, data);
    },
    finish: async (m) => receiveFinish(dest, m),
    status: async () => receiveStatus(dest),
  };
}

/** The destination Sector, through herdr-core: its own fleetctl does the writing. */
export function sectorTarget(
  client: Pick<HcClient, "call">,
  sector: string,
  o: { program?: string; dest?: string; timeoutSeconds?: number } = {},
): BackupTarget {
  const program = o.program ?? "fleetctl";
  const run = async (args: string[], input?: Buffer): Promise<unknown> => {
    const r = await execOnSector(
      client as HcClient,
      [
        program,
        "memory",
        "backup",
        "recv",
        ...args,
        ...(o.dest === undefined ? [] : ["--dest", o.dest]),
      ],
      { on: sector, timeout: o.timeoutSeconds ?? 120, input },
    );
    const out = Buffer.from(r.stdout).toString("utf8").trim();
    if (r.timedOut) throw new MemoryError(`${sector} did not answer in time`);
    if (r.code !== 0)
      throw new MemoryError(
        `${sector}: ${Buffer.from(r.stderr).toString("utf8").trim() || `fleetctl exited ${r.code}`}`,
      );
    const last = out.split(/\r?\n/).pop() ?? "";
    try {
      return JSON.parse(last);
    } catch {
      throw new MemoryError(`${sector} answered something other than JSON`);
    }
  };
  return {
    label: sector,
    dest: o.dest,
    manifest: async () => (await run(["manifest"])) as RemoteManifest,
    chunk: async (h, data) => {
      await run(
        [
          "chunk",
          "--rel",
          h.rel,
          "--offset",
          String(h.offset),
          "--total",
          String(h.total),
          "--sha256",
          h.sha256,
          "--mtime",
          String(h.mtime),
        ],
        data,
      );
    },
    finish: async (m) =>
      (await run([
        "finish",
        "--files",
        String(m.files),
        "--bytes",
        String(m.bytes),
        "--at",
        m.at,
        ...(m.from ? ["--from", m.from] : []),
      ])) as BackupMark,
    status: async () => (await run(["status"])) as BackupMark | null,
  };
}

// ---------------------------------------------------------------------------
// The copy

/** Pauses the hub for the copy and starts it again after. */
export interface HubControl {
  /** Returns true when a running hub was paused (false: none was running). */
  pause(): Promise<boolean>;
  resume(): Promise<void>;
}

export interface BackupCopy {
  sector: string;
  dest?: string;
  at: string;
  age_seconds: number;
  fresh: boolean;
  files: number;
  bytes: number;
}

export interface BackupResult {
  copy: BackupCopy;
  sent_files: number;
  sent_bytes: number;
  skipped_files: number;
  /** Files whose copy was cut short earlier and went on from the bytes already there. */
  resumed_files: number;
  hub_paused: boolean;
}

export function copyOf(
  sector: string,
  mark: BackupMark,
  dest?: string,
  now = Date.now(),
): BackupCopy {
  const age = Math.max(0, Math.round((now - Date.parse(mark.at)) / 1000));
  return {
    sector,
    ...(dest === undefined ? {} : { dest }),
    at: mark.at,
    age_seconds: age,
    fresh: age < FRESH_SECONDS,
    files: mark.files,
    bytes: mark.bytes,
  };
}

export interface BackupOptions extends MemoryOptions {
  hub?: HubControl;
  chunkBytes?: number;
  now?: () => number;
}

async function sendFile(
  target: BackupTarget,
  f: SourceFile,
  remote: RemoteManifest,
  chunkBytes: number,
): Promise<{ bytes: number; resumed: boolean }> {
  const sha256 = hashFile(f.abs);
  const part = remote.parts[f.rel];
  let offset =
    part !== undefined && part.sha256 === sha256 && part.size < f.size
      ? part.size
      : 0;
  const resumed = offset > 0;
  let bytes = 0;
  let restarted = false;
  for (;;) {
    const data = readChunk(
      f.abs,
      offset,
      Math.min(chunkBytes, f.size - offset),
    );
    try {
      await target.chunk(
        { rel: f.rel, offset, total: f.size, sha256, mtime: f.mtime },
        data,
      );
    } catch (e) {
      if (
        !restarted &&
        offset > 0 &&
        e instanceof MemoryError &&
        /offset mismatch/.test(e.message)
      ) {
        restarted = true;
        offset = 0;
        bytes = 0;
        continue;
      }
      throw e;
    }
    bytes += data.length;
    offset += data.length;
    if (offset >= f.size) return { bytes, resumed };
  }
}

/**
 * Copy the archive to `target`: hub paused, only changed files sent, a cut-short file resumed.
 * The hub is started again whatever happens; a copy that stops part-way is resumed by the next run.
 */
export async function runBackup(
  target: BackupTarget,
  o: BackupOptions = {},
): Promise<BackupResult> {
  if (!isDesignatedHere(o))
    throw new MemoryError(
      "the archive is on another Sector: run fleetctl --fleet <that sector> memory backup",
    );
  const release = takeLock(
    joinPath(native(), getFleetHome(o), "memory-backup.lock"),
    6 * 60 * 60_000,
  );
  if (release === undefined) throw new MemoryError("another backup is running");
  const chunkBytes = o.chunkBytes ?? CHUNK_BYTES;
  let paused = false;
  try {
    paused = (await o.hub?.pause()) ?? false;
    const sources = listSources(o);
    const remote = await target.manifest();
    let sentFiles = 0;
    let sentBytes = 0;
    let skipped = 0;
    let resumedFiles = 0;
    for (const f of sources) {
      const have = remote.files[f.rel];
      if (
        have !== undefined &&
        have.size === f.size &&
        have.mtime === f.mtime
      ) {
        skipped++;
        continue;
      }
      const r = await sendFile(target, f, remote, chunkBytes);
      sentFiles++;
      sentBytes += r.bytes;
      if (r.resumed) resumedFiles++;
    }
    const at = new Date((o.now ?? Date.now)()).toISOString();
    const mark = await target.finish({
      v: 1,
      at,
      files: sources.length,
      bytes: sources.reduce((n, f) => n + f.size, 0),
      from: localSector(o),
    });
    return {
      copy: copyOf(target.label, mark, target.dest, (o.now ?? Date.now)()),
      sent_files: sentFiles,
      sent_bytes: sentBytes,
      skipped_files: skipped,
      resumed_files: resumedFiles,
      hub_paused: paused,
    };
  } finally {
    try {
      if (paused) await o.hub?.resume();
    } finally {
      release();
    }
  }
}

// ---------------------------------------------------------------------------
// Settings: where the copy goes, how often, and what the last one was

export interface BackupRecord {
  sector?: string;
  dest?: string;
  every_hours?: number;
  last?: BackupCopy;
  last_error?: { at: string; message: string };
}

export function readBackupRecord(o: MemoryOptions = {}): BackupRecord {
  return ((readRecord(o) as { backup?: BackupRecord }).backup ??
    {}) as BackupRecord;
}

/** True when a schedule is set and the last copy is older than it (or there is none). */
export function backupDue(o: MemoryOptions = {}, now = Date.now()): boolean {
  const b = readBackupRecord(o);
  if (b.every_hours === undefined || b.every_hours <= 0) return false;
  if (b.last === undefined) return true;
  return now - Date.parse(b.last.at) >= b.every_hours * 3_600_000;
}
