import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

/** Errors Windows gives for a rename over a file another process has open at that moment. */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
export const RENAME_TRIES_MS = 2000;

/**
 * Rename `from` over `to`. On Windows a reader holding `to` open makes the rename fail (EPERM, EBUSY or EACCES) for as
 * long as it reads; this tries again every few milliseconds for up to two seconds, then gives up with the error.
 */
export function renameOver(
  from: string,
  to: string,
  rename: (a: string, b: string) => void = renameSync,
  limitMs = RENAME_TRIES_MS,
): void {
  const until = Date.now() + limitMs;
  let wait = 1;
  for (;;) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (!BUSY.has(code) || Date.now() >= until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
      wait = Math.min(wait * 2, 50);
    }
  }
}

/** What a test is told it tried to write (src/test-guard.ts). */
export const REAL_PLAN = "a real project's plan";

/** Write `file`, a plan or what is kept beside it, whole, in one rename: a reader sees the old text or the new one. */
export function writeAtomic(file: string, text: string): void {
  refuseRealWrite(file, REAL_PLAN);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, text);
    renameOver(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
}
