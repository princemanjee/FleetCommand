// What got past the berth write guard (task P30.SS1.SH1.T17): an installed mod file that holds a
// berth's unaccepted copy. Such a file is the same as the berth's, differs from the main
// checkout's, and holds content the main history never had (so an install that is merely behind
// main is not reported). Only the mods are looked at: the fleet home changes all the time through
// fleetctl itself, so a write there cannot be told from a proper one. Standard library only.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  berthRootOf,
  berthTaskOfWorktree,
  describeBase,
  listWorktrees,
} from "./berth.ts";
import { herdrHomeDir } from "./install.ts";
import type { Platform } from "./paths.ts";

export interface BerthWrite {
  /** The installed file, as `mods/<mod>/<file>`. */
  installed: string;
  task: string;
}

/** A file's bytes with LF line ends, or null when it cannot be read. */
function content(file: string): Buffer | null {
  try {
    const raw = readFileSync(file);
    return Buffer.from(
      raw.toString("latin1").replaceAll("\r\n", "\n"),
      "latin1",
    );
  } catch {
    return null;
  }
}

const blobId = (b: Buffer) =>
  createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");

/**
 * The base branch as this repository knows it now, here and on origin. Not HEAD: the main folder may
 * have another branch checked out, and then a file main has was reported as one it never had (task
 * P30.SS1.SH1.T86). Either ref counts, as a landing moves origin's and the local one may be behind.
 */
function baseRefs(root: string): string[] {
  const name = describeBase(root).branch.replace(/^origin\//, "");
  return [`refs/heads/${name}`, `refs/remotes/origin/${name}`].filter(
    (ref) =>
      spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
        cwd: root,
        windowsHide: true,
      }).status === 0,
  );
}

/** Every blob the base branch's history holds for one path. */
function historyOf(root: string, refs: string[], path: string): Set<string> {
  const r = spawnSync(
    "git",
    ["log", "--format=", "--raw", "--no-abbrev", "-m", ...refs, "--", path],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  return new Set(r.stdout?.match(/\b[0-9a-f]{40}\b/g) ?? []);
}

export function findBerthWrites(
  root: string,
  o: {
    platform?: Platform;
    home?: string;
    env?: Record<string, string | undefined>;
  } = {},
): BerthWrite[] {
  const platform = o.platform ?? (process.platform as Platform);
  const mods = join(herdrHomeDir({ ...o, platform }), "mods");
  if (!existsSync(mods) || !existsSync(join(root, "mods"))) return [];
  const berthRoot = berthRootOf(root, platform, o.home);
  const berths = listWorktrees(root, { platform, home: o.home }).flatMap(
    (w) => {
      const task = berthTaskOfWorktree(w.path, berthRoot, platform);
      return task === null ? [] : [{ task, path: w.path }];
    },
  );
  const out: BerthWrite[] = [];
  if (berths.length === 0) return out;
  let refs: string[] | undefined;
  for (const e of readdirSync(mods, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    const rel = `mods/${full.slice(mods.length + 1).replaceAll("\\", "/")}`;
    const have = content(full);
    if (have === null || content(join(root, rel))?.equals(have)) continue;
    const from = berths.find((b) => content(join(b.path, rel))?.equals(have));
    if (from === undefined) continue;
    refs ??= baseRefs(root);
    if (historyOf(root, refs, rel).has(blobId(have))) continue;
    out.push({ installed: rel, task: from.task });
  }
  return out;
}
