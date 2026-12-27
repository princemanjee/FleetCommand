// Which build wrote a shared plan, and what it had seen (task P30.SS1.SH1.T76). Machines are upgraded one after
// another, so for a while an older FleetCommand writes the same plan with no check and no record of what it takes away.
//
// Every write by this build seals the plan: one entry in its `conflicts` (kind "seal", already acknowledged) with a
// hash of the plan and a version, one number per checkout that writes. An older build carries the entry along
// untouched, so:
//   * the hash does not match: an older build changed the plan last, and what it took away has no record;
//   * the version lacks something a machine has already seen: an old copy was written over a newer one.
// For the second, the last sealed copies are kept in `.fleet/ledger/plan-history/`. The one the old copy was made from
// is the base that tells what that machine changed from what it wrote over.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { type PlanConflict, type SharedPlan, stable } from "./plan-merge.ts";
import { REAL_PLAN, writeAtomic } from "./rename-over.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** A number per writing checkout; a copy has seen all another has when none of its numbers is lower. */
export type Version = Record<string, number>;
export interface Seal {
  hash: string;
  version: Version;
}

const SEAL_LINE =
  "which FleetCommand wrote this plan last and what it had seen; nothing to do";

/** The seal of a plan; of several (an older build merged two copies), one that has seen all of them. */
export function sealOf(p: { conflicts?: PlanConflict[] }): Seal | undefined {
  let out: Seal | undefined;
  for (const c of p.conflicts ?? []) {
    if (c.kind !== "seal" || typeof c.other !== "string") continue;
    const [hash = "", ...parts] = c.other.split(" ");
    const version: Version = {};
    for (const s of parts) {
      const [id, n] = s.split(":");
      if (id && Number.isFinite(Number(n))) version[id] = Number(n);
    }
    const seal = { hash, version };
    out = out === undefined ? seal : joinSeals(out, seal);
  }
  return out;
}

export function versionOf(
  p: { conflicts?: PlanConflict[] } | undefined,
): Version {
  return (p === undefined ? undefined : sealOf(p))?.version ?? {};
}

/** Whether a copy at version `a` has seen everything one at `b` had. */
export function covers(a: Version, b: Version): boolean {
  return Object.entries(b).every(([id, n]) => (a[id] ?? 0) >= n);
}

/** The newest version both have seen. */
export function meet(a: Version, b: Version): Version {
  const out: Version = {};
  for (const [id, n] of Object.entries(a)) {
    const m = b[id];
    if (m !== undefined) out[id] = Math.min(n, m);
  }
  return out;
}

/** The seal of a merge of two sealed plans. Its hash holds only when it is still the plan of the side that saw both. */
export function joinSeals(a: Seal, b: Seal): Seal {
  const version = { ...a.version };
  for (const [id, n] of Object.entries(b.version))
    version[id] = Math.max(version[id] ?? 0, n);
  const hash =
    a.hash === b.hash || covers(a.version, version)
      ? a.hash
      : covers(b.version, version)
        ? b.hash
        : "merged";
  return { hash, version };
}

export function sealRecord(s: Seal): PlanConflict {
  const parts = Object.keys(s.version)
    .sort()
    .map((id) => `${id}:${s.version[id]}`);
  return {
    at: "2026-12-25T00:00:00.000Z",
    on: "",
    kind: "seal",
    id: "plan",
    other: [s.hash, ...parts].join(" "),
    line: SEAL_LINE,
    acknowledged: true,
  };
}

function bodyHash(p: SharedPlan): string {
  const { conflicts: _c, ...plan } = p;
  return createHash("sha256").update(stable(plan)).digest("hex").slice(0, 24);
}

/** Whether this build, or a later one, wrote the plan last. */
export function isSealed(p: SharedPlan): boolean {
  const s = sealOf(p);
  return s !== undefined && s.hash === bodyHash(p);
}

/** `conflicts` with the seal of `plan` as its last entry: the one it has when it fits, else a new one by `writer`. */
export function withSeal(
  plan: SharedPlan,
  conflicts: PlanConflict[],
  writer: string,
): PlanConflict[] {
  const had = sealOf({ conflicts });
  const hash = bodyHash(plan);
  const seal =
    had?.hash === hash
      ? had
      : {
          hash,
          version: {
            ...had?.version,
            // The time, so a number is never used twice, not even for a write whose answer was lost.
            [writer]: Math.max(Date.now(), (had?.version[writer] ?? 0) + 1),
          },
        };
  return [...conflicts.filter((c) => c.kind !== "seal"), sealRecord(seal)];
}

// ---------------------------------------------------------------------------
// The sealed copies this checkout has written or been sent

const KEEP = 20;
export const HISTORY_REL = ".fleet/ledger/plan-history";

/** A copy kept: its file `<hash>.txt` (gzip in base64, as herdr-core reads text) and the version it had. */
export interface Kept {
  hash: string;
  version: Version;
  /** When (epoch ms) a copy made from this one was last met; the newest few of these outlive the last {@link KEEP}. */
  met?: number;
}
/** How many copies that old ones were made from are kept beside the last {@link KEEP}. */
const KEEP_MET = 5;

const historyDir = (root: string) => join(root, HISTORY_REL);

export function parseIndex(text: string | undefined): Kept[] {
  try {
    const v = JSON.parse(text ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function readIndex(root: string): Kept[] {
  try {
    return parseIndex(
      readFileSync(join(historyDir(root), "index.json"), "utf8"),
    );
  } catch {
    return [];
  }
}

export function unpack(text: string | undefined): SharedPlan | undefined {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString("utf8"));
  } catch {
    return undefined;
  }
}

function load(root: string, k: Kept): SharedPlan | undefined {
  try {
    return unpack(
      readFileSync(join(historyDir(root), `${k.hash}.txt`), "utf8"),
    );
  } catch {
    return undefined;
  }
}

/** The newest kept copy that a plan at `v` has seen all of. */
export function pickKept(list: Kept[], v: Version): Kept | undefined {
  let best: Kept | undefined;
  for (const k of list)
    if (
      covers(v, k.version) &&
      (best === undefined || covers(k.version, best.version))
    )
      best = k;
  return best;
}

/** That copy from this checkout's own history. */
export function keptBefore(
  root: string,
  v: Version,
): { version: Version; plan: SharedPlan } | undefined {
  const k = pickKept(readIndex(root), v);
  const plan = k === undefined ? undefined : load(root, k);
  return k === undefined || plan === undefined
    ? undefined
    : { version: k.version, plan };
}

/** The last sealed copy this checkout wrote or was sent, when a copy at `v` has not seen all of it. */
export function newerKept(root: string, v: Version): SharedPlan | undefined {
  const last = readIndex(root).at(-1);
  return last === undefined || covers(v, last.version)
    ? undefined
    : load(root, last);
}

/**
 * Keep `text`, a shared plan. Called under the plan's lock. Only a sealed copy is kept, and the one plan from before
 * the first seal. Never throws: a full disk must not stop a save.
 *
 * A machine on an older build can stay on one copy for as long as it is not upgraded and write it over the newest
 * again and again, so the copy such a write was made from is marked and kept: with the last 20 alone it was gone
 * after 20 saves, and nothing told any more what that machine had only written over.
 */
export function remember(root: string, text: string | undefined): void {
  if (text === undefined || text.trim() === "") return;
  if (!existsSync(join(root, ".fleet"))) return;
  refuseRealWrite(historyDir(root), REAL_PLAN);
  try {
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 24);
    const list = readIndex(root);
    if (list.some((k) => k.hash === hash)) return;
    const p = JSON.parse(text) as SharedPlan;
    const seal = sealOf(p);
    const dir = historyDir(root);
    const last = list.at(-1);
    const from =
      last === undefined || covers(seal?.version ?? {}, last.version)
        ? undefined
        : pickKept(list, meet(seal?.version ?? {}, last.version));
    if (from !== undefined) from.met = Date.now();
    if (seal === undefined ? list.length > 0 : !isSealed(p)) {
      if (from !== undefined)
        writeAtomic(join(dir, "index.json"), JSON.stringify(list));
      return;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${hash}.txt`),
      gzipSync(text, { level: 1 }).toString("base64"),
    );
    const all = [...list, { hash, version: seal?.version ?? {} }];
    const unsealed = (k: Kept) => Object.keys(k.version).length === 0;
    const sealed = all.filter((k) => !unsealed(k));
    const stay = new Set([
      ...sealed.slice(-KEEP),
      ...sealed
        .filter((k) => k.met !== undefined)
        .sort((a, b) => (b.met ?? 0) - (a.met ?? 0))
        .slice(0, KEEP_MET),
    ]);
    const keep = all.filter((k) => unsealed(k) || stay.has(k));
    writeAtomic(join(dir, "index.json"), JSON.stringify(keep));
    for (const k of all)
      if (!keep.includes(k)) unlinkSync(join(dir, `${k.hash}.txt`));
  } catch {
    // the plan itself is written; only a later repair has less to go by
  }
}

/** This checkout's name in versions, made once; undefined in a folder that is not commissioned. */
export function writerId(root: string): string | undefined {
  if (!existsSync(join(root, ".fleet"))) return undefined;
  const file = join(root, ".fleet", "ledger", "plan.writer");
  const read = () => {
    try {
      return /^[0-9a-f]{12}$/.exec(readFileSync(file, "utf8").trim())?.[0];
    } catch {
      return undefined;
    }
  };
  const had = read();
  if (had !== undefined) return had;
  refuseRealWrite(file, REAL_PLAN);
  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  try {
    mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
    writeFileSync(file, id, { flag: "wx" });
    return id;
  } catch {
    return read() ?? id;
  }
}
