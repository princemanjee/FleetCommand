// One docs publish at a time in a build folder (task P30.SS1.SH1.T29). On 24 Dec the owner's "Publish the
// docs update" and a second `fleetctl hold publish-docs` for the same decision built side by side in the
// Mac's .fleet/pages, each emptying the folders the other was filling, and both failed with missing files.
//
// The lock is an exclusive SQLite transaction on a small file in that folder. The system itself lets it go
// when the process holding it ends, however it ends, so a killed publish never leaves a dead lock behind
// and there is no stale lock to judge or take over.
//
// A publish that finds one running says so and waits. When the one it waited for was the same publish (the
// same key), it ends with that one's result and builds nothing; otherwise, or when that one was killed, it
// takes its turn.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Take the lock file at `path` if it is free: the function that lets it go, or undefined while another holds it. */
export function tryLock(path: string): (() => void) | undefined {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    db.close();
    if ((e as { code?: string }).code?.startsWith("SQLITE_BUSY"))
      return undefined;
    throw e;
  }
  return () => db.close();
}

/** How a publish ended: its exit code and the last line it says. */
export interface PublishResult {
  code: number;
  line: string;
}

interface Running {
  id: string;
  pid: number;
  what: string;
  started: string;
}

interface Finished extends PublishResult {
  id: string;
  key?: string;
}

export interface PublishLockOptions {
  /** What makes two publishes the same one; left out, this publish follows none and none follows it. */
  key?: string;
  /** What is published, for the one that waits to name. */
  what: string;
  log: (line: string) => void;
  pollMs?: number;
  /** How often a waiting publish says it still waits. */
  sayMs?: number;
}

/** Results kept, so one that waited through several publishes still finds the one it followed. */
const KEPT = 20;

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** Written whole or not at all: the ones waiting read these files while the lock is held. */
function writeJson(path: string, value: unknown): void {
  const part = `${path}.${process.pid}`;
  writeFileSync(part, `${JSON.stringify(value)}\n`);
  renameSync(part, path);
}

/**
 * Run `publish` as the only one in the folder `work`. While another runs there, say so and wait; when that
 * one was the same publish, return its result and run nothing.
 */
export function withPublishLock(
  work: string,
  o: PublishLockOptions,
  publish: () => PublishResult,
): PublishResult {
  const lockFile = join(work, "publish.lock");
  const runningFile = join(work, "publish-running.json");
  const resultsFile = join(work, "publish-results.json");
  const results = () => readJson<Finished[]>(resultsFile) ?? [];
  const seen = new Set<string>();
  let said = "";
  let saidAt = 0;
  let release = tryLock(lockFile);
  while (release === undefined) {
    const r = readJson<Running>(runningFile);
    if (r !== undefined) {
      seen.add(r.id);
      if (r.id !== said || Date.now() - saidAt >= (o.sayMs ?? 60_000)) {
        o.log(
          `a publish of ${r.what} is already running here (process ${r.pid}, since ${r.started}); waiting for it`,
        );
        said = r.id;
        saidAt = Date.now();
      }
    }
    Bun.sleepSync(o.pollMs ?? 500);
    release = tryLock(lockFile);
  }
  try {
    const same = results().find(
      (f) => o.key !== undefined && f.key === o.key && seen.has(f.id),
    );
    if (same !== undefined) {
      o.log(
        `the publish of ${o.what} that was running has ended (exit ${same.code}); this one ends with its result`,
      );
      return { code: same.code, line: same.line };
    }
    const id = randomUUID();
    writeJson(runningFile, {
      id,
      pid: process.pid,
      what: o.what,
      started: new Date().toISOString(),
    } satisfies Running);
    const finish = (r: PublishResult) => {
      const done: Finished = {
        id,
        ...(o.key === undefined ? {} : { key: o.key }),
        ...r,
      };
      writeJson(resultsFile, [done, ...results()].slice(0, KEPT));
      rmSync(runningFile, { force: true });
    };
    try {
      const r = publish();
      finish(r);
      return r;
    } catch (e) {
      finish({ code: 1, line: (e as Error).message });
      throw e;
    }
  } finally {
    release();
  }
}
