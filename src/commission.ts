// `fleetctl commission [path]` (plan task P2.SS2.SH2.T1): create the `.fleet/` silo in a
// repository and register it in the repository's local exclude file. Repeatable: a second
// run changes nothing. Standard library only.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import { registerSpacedock, repoName } from "./fleet-home.ts";

export const SILO_DIR = ".fleet";
export const EXCLUDE_ENTRY = "/.fleet/";
export const SILO_FOLDERS = ["ships", "spacedock", "ledger", "palace"] as const;

/** The charter holds only what is known at commission time. */
export const OPS_TOML = "schema_version = 1\n";

/** The palace folder holds only a pointer to Memory Alpha (decision D17). */
export const PALACE_POINTER = `schema_version = 1
# Memory Alpha is the one archive for this fleet. Nothing is stored here.
archive = "memory-alpha"
`;

export class CommissionError extends Error {}

export interface CommissionOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
}

export interface CommissionResult {
  /** Repository root, native path. */
  root: string;
  /** What this run did; empty when nothing changed. */
  changes: string[];
}

function git(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0) return undefined;
  return r.stdout.trim();
}

function ensureDir(dir: string, label: string, changes: string[]): void {
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory())
      throw new CommissionError(`${label} exists and is not a folder`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  changes.push(`created ${label}/`);
}

function ensureFile(
  file: string,
  label: string,
  content: string,
  changes: string[],
): void {
  if (existsSync(file)) return;
  writeFileSync(file, content);
  changes.push(`created ${label}`);
}

export function commission(
  target: string,
  opts: CommissionOptions = {},
): CommissionResult {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const start = normalizePath(target, p);
  if (!existsSync(start) || !statSync(start).isDirectory())
    throw new CommissionError(`not a folder: ${target}`);

  const top = git(start, ["rev-parse", "--show-toplevel"]);
  if (top === undefined || top === "")
    throw new CommissionError(`not inside a git repository: ${target}`);
  const root = normalizePath(top, p);

  // Git's own answer for the exclude file; a relative answer is relative to the
  // folder git ran in. Windows drive paths count as absolute.
  const rawExclude = git(root, ["rev-parse", "--git-path", "info/exclude"]);
  if (rawExclude === undefined || rawExclude === "")
    throw new CommissionError("git did not report an exclude file path");
  const exclude = isAbsolutePath(rawExclude, p)
    ? normalizePath(rawExclude, p)
    : joinPath(p, root, rawExclude);

  const changes: string[] = [];
  const silo = joinPath(p, root, SILO_DIR);
  ensureDir(silo, SILO_DIR, changes);
  ensureFile(
    joinPath(p, silo, "ops.toml"),
    `${SILO_DIR}/ops.toml`,
    OPS_TOML,
    changes,
  );
  for (const f of SILO_FOLDERS)
    ensureDir(joinPath(p, silo, f), `${SILO_DIR}/${f}`, changes);
  ensureFile(
    joinPath(p, silo, "palace", "pointer.toml"),
    `${SILO_DIR}/palace/pointer.toml`,
    PALACE_POINTER,
    changes,
  );

  const existing = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  const has = existing
    .split("\n")
    .some((l) => l.trim() === EXCLUDE_ENTRY || l.trim() === SILO_DIR);
  if (!has) {
    mkdirSync(joinPath(p, exclude, ".."), { recursive: true });
    const lead = existing === "" || existing.endsWith("\n") ? "" : "\n";
    writeFileSync(exclude, `${existing}${lead}${EXCLUDE_ENTRY}\n`);
    changes.push(`added ${EXCLUDE_ENTRY} to the repository exclude file`);
  }
  let name = repoName(root, platform);
  const opsFile = joinPath(p, silo, "ops.toml");
  if (existsSync(opsFile)) {
    const text = readFileSync(opsFile, "utf8");
    const m = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(text);
    if (m?.[1]) name = m[1].trim();
  }
  const reg = registerSpacedock({
    platform,
    home: opts.home,
    fleetHome: opts.fleetHome,
    spacedock: {
      name,
      path: root,
    },
  });
  if (reg.registered) {
    changes.push("registered spacedock in fleet home registry");
  }

  return { root, changes };
}
