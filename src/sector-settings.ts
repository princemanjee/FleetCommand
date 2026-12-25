// Writes this machine's fleet settings for `fleetctl sector set-name` and `fleetctl sector pair`
// (ADR 0003). Only the keys given change: every other key in settings.json, including ones this
// version does not read, is kept as it was. The file is replaced by an atomic rename, so a reader
// sees the old settings or the new ones, never half of one. Standard library only.
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

/** Merge `patch` into the settings.json in `homeDir` and replace the file atomically. */
export function updateSettingsFile(
  homeDir: string,
  patch: Record<string, unknown>,
): void {
  const file = join(homeDir, "settings.json");
  // A file that is not a JSON object is left alone: rewriting it could lose what the owner wrote.
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${file} does not hold a JSON object; fix it by hand`);
  const text = `${JSON.stringify({ ...raw, ...patch }, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
