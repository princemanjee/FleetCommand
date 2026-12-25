// What the last fleet-wide upgrade did on each member (task P10.SS1.SH1.T131): `upgrade-spread.json` in the fleet
// home. The machine that installed a new build writes it as it upgrades the others (src/fleet-upgrade.ts), and sends
// it to each member it upgraded, so every machine's pages can say why a member is degraded ("its upgrade to 0.10.3
// failed: bun install exited 1"), not only that it is behind. Standard library only.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

export const UPGRADE_RECORD_FILE = "upgrade-spread.json";

export type MemberUpgradeState =
  | "running"
  | "upgraded"
  | "already"
  | "failed"
  | "skipped";

export interface MemberUpgrade {
  state: MemberUpgradeState;
  /** The build it was asked to take (`fleetctl --version` of the machine that installed it). */
  build: string;
  /** Which machine asked. */
  by: string;
  /** What it runs now, when it answered. */
  version?: string;
  /** Why it failed or was skipped, in a line. */
  reason?: string;
  at: string;
}

export interface UpgradeRecord {
  members: Record<string, MemberUpgrade>;
}

export function upgradeRecordPath(fleetHome: string): string {
  return join(fleetHome, UPGRADE_RECORD_FILE);
}

const STATES = new Set(["running", "upgraded", "already", "failed", "skipped"]);

/** Keep only well-formed member entries. */
export function cleanRecord(raw: unknown): UpgradeRecord {
  const out: UpgradeRecord = { members: {} };
  const members = (raw as { members?: unknown } | null)?.members;
  if (members === null || typeof members !== "object") return out;
  for (const [name, v] of Object.entries(members as Record<string, unknown>)) {
    const m = v as Partial<MemberUpgrade> | null;
    if (!m || typeof m !== "object" || !STATES.has(String(m.state))) continue;
    if (typeof m.build !== "string" || typeof m.at !== "string") continue;
    out.members[name] = {
      state: m.state as MemberUpgradeState,
      build: m.build,
      by: typeof m.by === "string" ? m.by : "",
      at: m.at,
      ...(typeof m.version === "string" ? { version: m.version } : {}),
      ...(typeof m.reason === "string" ? { reason: m.reason } : {}),
    };
  }
  return out;
}

export function readUpgradeRecord(fleetHome: string): UpgradeRecord {
  const file = upgradeRecordPath(fleetHome);
  if (!existsSync(file)) return { members: {} };
  try {
    return cleanRecord(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { members: {} };
  }
}

/** `b` over `a`, member by member, the later entry winning. */
export function mergeRecords(
  a: UpgradeRecord,
  b: UpgradeRecord,
): UpgradeRecord {
  const members = { ...a.members };
  for (const [name, m] of Object.entries(b.members)) {
    const had = members[name];
    if (had === undefined || Date.parse(m.at) >= Date.parse(had.at))
      members[name] = m;
  }
  return { members };
}

/** Merge `add` into the fleet home's record (written whole, through a temporary file). */
export function writeUpgradeRecord(
  fleetHome: string,
  add: UpgradeRecord,
): UpgradeRecord {
  const next = mergeRecords(readUpgradeRecord(fleetHome), add);
  mkdirSync(fleetHome, { recursive: true });
  const file = upgradeRecordPath(fleetHome);
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
  return next;
}
